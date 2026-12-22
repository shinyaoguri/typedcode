/**
 * 分析の材料がどれだけあったかの要約 (#721)。**所見でも判定でもない中立の数値**。
 *
 * 所見が 0 件でも、「見て何も無かった」のと「見る材料が足りなかった」のは違う。分析器は材料が足りなければ
 * 黙る (signal も `analyzerStatus` も変えない) ので、その差をここで数えて `AnalysisReport.coverage` に載せる。
 * `reviewPriority` には寄与させない (材料の不足は疑いではない)。
 *
 * 数えるものは 2 つ:
 * - 打鍵の試料: dwell の件数と、分析に要る件数 (`typingPattern/dwellSamples.ts` の単一定義)
 * - 編集の根拠: 挿入した文字数を、記録の中で結び付けられた根拠ごとに分けた量。120 文字以下の行と改行を別々の
 *   編集で流し込むと、1 件ずつは補完と同じ形なので Pure Typing は変わらない (`isBenignEditorInsert`)。形ではなく
 *   「打鍵・IME・貼り付けの記録が近くにあるか」で分けると、根拠の無い量として残る
 *
 * 限界 (docs/system-spec.md §8.2 にも書く):
 * - 打鍵と編集の対応は記録の順と時刻からの推定で、編集の出自の記録ではない。補完・IME との正確な対応付けは
 *   次の版の記録 (#964) を待つ
 * - 本物の打鍵に合わせて 1 件ずつ流し込む入力や、OS が整合する打鍵を作る入力は、根拠がある側に入る
 * - マウスでの補完の確定・検索置換のボタン・音声入力・支援技術は、打鍵を伴わないので「対応が取れない」に入る。
 *   不正を意味しない
 *
 * 区間ごとの量 (#1019) は `coverageIntervals.ts` が、同じ 1 回の走査 (`tallyEvents`) を区切って数える。
 *
 * 入力はハッシュ対象のフィールドだけに射影したイベント (shared の不変条件 12)。純関数・決定的。
 */

import type { FocusChangeData, KeystrokeDynamicsData, VisibilityChangeData } from '../types/events.js';
import type { StoredEvent } from '../types/proof.js';
import { DEFAULT_TYPING_PATTERN_ANALYZER_CONFIG } from '../types/typingPattern.js';
import { dwellTimeSample, MIN_DWELL_SAMPLES } from '../typingPattern/dwellSamples.js';
import { isProhibitedInputType } from '../typingProof/InputTypeValidator.js';
import {
  insertedCharCount,
  isExternalReplacement,
  isNonBenignBulkInsert,
  SessionProvenanceLedger,
} from '../typingProof/structuralEdit.js';
import { normalizeEol, pasteRecordOf, type PasteRecord } from '../typingProof/pasteRecords.js';
import type { AnalysisCoverage, KeystrokeSampleCoverage } from './types.js';

/**
 * keyDown から、その打鍵が起こした編集までの最大の間隔 (ms)。
 *
 * 編集は keyDown を処理した直後に記録される。実ブラウザの記録 (Chromium、手元の計測) では、文字で 1 ms 前後、
 * 補完の確定 (Tab / Enter) で 5 ms 以内だった。遅い端末で PoSW とメインスレッドが競っても外さないよう、その
 * 100 倍以上を取る。広く取っても、1 回の打鍵は 1 回の編集しか説明しない (`KeyPress`) ので、続けて流し込まれた
 * 編集がまとめて根拠ありになることはない。実データで校正した値ではない (docs/analysis-eval-protocol.md)。
 */
export const KEYSTROKE_EDIT_WINDOW_MS = 1_000;

/** 単独では編集を起こさない修飾キー。直前の打鍵として数えない (Shift を押しながらの文字は、文字のキーが根拠)。 */
const MODIFIER_KEYS: ReadonlySet<string> = new Set([
  'Shift',
  'Control',
  'Alt',
  'AltGraph',
  'Meta',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Fn',
  'FnLock',
]);

/** 挿入を起こさないキー。直後の挿入の根拠にしない (それより前の打鍵も、もう根拠にならない)。 */
const NON_INSERTING_KEYS: ReadonlySet<string> = new Set(['Backspace', 'Delete', 'Escape']);

/** 出る文字が `key` から分からないキー (デッドキー・IME が処理したキー・仮想キーボード)。 */
const OPAQUE_CHARACTER_KEYS: ReadonlySet<string> = new Set(['Dead', 'Process', 'Unidentified']);

/** composition に対応付いた編集の inputType (editor の `compositionCorrelation`。#720)。 */
const COMPOSITION_INPUT_TYPES: ReadonlySet<string> = new Set(['insertFromComposition', 'insertCompositionText']);

/** 根拠にできる直前の打鍵 1 回。 */
interface KeyPress {
  key: string;
  code: string;
  timestamp: number;
  /** まだ離していない。自動リピートは keyDown が 1 回しか記録されないので、離すまでの繰り返しもこの打鍵が根拠になる。 */
  held: boolean;
  /** 打ったそのままの文字・改行を説明した編集 (`batch` の番号)。 */
  directBatch: number | null;
  /** 補完の確定・括弧の補助など、打鍵が起こしたまとまった挿入を説明した編集。 */
  assist: { batch: number; data: string } | null;
  /** 別の根拠 (貼り付け・IME・undo) の編集がこの打鍵の後に来た。もう何も説明しない。 */
  spent: boolean;
}

/** 貼り付け・ドロップの監査イベント。実際の挿入は、この後に別の contentChange として記録される。 */
interface PasteMarker extends PasteRecord {
  /** この貼り付けの挿入とみなした編集。1 回の貼り付けは 1 回の編集しか説明しない。 */
  batch: number | null;
}

type EditEvidence = 'keystroke' | 'editorAssist' | 'ime' | 'recordedSeparately' | 'unattributed';

/** イベント列から材料の量を数える。`events` はハッシュ対象のフィールドだけに射影したもの。 */
export function summarizeAnalysisCoverage(events: readonly StoredEvent[]): AnalysisCoverage {
  const [total] = tallyEvents(events, []) as [CoverageTally];
  return coverageOf(total, events.length);
}

/** 走査の途中で、1 区間ぶんを足し込む器 */
export interface CoverageTally {
  hasKeyEvents: boolean;
  dwellSamples: number;
  insertedChars: number;
  chars: Record<EditEvidence, number>;
  unattributedEdits: number;
  /** 対応の付かない最初の挿入のイベントの番号 (配列の添字)。無ければ null */
  firstUnattributedEventIndex: number | null;
}

function emptyTally(): CoverageTally {
  return {
    hasKeyEvents: false,
    dwellSamples: 0,
    insertedChars: 0,
    chars: { keystroke: 0, editorAssist: 0, ime: 0, recordedSeparately: 0, unattributed: 0 },
    unattributedEdits: 0,
    firstUnattributedEventIndex: null,
  };
}

/** 数えた値を公開の形にする。`eventCount` は数えた範囲のイベントの数。 */
export function coverageOf(tally: CoverageTally, eventCount: number): AnalysisCoverage {
  const { chars } = tally;
  return {
    keystrokeSamples: {
      status: keystrokeSampleStatus(tally.hasKeyEvents, tally.dwellSamples, eventCount),
      dwellSamples: tally.dwellSamples,
      requiredDwellSamples: MIN_DWELL_SAMPLES,
    },
    editEvidence: {
      insertedChars: tally.insertedChars,
      keystrokeChars: chars.keystroke,
      editorAssistChars: chars.editorAssist,
      imeChars: chars.ime,
      recordedSeparatelyChars: chars.recordedSeparately,
      unattributedChars: chars.unattributed,
      unattributedEdits: tally.unattributedEdits,
    },
  };
}

function keystrokeSampleStatus(
  hasKeyEvents: boolean,
  dwellSamples: number,
  totalEvents: number
): KeystrokeSampleCoverage['status'] {
  if (!hasKeyEvents) return 'not-evaluated';
  if (dwellSamples < MIN_DWELL_SAMPLES) return 'insufficient';
  // 試料が足りても、イベントの総数が `TypingPatternAnalyzer` の下限に届かなければ計算されない
  return totalEvents < DEFAULT_TYPING_PATTERN_ANALYZER_CONFIG.minEventsRequired ? 'not-evaluated' : 'sufficient';
}

/**
 * 記録全体を 1 回だけ読み、イベントごとに属する区間へ足す。`splitAfter` は区間を区切るイベントの番号 (昇順。そのイベントまでが
 * 前の区間)。イベントの無い区間は返さない (最後のイベントで区切っても、その後の区間はできない)。
 *
 * 打鍵と編集の対応 (直前の打鍵・貼り付けの記録・文書に実在した文字列) は区切りをまたいで引き継ぐ。区間ごとに読み直すと、
 * 区切りをまたいだ打鍵の文字が「対応が取れない」に変わり、区間の合計が全体と合わなくなるため。
 */
export function tallyEvents(events: readonly StoredEvent[], splitAfter: readonly number[]): CoverageTally[] {
  let tally = emptyTally();
  const tallies = [tally];

  const ledger = new SessionProvenanceLedger();
  let keyPress: KeyPress | null = null;
  let pasteMarker: PasteMarker | null = null;
  // 1 回の編集 (Monaco の変更 1 回) は、間に何も挟まない contentChange の並びになる (複数カーソル・字下げなど)
  let batch = 0;
  let previousType: StoredEvent['type'] | null = null;

  for (const [index, event] of events.entries()) {
    const splitAt = splitAfter[tallies.length - 1];
    if (splitAt !== undefined && index > splitAt) {
      tally = emptyTally();
      tallies.push(tally);
    }
    if (!event) continue;
    if (event.type === 'keyDown' || event.type === 'keyUp') {
      tally.hasKeyEvents = true;
      if (dwellTimeSample(event) !== undefined) tally.dwellSamples++;
    }
    const sessionDerived = ledger.checkAndApply(event);
    if (event.type === 'contentChange' && previousType !== 'contentChange') batch++;
    previousType = event.type;

    if (event.type === 'keyDown') {
      keyPress = nextKeyPress(keyPress, event);
      continue;
    }
    if (keyPress?.held && releasesKey(event, keyPress)) keyPress.held = false;

    const record = pasteRecordOf(event);
    if (record) {
      pasteMarker = { ...record, batch: null };
      // 貼り付けのキー (Ctrl+V) が起こすのは貼り付けなので、その後の挿入を補完の確定とは読まない
      if (keyPress) keyPress.spent = true;
      continue;
    }

    const inserted = event.type === 'contentChange' ? insertedCharCount(event) : 0;
    if (inserted === 0) continue;

    const pasted: boolean = pasteMarker !== null && isPastedInsert(event, sessionDerived, pasteMarker, batch);
    pasteMarker = pasted && pasteMarker ? { ...pasteMarker, batch } : null;

    const evidence: EditEvidence = pasted
      ? 'recordedSeparately'
      : classifyInsert(event, sessionDerived, keyPress, batch);
    if (keyPress && (evidence === 'recordedSeparately' || evidence === 'ime')) keyPress.spent = true;

    tally.insertedChars += inserted;
    tally.chars[evidence] += inserted;
    if (evidence === 'unattributed') {
      tally.unattributedEdits++;
      tally.firstUnattributedEventIndex ??= index;
    }
  }

  return tallies;
}

/** keyDown 1 件を読んで、以降の挿入の根拠にする打鍵を返す (null = 根拠にできる打鍵が無い)。 */
function nextKeyPress(current: KeyPress | null, event: StoredEvent): KeyPress | null {
  const data = event.data as KeystrokeDynamicsData | null;
  if (!data || typeof data !== 'object' || typeof data.key !== 'string') return null;
  // 合成打鍵 (ADR-0018) は入力を起こさないので根拠にしない。それ自体は automation 分析器の所見になる
  if (data.isTrusted === false || MODIFIER_KEYS.has(data.key)) return current;
  if (NON_INSERTING_KEYS.has(data.key)) return null;
  return {
    key: data.key,
    code: data.code,
    timestamp: event.timestamp,
    held: true,
    directBatch: null,
    assist: null,
    spent: false,
  };
}

/** 押し続けの終わり。フォーカスを失うと keyUp が届かないので、そこでも離したとみなす。 */
function releasesKey(event: StoredEvent, keyPress: KeyPress): boolean {
  switch (event.type) {
    case 'keyUp':
      return (event.data as KeystrokeDynamicsData | null)?.code === keyPress.code;
    case 'focusChange':
      return (event.data as FocusChangeData | null)?.focused !== true;
    case 'visibilityChange':
      return (event.data as VisibilityChangeData | null)?.visible !== true;
    default:
      return false;
  }
}

/**
 * 監査イベントの貼り付けが実際に入れた挿入か。内部ペーストの監査イベントは自己申告なので、文書かコピーの記録に
 * 実在した文字列のときだけ認める (#138)。複数カーソルへの貼り付けは、同じ編集の中で同じ文字列が並ぶ。
 */
function isPastedInsert(event: StoredEvent, sessionDerived: boolean, marker: PasteMarker, batch: number): boolean {
  if (marker.batch !== null && marker.batch !== batch) return false;
  if (marker.internal && !sessionDerived) return false;
  return normalizeEol(event.data as string) === marker.text;
}

function classifyInsert(
  event: StoredEvent,
  sessionDerived: boolean,
  keyPress: KeyPress | null,
  batch: number
): EditEvidence {
  const inputType = event.inputType ?? '';
  if (COMPOSITION_INPUT_TYPES.has(inputType)) return 'ime';
  if (
    inputType === 'historyUndo' ||
    inputType === 'historyRedo' ||
    // 自分のコードの貼り付けを 1 件で記録した形。文書かコピーの記録に実在したときだけ (#138)
    (inputType === 'insertFromInternalPaste' && sessionDerived) ||
    // `insertReplacementText` も禁止の一覧にあるが、補完・括弧の補助もこの型で残るので、下の条件で分ける
    (event.inputType && inputType !== 'insertReplacementText' && isProhibitedInputType(event.inputType)) ||
    isNonBenignBulkInsert(event, sessionDerived) ||
    // 外部から貼った文字列での置換 (#1143)。1 件ずつは短くても、Pure Typing が外部入力として扱う
    isExternalReplacement(event)
  ) {
    return 'recordedSeparately';
  }
  return keyPress ? explainByKey(event, keyPress, batch) : 'unattributed';
}

/**
 * 直前の打鍵でこの挿入を説明できるか。1 回の打鍵が説明するのは、打ったそのままの文字 1 回と、その前の補完・補助
 * 1 回まで (確定文字 `.` で補完を確定すると、補完の挿入と `.` の 2 回の編集になる)。押し続けている間の繰り返しは、
 * 同じ打鍵の続きとして認める。説明できたら、使ったことを `keyPress` に書く。
 */
function explainByKey(event: StoredEvent, keyPress: KeyPress, batch: number): EditEvidence {
  if (keyPress.spent) return 'unattributed';
  const data = event.data as string;
  const elapsed = event.timestamp - keyPress.timestamp;
  const inWindow = elapsed >= 0 && elapsed <= KEYSTROKE_EDIT_WINDOW_MS;

  if (isDirectKeyOutput(keyPress.key, data)) {
    const first = keyPress.directBatch === null || keyPress.directBatch === batch;
    const repeat = keyPress.held && keyPress.directBatch !== null;
    if (!(first && inWindow) && !repeat) return 'unattributed';
    keyPress.directBatch = batch;
    return 'keystroke';
  }

  const { assist, directBatch } = keyPress;
  const first = assist === null ? directBatch === null || directBatch === batch : assist.batch === batch;
  const repeat = keyPress.held && assist?.data === data;
  if (!(first && inWindow) && !repeat) return 'unattributed';
  keyPress.assist = { batch, data };
  return 'editorAssist';
}

/** 打鍵がそのまま出す文字か。Enter の自動字下げと Tab の空白はここに入れ、括弧の自動閉じや補完は入れない。 */
function isDirectKeyOutput(key: string, data: string): boolean {
  if (key === 'Enter') return /^\r?\n[ \t]*$/.test(data);
  if (key === 'Tab') return /^[ \t]+$/.test(data);
  // 配列・デッドキー・全角入力では `key` と出る文字が違うことがあるので、一致は求めない
  return (isSingleCharacter(key) || OPAQUE_CHARACTER_KEYS.has(key)) && isSingleCharacter(data) && !/[\r\n]/.test(data);
}

function isSingleCharacter(text: string): boolean {
  return text.length === 1 || (text.length === 2 && (text.codePointAt(0) ?? 0) > 0xffff);
}
