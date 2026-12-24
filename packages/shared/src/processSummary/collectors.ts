/**
 * プロセス要約の集計ごとの部品 (#1348)。
 *
 * `ProcessStepReader` がイベント 1 件から、集計が共通に使う事実を 1 回だけ読み取り、各部品はそれを記録順に受け取って
 * (`add`)、最後に結果を返す (`result`)。部品どうしは互いを見ない。適用前の文書に対する判定が要るのは読み取りだけで、
 * 部品は台帳に触らない。
 */

import type { CodeExecutionEventData, FocusChangeData, ReflectionNoteData } from '../types/events.js';
import type { StoredEvent } from '../types/proof.js';
import { isProhibitedInputType } from '../typingProof/InputTypeValidator.js';
import { type InternalPasteOrigin, InternalPasteTracker } from '../typingProof/pasteRecords.js';
import { isDivergentContentSnapshot, isInternalPasteAuditEvent } from '../typingProof/replay.js';
import {
  breaksPureTyping,
  insertedCharCount,
  isBenignEditorInsert,
  isExternalReplacement,
  isFlaggedBulkInsert,
  SessionProvenanceLedger,
} from '../typingProof/structuralEdit.js';
import {
  type InputOrigin,
  PROCESS_FOCUS_BURST_MIN_CHARS,
  PROCESS_FOCUS_BURST_WINDOW_MS,
  PROCESS_MAX_EXTERNAL_INPUT_MOMENTS,
  PROCESS_PAUSE_THRESHOLD_MS,
  type ProcessKeyMoment,
} from './types.js';

/** イベント 1 件と、そこから読み取った事実 */
export interface ProcessStep {
  event: StoredEvent;
  index: number;
  /** 文書を変えた編集の文字数。編集でないイベントと、内部ペーストの監査イベントは null */
  edit: { inserted: number; deleted: number } | null;
  /** data がセッション由来か (適用前の文書と検証済みのコピーに対する判定) */
  sessionDerived: boolean;
  /** 適用前の文書と乖離した contentSnapshot か (#175) */
  divergentSnapshot: boolean;
  internalPaste: InternalPasteOrigin | null;
}

/** イベントを 1 件ずつ記録順に受け取り、最後に結果を返す集計 */
export interface ProcessCollector<Result = unknown> {
  add(step: ProcessStep): void;
  /** 全イベントを渡した後に 1 回だけ呼ぶ */
  result(): Result;
}

/** イベントを集計へ渡す形にする。適用前の状態に対する判定を含むので、全イベントを記録順に 1 回ずつ通すこと */
export class ProcessStepReader {
  // 内部ペースト (自分のコード) の実挿入を AI 一括投入と取り違えないための逐次台帳 (#138)。
  private readonly ledger = new SessionProvenanceLedger();
  private readonly internalPastes = new InternalPasteTracker();

  read(event: StoredEvent, index: number): ProcessStep {
    // どちらも適用前の状態に対する判定。台帳を進めるのは checkAndApply だけで、順序を入れ替えない
    const divergentSnapshot = isDivergentContentSnapshot(event, this.ledger.currentContent);
    const sessionDerived = this.ledger.checkAndApply(event);
    const internalPaste = this.internalPastes.advance(event, sessionDerived);
    return { event, index, edit: editOf(event), sessionDerived, divergentSnapshot, internalPaste };
  }
}

/**
 * 内部ペーストの監査イベントは文書を変えない (実際の挿入は rangeOffset 付きの別の contentChange)。
 * rangeLength は貼った文字数で削除ではないので、編集回数・挿入/削除・削除のまとまり・停止・復帰直後の
 * 入力量のどれにも数えない (#991)。台帳と外部入力の判定には通す。
 */
function editOf(event: StoredEvent): ProcessStep['edit'] {
  if (event.type !== 'contentChange' || isInternalPasteAuditEvent(event)) return null;
  return { inserted: insertedCharCount(event), deleted: event.rangeLength ?? 0 };
}

/** 編集の回数・文字数と、最大の一括挿入 */
export class EditTotalsCollector implements ProcessCollector {
  private contentChangeCount = 0;
  private insertedChars = 0;
  private deletedChars = 0;
  private largestInsertion: ProcessKeyMoment | null = null;

  add({ event, index, edit }: ProcessStep): void {
    if (!edit) return;
    this.contentChangeCount++;
    this.insertedChars += edit.inserted;
    this.deletedChars += edit.deleted;
    if (edit.inserted > 1 && edit.inserted > (this.largestInsertion?.value ?? 0)) {
      this.largestInsertion = {
        kind: 'largest-insertion',
        fromEventIndex: index,
        timestamp: event.timestamp,
        value: edit.inserted,
      };
    }
  }

  result() {
    const { contentChangeCount, insertedChars, deletedChars, largestInsertion } = this;
    return { contentChangeCount, insertedChars, deletedChars, largestInsertion };
  }
}

/**
 * 最大の書き直し。連続削除ラン (Backspace 連打は 1 文字ずつの contentChange で来るため束ねる) の合計で測る
 * (単発 1 文字ではなく)。削除を含むイベントで伸ばし、純挿入 (削除なし) で締める。
 */
export class DeletionRunCollector implements ProcessCollector {
  private run: { fromIndex: number; lastIndex: number; chars: number; timestamp: number } | null = null;
  private largest: ProcessKeyMoment | null = null;

  add({ event, index, edit }: ProcessStep): void {
    if (!edit) return;
    if (edit.deleted > 0) {
      if (this.run) {
        this.run.chars += edit.deleted;
        this.run.lastIndex = index;
      } else {
        this.run = { fromIndex: index, lastIndex: index, chars: edit.deleted, timestamp: event.timestamp };
      }
    } else if (edit.inserted > 0) {
      this.closeRun();
    }
  }

  result(): ProcessKeyMoment | null {
    this.closeRun(); // 末尾まで開いていたラン
    return this.largest;
  }

  private closeRun(): void {
    const { run } = this;
    if (run && run.chars > (this.largest?.value ?? 0)) {
      this.largest = {
        kind: 'largest-deletion',
        fromEventIndex: run.fromIndex,
        toEventIndex: run.lastIndex !== run.fromIndex ? run.lastIndex : undefined,
        timestamp: run.timestamp,
        value: run.chars,
      };
    }
    this.run = null;
  }
}

/**
 * 編集停止 (考え中)。contentChange 同士のギャップで測る (マウス移動等は editing pause を埋めないよう無視する)。
 */
export class PauseCollector implements ProcessCollector {
  private pauseCount = 0;
  private longestPause: ProcessKeyMoment | null = null;
  private lastEdit: { index: number; timestamp: number } | null = null;

  add({ event, index, edit }: ProcessStep): void {
    if (!edit) return;
    if (this.lastEdit) this.measure(this.lastEdit, index, event.timestamp - this.lastEdit.timestamp);
    this.lastEdit = { index, timestamp: event.timestamp };
  }

  result() {
    return { pauseCount: this.pauseCount, longestPause: this.longestPause };
  }

  private measure(from: { index: number; timestamp: number }, toEventIndex: number, gap: number): void {
    // 時刻が数でない proof のギャップ (NaN) は、停止に数えない
    if (!(gap >= PROCESS_PAUSE_THRESHOLD_MS)) return;
    this.pauseCount++;
    if (gap > (this.longestPause?.value ?? 0)) {
      this.longestPause = {
        kind: 'longest-pause',
        fromEventIndex: from.index,
        toEventIndex,
        timestamp: from.timestamp,
        value: gap,
      };
    }
  }
}

/** 画面を離れた回数と、戻った直後の入力量 (復帰イベントごとに 1 つ積算し、最大のものを残す) */
export class FocusReturnCollector implements ProcessCollector {
  private focusLossCount = 0;
  private focusLost = false;
  private burst: { refocusIndex: number; refocusTimestamp: number; chars: number; lastIndex: number } | null = null;
  private largestBurst: ProcessKeyMoment | null = null;

  add(step: ProcessStep): void {
    if (step.edit) this.addEdit(step, step.edit.inserted);
    else if (step.event.type === 'focusChange') this.addFocusChange(step);
  }

  result() {
    this.closeBurst(); // 末尾まで開いていた窓
    return { focusLossCount: this.focusLossCount, largestBurst: this.largestBurst };
  }

  /** 窓内の挿入文字数を積算し、窓を出たら閉じる */
  private addEdit({ event, index }: ProcessStep, inserted: number): void {
    if (!this.burst) return;
    if (event.timestamp - this.burst.refocusTimestamp <= PROCESS_FOCUS_BURST_WINDOW_MS) {
      this.burst.chars += inserted;
      this.burst.lastIndex = index;
    } else {
      this.closeBurst();
    }
  }

  private addFocusChange({ event, index }: ProcessStep): void {
    const data = event.data as FocusChangeData | null;
    if (!data || typeof data !== 'object' || !('focused' in data)) return;
    if (data.focused === false) {
      this.focusLossCount++;
      this.focusLost = true;
      this.closeBurst();
    } else if (data.focused === true && this.focusLost) {
      this.burst = { refocusIndex: index, refocusTimestamp: event.timestamp, chars: 0, lastIndex: index };
      this.focusLost = false;
    }
  }

  /** 窓を閉じ、見どころへ昇格させる (閾値以上かつ現最大を超えたときのみ) */
  private closeBurst(): void {
    const { burst } = this;
    if (burst && burst.chars >= PROCESS_FOCUS_BURST_MIN_CHARS && burst.chars > (this.largestBurst?.value ?? 0)) {
      this.largestBurst = {
        kind: 'focus-return-burst',
        fromEventIndex: burst.refocusIndex,
        toEventIndex: burst.lastIndex,
        timestamp: burst.refocusTimestamp,
        value: burst.chars,
      };
    }
    this.burst = null;
  }
}

/** 実行の回数と結果 (ADR-0021)。初回・初の失敗・失敗を経た後の初の成功を見どころにする */
export class RunCollector implements ProcessCollector {
  private executionCount = 0;
  private hasRunResults = false;
  private runSuccessCount = 0;
  private runFailureCount = 0;
  private firstRun: ProcessKeyMoment | null = null;
  private firstFailedRun: ProcessKeyMoment | null = null;
  private firstSuccessAfterFailure: ProcessKeyMoment | null = null;

  add({ event, index }: ProcessStep): void {
    if (event.type !== 'codeExecution') return;
    const at = { fromEventIndex: index, timestamp: event.timestamp };
    const data = event.data as CodeExecutionEventData | null;
    if (data && typeof data === 'object' && data.phase === 'result') {
      // ADR-0021: 実行結果イベント。実行回数には数えない (start 側で数える)。
      this.addResult(data.outcome, at);
    } else {
      // start (ADR-0021) または旧ビルドの data 無し codeExecution
      this.executionCount++;
      this.firstRun ??= { kind: 'first-run', ...at };
    }
  }

  result() {
    const { executionCount, hasRunResults, runSuccessCount, runFailureCount } = this;
    const { firstRun, firstFailedRun, firstSuccessAfterFailure } = this;
    return {
      executionCount,
      hasRunResults,
      runSuccessCount,
      runFailureCount,
      firstRun,
      firstFailedRun,
      firstSuccessAfterFailure,
    };
  }

  private addResult(
    outcome: CodeExecutionEventData['outcome'],
    at: Pick<ProcessKeyMoment, 'fromEventIndex' | 'timestamp'>
  ): void {
    this.hasRunResults = true;
    if (outcome === 'success') {
      this.runSuccessCount++;
      if (this.runFailureCount > 0) {
        this.firstSuccessAfterFailure ??= { kind: 'first-success-after-failure', ...at };
      }
    } else if (outcome === 'failure' || outcome === 'error' || outcome === 'timeout') {
      // timeout (#290): 止まらないプログラムはデバッグサイクルでは失敗の側に数える
      this.runFailureCount++;
      this.firstFailedRun ??= { kind: 'first-failed-run', ...at };
    }
  }
}

/** 提出前セルフレビューの振り返りノート (ADR-0022) */
export class ReflectionNoteCollector implements ProcessCollector {
  private readonly notes: string[] = [];

  add({ event }: ProcessStep): void {
    if (event.type !== 'reflectionNote') return;
    const data = event.data as ReflectionNoteData | null;
    if (data && typeof data === 'object' && typeof data.text === 'string' && data.text.length > 0) {
      this.notes.push(data.text);
    }
  }

  result(): string[] {
    return this.notes;
  }
}

/** 外部入力と内部ペーストの件数、入力の出どころ */
export class ExternalInputCollector implements ProcessCollector {
  private externalInputCount = 0;
  private unverifiedInternalPasteCount = 0;
  private verifiedInternalPasteCount = 0;
  private readonly moments: ProcessKeyMoment[] = [];
  // Pure Typing を崩したもの。件数 (externalInputCount) に入らない形もあるので、件数からは決めない
  private brokenByExternal = false;
  private brokenByUnverifiedPaste = false;

  add(step: ProcessStep): void {
    const { event, sessionDerived, divergentSnapshot, internalPaste } = step;
    if (internalPaste === 'verified') this.verifiedInternalPasteCount++;
    if (breaksPureTyping(event, sessionDerived, divergentSnapshot)) {
      if (internalPaste === 'unverified') this.brokenByUnverifiedPaste = true;
      else this.brokenByExternal = true;
    }
    if (isExternalInput(step)) this.addExternalInput(step);
  }

  result() {
    const { externalInputCount, unverifiedInternalPasteCount, verifiedInternalPasteCount, moments } = this;
    return {
      externalInputCount,
      unverifiedInternalPasteCount,
      verifiedInternalPasteCount,
      inputOrigin: this.inputOrigin(),
      moments,
    };
  }

  private addExternalInput({ event, index, internalPaste }: ProcessStep): void {
    this.externalInputCount++;
    const unverifiedInternalPaste = internalPaste === 'unverified';
    if (unverifiedInternalPaste) this.unverifiedInternalPasteCount++;
    if (this.moments.length < PROCESS_MAX_EXTERNAL_INPUT_MOMENTS) {
      this.moments.push({
        kind: 'external-input',
        fromEventIndex: index,
        timestamp: event.timestamp,
        value: typeof event.data === 'string' ? event.data.length : undefined,
        ...(unverifiedInternalPaste && { unverifiedInternalPaste }),
      });
    }
  }

  private inputOrigin(): InputOrigin {
    if (this.brokenByUnverifiedPaste) return this.brokenByExternal ? 'mixed' : 'unverified-internal-paste';
    return this.brokenByExternal ? 'external' : 'pure-typing';
  }
}

/**
 * 外部入力 = ペースト/ドロップ等の禁止 InputType (正規な editor 補完と、出所を確かめられた内部ペーストの挿入は
 * 除く。長い 1 行の貼り付けは insertReplacementText = 禁止型で残る)、または
 * AI/スニペットによる複数行の一括投入 (replaceContent/insertText は禁止型ではないので
 * 明示的に拾う)。後者は「コード全体を Tab で一気に入れる」類を記録・検出するため。
 * replay と乖離した contentSnapshot (#175: 挿入イベント無しの全文差し替え) と、外部から貼った文字列での
 * 置換 (#1143。編集 1 件ごとに、コードに入った文字数を数える) も同扱い。
 */
function isExternalInput({ event, sessionDerived, divergentSnapshot, internalPaste }: ProcessStep): boolean {
  return (
    (!!event.inputType &&
      isProhibitedInputType(event.inputType) &&
      !isBenignEditorInsert(event) &&
      internalPaste !== 'verified') ||
    isFlaggedBulkInsert(event, sessionDerived) ||
    isExternalReplacement(event) ||
    divergentSnapshot
  );
}

/** プロセス要約が使う集計の一式。部品どうしは独立なので、流す順は結果に効かない */
export function createProcessCollectors() {
  return {
    edits: new EditTotalsCollector(),
    deletionRuns: new DeletionRunCollector(),
    pauses: new PauseCollector(),
    focus: new FocusReturnCollector(),
    runs: new RunCollector(),
    reflectionNotes: new ReflectionNoteCollector(),
    external: new ExternalInputCollector(),
  };
}
