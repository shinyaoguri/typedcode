/**
 * `@typedcode/verifier/replay` — 記録された文書の再生 (#1398 / ADR-0054 §3)。
 *
 * proof のイベント列から、任意の位置の文書を組み立てる。検証とは独立で、再生できることは証明の成功を意味しない。
 *
 * - **順序は記録の index だけ**: 時刻で並べ替えない。複数の proof は独立した列で、横断の順序は作らない
 * - **適用できないイベントを黙って飛ばさない**: 既定では、位置と理由を返してそこで止まる。飛ばして続けるのは
 *   `allowPartial` を渡したときだけで、どのイベントから先が再現できていないかを必ず添える
 * - **開いた時点の複製を読む**: 開いた後に元の object を書き換えても、再生もビューも変わらない
 * - 1 イベントの適用の規則は shared の `replayStepOf` で、検証の内容再生 (`verifyContentReplay`) と同じ
 *
 * 再現しないもの (標準出力・実行環境・乱数・時刻・記録に無い操作) は README の「記録を再生する」。
 */

import {
  identifyProofSpec,
  isDivergentContentSnapshot,
  replayStepOf,
  spliceText,
  verifyDeclaredEventArrayStructure,
  type ReplayEdit,
  type StoredEvent,
} from '@typedcode/shared';
import { assertVerifyOptions } from './context.js';
import { copySupport } from './project.js';
import { SubmissionContainer } from './readSubmission.js';
import {
  copyEvent,
  firstUnknownEvent,
  frozenCopy,
  viewEvent,
  type CopiedEvent,
  type ReplayEvent,
} from './replayEvents.js';
import { REGISTERED_SPECS, type ProofResult, type ProofSupport, type SpecId, type VerifyOptions } from './types.js';
import { runVerification } from './verify.js';

export type {
  Recorded,
  ReplayEditReason,
  ReplayEffect,
  ReplayEvent,
  ReplayExecution,
  ReplayTextRange,
} from './replayEvents.js';

/** イベントビューと再生の結果の形の版。形を変えたら上げる (検証の結果の版・仕様の版とは別) */
export const REPLAY_VIEW_SCHEMA = 1 as const;

export interface ReplayOptions {
  /** 文書の識別子 (提出物の中のパスなど)。ビューにそのまま写す。省略は null */
  documentId?: string;
  /**
   * 部分再生。適用できないイベントを飛ばして続け、対応していない版・構造不正の proof も、イベントを読めれば開く。
   * 再現できていない範囲は `partial` の状態と `gap` で返し、完了 (`complete`) にはしない。既定は false
   */
  allowPartial?: boolean;
}

/** 再現できていない理由 */
export type ReplayGapCode =
  /** 雛形のデータの形が不正 */
  | 'template-data-invalid'
  /** snapshot のデータの形が不正 */
  | 'snapshot-data-invalid'
  /** 編集のデータの形が不正 */
  | 'edit-data-invalid'
  /** 編集の範囲が、その時点の文書の外 */
  | 'edit-out-of-bounds'
  /** 対応していない版 (`allowPartial` のときだけ) */
  | 'spec-not-supported'
  /** 版の構造をしていない (`allowPartial` のときだけ) */
  | 'structure-invalid';

/** 再現できていない範囲。`fromEventIndex` のイベントから先のすべて */
export interface ReplayGap {
  code: ReplayGapCode;
  /** 最初に再現できなかったイベントの index。後の雛形や snapshot が文書を置き換えても、範囲は閉じない */
  fromEventIndex: number;
  /** この位置までに、適用できずに飛ばしたイベントの数 */
  skippedEvents: number;
}

/** 位置 `position` (適用したイベントの数。0 は空の文書) の状態 */
export type ReplayState =
  /** 記録どおりに再現した */
  | { status: 'exact'; position: number; content: string }
  /** 一部を再現できていない文書 (`allowPartial` のときだけ) */
  | { status: 'partial'; position: number; content: string; gap: ReplayGap }
  /** 適用できないイベントより先なので、文書は無い */
  | { status: 'stopped'; position: number; gap: ReplayGap };

/** 1 イベントの適用。`position` は適用した後の位置 (`event.index + 1`) */
export interface ReplayFrame {
  event: ReplayEvent;
  /** 文書のどこを何に置き換えたか。文書に作用しない・適用できないイベントは null */
  edit: { offset: number; deletedLength: number; insertedText: string } | null;
  /**
   * snapshot が、直前までの再生と違う本文で文書を置き換えたか。true なら、その間の編集は記録に無い
   * (過程を推測して補わない)
   */
  unrecordedChange: boolean;
  state: ReplayState;
}

/** 最後まで再生した結果と、提出された本文 (`proof.content`) の比較 */
export type ReplayConclusion =
  /** すべて再現でき、最後の文書が提出された本文と一致する */
  | { status: 'complete'; content: string }
  /** すべて再現できたが、提出された本文と違う。`mismatchOffset` は最初に違う位置 (UTF-16 のコード単位) */
  | { status: 'content-mismatch'; content: string; mismatchOffset: number }
  /** 一部を再現できていない (`allowPartial` のときだけ)。本文と一致していても完了にはしない */
  | { status: 'partial'; content: string; gap: ReplayGap }
  /** 適用できないイベントで止まった */
  | { status: 'stopped'; gap: ReplayGap };

/**
 * 再生している記録を検証したか。`checked` は「この再生と同じ複製を検証した」ことだけを表し、合格は意味しない
 * (結論と検査の範囲は `result` の `decision`・`checks`・`evaluation` を読む)
 */
export type ReplayVerification = { status: 'not-verified' } | { status: 'checked'; result: ProofResult };

export interface ProofReplay {
  readonly viewSchema: typeof REPLAY_VIEW_SCHEMA;
  readonly document: {
    /** `ReplayOptions.documentId` */
    readonly id: string | null;
    /** proof が名乗るファイル名 (未信頼) */
    readonly filename: string | null;
  };
  readonly support: ProofSupport;
  readonly verification: ReplayVerification;
  readonly eventCount: number;
  /** `index` 番目のイベントのビュー */
  event(index: number): ReplayEvent;
  /** イベントを先頭から `position` 件適用した状態 (0 から `eventCount` まで) */
  at(position: number): ReplayState;
  /** `fromPosition` の状態から 1 件ずつ適用する。適用できないイベントで止まるときは、それを最後の 1 件として返す */
  frames(fromPosition?: number): IterableIterator<ReplayFrame>;
  /** 最後まで再生して、提出された本文と比べる */
  conclusion(): ReplayConclusion;
}

export type ReplayOpenResult =
  | { status: 'opened'; replay: ProofReplay }
  | {
      /** 開けなかった。文書は組み立てていない */
      status: 'unavailable';
      code: 'spec-not-supported' | 'structure-invalid';
      support: ProofSupport;
      documentId: string | null;
      /** 原因が 1 つのイベント (その仕様に無い型・壊れた形) と分かるときの、最初の index */
      eventIndex?: number;
      verification: ReplayVerification;
    };

/** 位置ごとの再生の途中の値 (書き換えない) */
interface Cursor {
  position: number;
  content: string;
  gap: ReplayGap | null;
}

/** 途中の文書を残す間隔の下限と、残す数の上限 (長い記録でも、文書の写しを際限なく持たない) */
const KEYFRAME_INTERVAL = 100;
const MAX_KEYFRAMES = 200;

/** 任意の位置の文書を組み立てる。通った位置を間引いて残し、そこからやり直す */
class Timeline {
  readonly #events: readonly CopiedEvent[];
  readonly #allowPartial: boolean;
  readonly #interval: number;
  /** `k * interval` の位置の値 (先頭から隙間なく並ぶ) */
  readonly #keyframes: Cursor[];
  #last: Cursor;

  constructor(events: readonly CopiedEvent[], allowPartial: boolean, gap: ReplayGap | null) {
    this.#events = events;
    this.#allowPartial = allowPartial;
    this.#interval = Math.max(KEYFRAME_INTERVAL, Math.ceil(events.length / MAX_KEYFRAMES));
    this.#last = { position: 0, content: '', gap };
    this.#keyframes = [this.#last];
  }

  cursorAt(position: number): Cursor {
    const keyframe = this.#keyframes[Math.min(Math.floor(position / this.#interval), this.#keyframes.length - 1)]!;
    const last = this.#last;
    let cursor = last.position <= position && last.position > keyframe.position ? last : keyframe;
    while (cursor.position < position) cursor = this.advance(cursor).cursor;
    this.#last = cursor;
    return cursor;
  }

  /** `cursor` の次の 1 件を適用する */
  advance(cursor: Cursor): { cursor: Cursor; edit: ReplayEdit | null } {
    const { position, content, gap } = cursor;
    let next: Cursor;
    let edit: ReplayEdit | null = null;
    if (this.isStopped(cursor)) {
      next = { position: position + 1, content, gap };
    } else {
      const step = replayStepOf(content, this.#events[position] as StoredEvent);
      if (step.kind === 'invalid') {
        const skipped = gap
          ? { ...gap, skippedEvents: gap.skippedEvents + 1 }
          : { code: step.code, fromEventIndex: position, skippedEvents: 1 };
        next = { position: position + 1, content, gap: skipped };
      } else {
        if (step.kind === 'edit') edit = step.edit;
        next = { position: position + 1, content: edit ? spliceText(content, edit) : content, gap };
      }
    }
    if (next.position === this.#keyframes.length * this.#interval) this.#keyframes.push(next);
    return { cursor: next, edit };
  }

  isStopped(cursor: Cursor): boolean {
    return cursor.gap !== null && !this.#allowPartial;
  }

  stateOf(cursor: Cursor): ReplayState {
    const { position, content, gap } = cursor;
    if (gap === null) return { status: 'exact', position, content };
    if (this.isStopped(cursor)) return { status: 'stopped', position, gap: { ...gap } };
    return { status: 'partial', position, content, gap: { ...gap } };
  }
}

function firstDifference(a: string, b: string): number {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
}

function assertInteger(value: number, max: number, name: string): void {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${name} must be an integer from 0 to ${max}`);
  }
}

interface ReplaySource {
  events: readonly CopiedEvent[];
  submittedContent: unknown;
  filename: string | null;
  documentId: string | null;
  support: ProofSupport;
  verification: ReplayVerification;
  allowPartial: boolean;
  gap: ReplayGap | null;
}

function createReplay(source: ReplaySource): ProofReplay {
  const { events, submittedContent, documentId, support } = source;
  const timeline = new Timeline(events, source.allowPartial, source.gap);
  const spec = support.status === 'supported' ? support.spec : undefined;
  const view = (index: number): ReplayEvent => viewEvent(events[index]!, index, documentId, spec);

  function* frames(fromPosition: number): Generator<ReplayFrame, void> {
    let cursor = timeline.cursorAt(fromPosition);
    while (cursor.position < events.length && !timeline.isStopped(cursor)) {
      const before = cursor.content;
      const index = cursor.position;
      const { cursor: next, edit } = timeline.advance(cursor);
      cursor = next;
      yield {
        event: view(index),
        edit: edit && { offset: edit.offset, deletedLength: edit.rangeLength, insertedText: edit.text },
        unrecordedChange: isDivergentContentSnapshot(events[index] as StoredEvent, before),
        state: timeline.stateOf(cursor),
      };
    }
  }

  return Object.freeze<ProofReplay>({
    viewSchema: REPLAY_VIEW_SCHEMA,
    document: Object.freeze({ id: documentId, filename: source.filename }),
    support: frozenCopy(support),
    verification: source.verification,
    eventCount: events.length,
    event(index) {
      assertInteger(index, events.length - 1, 'index');
      return view(index);
    },
    at(position) {
      assertInteger(position, events.length, 'position');
      return timeline.stateOf(timeline.cursorAt(position));
    },
    frames(fromPosition = 0) {
      assertInteger(fromPosition, events.length, 'fromPosition');
      return frames(fromPosition);
    },
    conclusion() {
      const state = timeline.stateOf(timeline.cursorAt(events.length));
      if (state.status === 'stopped') return { status: 'stopped', gap: state.gap };
      if (state.status === 'partial') return { status: 'partial', content: state.content, gap: state.gap };
      const { content } = state;
      // 対応している proof の `content` は文字列 (構造の検査が確かめている)
      const submitted = submittedContent as string;
      if (content === submitted) return { status: 'complete', content };
      return { status: 'content-mismatch', content, mismatchOffset: firstDifference(content, submitted) };
    },
  });
}

/** 構造不正の原因が 1 つのイベントなら、その index */
function faultyEventIndex(input: unknown, support: ProofSupport): number | undefined {
  const structure = verifyDeclaredEventArrayStructure(input);
  if (!structure.valid) return structure.errorAt;
  const { version, kind, specVersion } = support.declared ?? {};
  const named = version === undefined ? `${kind}@${specVersion}` : `legacy-typing-proof@${version}`;
  const spec = REGISTERED_SPECS.find((id): id is SpecId => id === named);
  if (!spec) return undefined;
  const index = firstUnknownEvent((input as { proof: { events: StoredEvent[] } }).proof.events, spec);
  return index === -1 ? undefined : index;
}

const NOT_VERIFIED: ReplayVerification = Object.freeze({ status: 'not-verified' });

function assertReplayOptions(options: ReplayOptions, caller: string): void {
  if (typeof options !== 'object' || options === null) throw new TypeError(`${caller}: options must be an object`);
  if (options.documentId !== undefined && typeof options.documentId !== 'string') {
    throw new TypeError(`${caller}: options.documentId must be a string`);
  }
  if (options.allowPartial !== undefined && typeof options.allowPartial !== 'boolean') {
    throw new TypeError(`${caller}: options.allowPartial must be a boolean`);
  }
}

function open(input: unknown, options: ReplayOptions, verification: ReplayVerification): ReplayOpenResult {
  const support = copySupport(identifyProofSpec(input));
  const documentId = options.documentId ?? null;
  const allowPartial = options.allowPartial ?? false;
  const supported = support.status === 'supported';
  const code = support.status === 'unsupported' ? 'spec-not-supported' : 'structure-invalid';

  if (!supported && !(allowPartial && verifyDeclaredEventArrayStructure(input).valid)) {
    const eventIndex = support.code === 'structure-invalid' ? faultyEventIndex(input, support) : undefined;
    return {
      status: 'unavailable',
      code,
      support,
      documentId,
      ...(eventIndex === undefined ? {} : { eventIndex }),
      verification,
    };
  }

  const proof = input as { proof: { events: StoredEvent[] }; content?: unknown; filename?: unknown };
  return {
    status: 'opened',
    replay: createReplay({
      events: proof.proof.events.map(copyEvent),
      submittedContent: proof.content,
      filename: typeof proof.filename === 'string' ? proof.filename : null,
      documentId,
      support,
      verification,
      allowPartial,
      gap: supported ? null : { code, fromEventIndex: 0, skippedEvents: 0 },
    }),
  };
}

/**
 * proof 1 件の記録を、その仕様の規則で再生できるように開く。`input` は JSON.parse した proof (型を信じない)。
 * 検証はしない (`verification` は `not-verified`)。
 */
export function openReplay(input: unknown, options: ReplayOptions = {}): ReplayOpenResult {
  assertReplayOptions(options, 'openReplay');
  return open(input, options, NOT_VERIFIED);
}

/**
 * proof 1 件を検証し、**検証したのと同じ複製**を再生できるように開く。検証の結果は `verification.result` に入る。
 *
 * 検証済みの結果を外から渡す口は持たない (別の proof の結果を添えると、再生と検証の対応が崩れる。ADR-0054 §1)。
 * 検証に落ちた proof も開く (合格かは `verification.result.decision` を見る)
 */
export async function verifyAndOpenReplay(
  input: unknown,
  verifyOptions: VerifyOptions,
  options: ReplayOptions = {}
): Promise<ReplayOpenResult> {
  assertVerifyOptions(verifyOptions, 'verifyAndOpenReplay');
  assertReplayOptions(options, 'verifyAndOpenReplay');
  const copy: unknown = structuredClone(input);
  const { result } = await runVerification(copy, verifyOptions);
  return open(copy, options, Object.freeze({ status: 'checked', result: frozenCopy(result) }));
}

/** 提出物の proof 1 件の再生 */
export interface SubmissionReplay {
  /** 提出物の中のパス (未信頼)。JSON 単体には付かない */
  path?: string;
  opened: ReplayOpenResult;
}

/**
 * 提出物の proof ごとに、独立した再生を返す (`container.proofs` と同じ順)。文書の識別子は提出物の中のパス。
 * index は文書ごとに 0 から始まり、文書どうしの前後は決めない (時刻だけでは確定できない)。証明として読めなかったファイルは
 * `container.unreadable` にある
 */
export function openSubmissionReplays(
  container: SubmissionContainer,
  options: Pick<ReplayOptions, 'allowPartial'> = {}
): SubmissionReplay[] {
  if (!SubmissionContainer.is(container)) {
    throw new TypeError('openSubmissionReplays: the container must be the one readSubmission returned');
  }
  return container.proofs.map(({ path, proof }) =>
    path === undefined
      ? { opened: openReplay(proof, { allowPartial: options.allowPartial }) }
      : { path, opened: openReplay(proof, { allowPartial: options.allowPartial, documentId: path }) }
  );
}
