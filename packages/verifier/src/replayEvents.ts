/**
 * 再生の共通イベントビュー (#1398 / ADR-0054 §3)。
 *
 * 記録されたイベント 1 件を、どの仕様でも同じ形で読めるようにする派生表現。元のイベントは変えず、`index` で原本へたどれる。
 * その仕様に無い情報は推測せず `unavailable` にする。値はすべて記録の申告で、正しさは検証 (`verifyProof`) が別に決める。
 */

import {
  LEGACY_1_2_0_EVENT_TYPES,
  TYPING_PROOF_V1_EVENT_TYPES,
  TYPING_PROOF_V2_EVENT_TYPES,
  isInternalPasteAuditEvent,
  typingProofV2,
  type StoredEvent,
} from '@typedcode/shared';
import type { SpecId } from './types.js';

/** 記録されていればその値、無ければ無い理由 */
export type Recorded<T> =
  | { status: 'recorded'; value: T }
  | {
      status: 'unavailable';
      /** `not-in-spec`: その仕様が記録しない。`not-recorded`: このイベントに記録が無い。`malformed`: 仕様の形でない */
      reason: 'not-in-spec' | 'not-recorded' | 'malformed';
    };

/** イベントの、文書への作用の種類 */
export type ReplayEffect =
  /** 文書の一部を置き換える編集 (挿入・削除・置換) */
  | 'edit'
  /** 雛形で文書全体を置き換える */
  | 'template'
  /** 取得した時点の本文で文書全体を置き換える */
  | 'snapshot'
  /** 内部ペーストの監査の記録。文書には作用しない (実際の挿入は別のイベント) */
  | 'internal-paste-audit'
  /** 文書に作用しない */
  | 'none';

/** 編集の原因 (typing-proof@2 だけが記録する。値の一覧は system-spec §4.12)。editor の申告 */
export interface ReplayEditReason {
  kind: string;
  /** 同じ変更でまとめて起きた編集 (複数カーソル・すべて置換) に付く番号 */
  group: number;
  /** 置換の文字列の出どころ。置換でなければ null */
  replacementSource: string | null;
}

/**
 * プログラムの実行の記録。開始と結果を表示するためのもので、再実行はしない。標準出力の本文はどの仕様も記録していないので、
 * ここにも無い (ADR-0021)
 */
export interface ReplayExecution {
  phase: 'start' | 'result';
  outcome: Recorded<string>;
  /** 終了コードを得られなかった実行 (中断・時間切れなど) は、記録された null */
  exitCode: Recorded<number | null>;
  elapsedMs: Recorded<number>;
}

/** Monaco の範囲 (行と列は 1 始まり) */
export interface ReplayTextRange {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

export interface ReplayEvent {
  /** 元の `proof.events` の添字 (0 始まり)。再生の順序はこの順 */
  index: number;
  /** このイベントが属する文書 (`ProofReplay.document.id` と同じ)。index は文書ごとに独立 */
  documentId: string | null;
  /** 記録された時刻 (記録の開始からの ms)。同じ値や逆行もそのまま返し、順序には使わない */
  timestamp: number;
  type: string;
  inputType: string | null;
  effect: ReplayEffect;
  /** 記録された編集の位置 (UTF-16 のコード単位)。無いか数でなければ null (`range` だけの編集もある) */
  rangeOffset: number | null;
  /** 記録された、置き換える長さ (UTF-16 のコード単位) */
  rangeLength: number | null;
  range: ReplayTextRange | null;
  /** 編集の原因。`contentChange` でなければ null */
  editReason: Recorded<ReplayEditReason> | null;
  /** 実行の記録。`codeExecution` でなければ null */
  execution: ReplayExecution | null;
  /** 記録された `data` の複製 (未信頼。形はイベント型と仕様による) */
  data: unknown;
}

/** 開いたときに複製した、再生が読むイベント。元の object とは何も共有しない */
export type CopiedEvent = Readonly<
  Pick<StoredEvent, 'timestamp' | 'type' | 'inputType' | 'data' | 'rangeOffset' | 'rangeLength' | 'range' | 'edit'>
>;

/**
 * JSON の値を深く複製して凍結する。提出物の値は深い入れ子を持てるので、再帰ではなく明示的なスタックでたどる
 * (shared の構造検査と同じ)。`__proto__` のキーは、開く前の構造検査が拒んでいる
 */
export function frozenCopy<T>(source: T): T {
  if (typeof source !== 'object' || source === null) return source;
  const copies = new Map<object, object>();
  const pending: object[] = [];
  const copyOf = (value: unknown): unknown => {
    if (typeof value !== 'object' || value === null) return value;
    let copy = copies.get(value);
    if (!copy) {
      copy = Array.isArray(value) ? [] : {};
      copies.set(value, copy);
      pending.push(value);
    }
    return copy;
  };
  const root = copyOf(source);
  for (let value = pending.pop(); value; value = pending.pop()) {
    const copy = copies.get(value) as Record<string, unknown>;
    for (const [key, child] of Object.entries(value)) copy[key] = copyOf(child);
  }
  for (const copy of copies.values()) Object.freeze(copy);
  return root as T;
}

/** 再生が読む欄だけを複製する */
export function copyEvent(event: StoredEvent): CopiedEvent {
  return Object.freeze({
    timestamp: event.timestamp,
    type: event.type,
    inputType: event.inputType ?? null,
    data: frozenCopy(event.data ?? null),
    rangeOffset: event.rangeOffset ?? null,
    rangeLength: event.rangeLength ?? null,
    range: frozenCopy(event.range ?? null),
    edit: frozenCopy(event.edit ?? null),
  });
}

/** 仕様ごとに現れてよいイベント型 */
const EVENT_TYPES: Readonly<Record<SpecId, ReadonlySet<string>>> = {
  'legacy-typing-proof@1.2.0': new Set(LEGACY_1_2_0_EVENT_TYPES),
  'typing-proof@1': new Set(TYPING_PROOF_V1_EVENT_TYPES),
  'typing-proof@2': new Set(TYPING_PROOF_V2_EVENT_TYPES),
};

/** その仕様に無い型の、最初のイベントの index。無ければ -1 */
export function firstUnknownEvent(events: readonly { type: string }[], spec: SpecId): number {
  return events.findIndex((event) => !EVENT_TYPES[spec].has(event.type));
}

const NOT_RECORDED = { status: 'unavailable', reason: 'not-recorded' } as const;

function recorded<T>(value: unknown, isExpected: (value: unknown) => value is T): Recorded<T> {
  if (value === undefined) return NOT_RECORDED;
  return isExpected(value) ? { status: 'recorded', value } : { status: 'unavailable', reason: 'malformed' };
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isNumber = (value: unknown): value is number => typeof value === 'number';
const numberOrNull = (value: unknown): number | null => (isNumber(value) ? value : null);
const isNumberOrNull = (value: unknown): value is number | null => value === null || isNumber(value);

/** 4 つの数がそろった範囲だけを返す (legacy の構造検査は range の形を見ない) */
function rangeOf(range: CopiedEvent['range']): ReplayTextRange | null {
  const fields = (typeof range === 'object' && range !== null ? range : {}) as unknown as Record<string, unknown>;
  const { startLineNumber, startColumn, endLineNumber, endColumn } = fields;
  if (!isNumber(startLineNumber) || !isNumber(startColumn) || !isNumber(endLineNumber) || !isNumber(endColumn)) {
    return null;
  }
  return { startLineNumber, startColumn, endLineNumber, endColumn };
}

function effectOf(event: CopiedEvent): ReplayEffect {
  switch (event.type) {
    case 'templateInjection':
      return 'template';
    case 'contentSnapshot':
      return 'snapshot';
    case 'contentChange':
      return isInternalPasteAuditEvent(event as StoredEvent) ? 'internal-paste-audit' : 'edit';
    default:
      return 'none';
  }
}

/** 編集の原因。typing-proof@2 と分かっている記録でだけ読む (ほかの仕様の `edit` は hash に入らない) */
function editReasonOf(event: CopiedEvent, spec: SpecId | undefined): ReplayEvent['editReason'] {
  if (event.type !== 'contentChange') return null;
  if (spec !== 'typing-proof@2') return { status: 'unavailable', reason: 'not-in-spec' };
  try {
    const edit = typingProofV2.validateEventEditV2(event.type, event.edit);
    return edit ? { status: 'recorded', value: { ...edit } } : NOT_RECORDED;
  } catch {
    return { status: 'unavailable', reason: 'malformed' };
  }
}

/** 実行の記録。結果を記録する前の版 (`data` が null) は、結果の分からない開始として読む (ADR-0021) */
function executionOf(event: CopiedEvent): ReplayExecution | null {
  if (event.type !== 'codeExecution') return null;
  const data = (typeof event.data === 'object' && event.data !== null ? event.data : {}) as Record<string, unknown>;
  return {
    phase: data.phase === 'result' ? 'result' : 'start',
    outcome: recorded(data.outcome, isString),
    exitCode: recorded(data.exitCode, isNumberOrNull),
    elapsedMs: recorded(data.elapsedMs, isNumber),
  };
}

/** 複製したイベントを共通の形で見せる。`spec` は対応している proof のときだけ渡す */
export function viewEvent(
  event: CopiedEvent,
  index: number,
  documentId: string | null,
  spec: SpecId | undefined
): ReplayEvent {
  return {
    index,
    documentId,
    timestamp: event.timestamp,
    type: event.type,
    inputType: event.inputType,
    effect: effectOf(event),
    rangeOffset: numberOrNull(event.rangeOffset),
    rangeLength: numberOrNull(event.rangeLength),
    range: rangeOf(event.range),
    editReason: editReasonOf(event, spec),
    execution: executionOf(event),
    data: event.data,
  };
}
