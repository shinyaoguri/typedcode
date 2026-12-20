/**
 * `typing-proof@2` のイベントの検査: 編集の原因 `edit` と、イベントごとの `data` (#1140、system-spec §4.12)。
 *
 * どれも event の hash (`computeEventHashV2`) の入口で掛かるので、形の合わないイベントは hash を計算できない
 * (書き手は記録できず、検証器ではチェーンの失敗になる)。違反は `SpecV1Error` (版によらない検査の部品と共通の例外。
 * `code` で分岐する) を投げる。
 */

import type { EditorAssistDeclaration } from '../../types/events.js';
import type { ScreenshotCaptureType } from '../../types/screenshot.js';
import { MAX_IDENTIFIER_LENGTH_V1, SHA256_HEX_V1 } from '../typingProofV1/constants.js';
import { SpecV1Error } from '../typingProofV1/errors.js';
import {
  requireBoundedString,
  requireCount,
  requireExactKeys,
  requirePattern,
  requirePlainObject,
} from '../typingProofV1/inputChecks.js';
import type { SignedEnvelopeV1 } from '../typingProofV1/payloads.js';
import {
  CHECKPOINT_RECEIVED_DATA_KEYS_V2,
  EDIT_EVENT_TYPE_V2,
  EDIT_KEYS_V2,
  EDIT_KINDS_V2,
  ENVIRONMENT_PROBE_DATA_KEYS_V2,
  MAX_RECORDED_TEXT_LENGTH_V2,
  PROBE_STATUSES_V2,
  PROBE_TRIGGERS_V2,
  RECORDED_TEXT_KEYS_V2,
  REPLACE_EDIT_KINDS_V2,
  REPLACE_PERFORMED_DATA_KEYS_V2,
  SCREENSHOT_FAILED_DATA_KEYS_V2,
  SCREENSHOT_FAILURE_REASONS_V2,
  SEARCH_PERFORMED_DATA_KEYS_V2,
  TEXT_SOURCES_V2,
  type AddedEventTypeV2,
  type EditKindV2,
  type ProbeStatusV2,
  type ProbeTriggerV2,
  type ScreenshotFailureReasonV2,
  type TextSourceV2,
} from './constants.js';
import { validateSebAttestationPayloadV1, validateSignedEnvelopeV2, type SebAttestationPayloadV1 } from './payloads.js';

/** 編集の原因 (`contentChange` だけが持つ)。editor の申告で、改造した editor は偽れる (ADR-0068 の表の 9 行目) */
export interface EditV2 {
  kind: EditKindV2;
  /** 同じ変更イベントの編集に振る番号 (複数カーソル・すべて置換)。`replacePerformed` の `group` と対になる */
  group: number;
  /** 置換の文字列の出どころ。`replace` / `replaceAll` だけが持ち、ほかの `kind` では null */
  replacementSource: TextSourceV2 | null;
}

/** 検索語・置換の文字列。`text` は先頭の 1,000 文字まで、`length` は元の長さ (どちらも UTF-16 のコード単位) */
export interface RecordedTextV2 {
  text: string;
  length: number;
}

export interface SearchPerformedDataV2 {
  query: RecordedTextV2;
  querySource: TextSourceV2;
  regex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
}

export interface ReplacePerformedDataV2 extends SearchPerformedDataV2 {
  replacement: RecordedTextV2;
  replacementSource: TextSourceV2;
  preserveCase: boolean;
  /** この置換による編集の `edit.group` */
  group: number;
  /** 一致の数 (1 以上)。数えられなければ null。隣り合う一致はまとまるので、編集の数とは一致しないことがある */
  matchCount: number | null;
}

export interface ScreenshotFailedDataV2 {
  /** 撮影の契機。`screenshotCapture` と同じく値の一覧では検査しない (知らない値がありうる前提で読む) */
  captureType: ScreenshotCaptureType;
  reason: ScreenshotFailureReasonV2;
}

export interface CheckpointReceivedDataV2 {
  checkpointIndex: number;
  /** 受け取った envelope の `computeCheckpointEnvelopeHashV2` */
  envelopeHash: string;
}

/** `@1` までの `EnvironmentProbeData` と違い、どのキーも必須 (`editorAssist` は取れなければ null) */
export interface EnvironmentProbeDataV2 {
  webdriver: boolean | null;
  automationGlobals: string[];
  editorAssist: EditorAssistDeclaration | null;
  trigger: ProbeTriggerV2;
  status: ProbeStatusV2;
}

/** `data` の形を仕様が決めているイベント型と、その `data` */
export interface EventDataByTypeV2 {
  searchPerformed: SearchPerformedDataV2;
  replacePerformed: ReplacePerformedDataV2;
  sebAttestation: SignedEnvelopeV1<SebAttestationPayloadV1>;
  sebAbsent: Record<string, never>;
  screenshotFailed: ScreenshotFailedDataV2;
  checkpointReceived: CheckpointReceivedDataV2;
  environmentProbe: EnvironmentProbeDataV2;
}

/** 上の型のどれかの `data` */
export type AddedEventDataV2 = EventDataByTypeV2[keyof EventDataByTypeV2];

// ============================================================================
// 検査の部品
// ============================================================================

/** 一覧のどれかであること */
function requireOneOf<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (!(allowed as readonly unknown[]).includes(value)) throw new SpecV1Error('field-invalid', path);
  return value as T;
}

function requireBooleans(data: Record<string, unknown>, keys: readonly string[]): void {
  for (const key of keys) {
    if (typeof data[key] !== 'boolean') throw new SpecV1Error('field-invalid', `data.${key}`);
  }
}

const isHighSurrogate = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff;
const isLowSurrogate = (unit: number): boolean => unit >= 0xdc00 && unit <= 0xdfff;

// ============================================================================
// 検索語・置換の文字列
// ============================================================================

/**
 * 検索語・置換の文字列を、証明に残す形にする。1,000 文字を超えたら先頭だけを残し、元の長さを添える。切る位置が
 * サロゲートの組の途中なら 1 つ手前で切る (片方だけのサロゲートは正準化 C が拒否する)。
 */
export function truncateRecordedTextV2(value: string): RecordedTextV2 {
  const max = MAX_RECORDED_TEXT_LENGTH_V2;
  if (value.length <= max) return { text: value, length: value.length };
  const splitsPair = isHighSurrogate(value.charCodeAt(max - 1)) && isLowSurrogate(value.charCodeAt(max));
  return { text: value.slice(0, splitsPair ? max - 1 : max), length: value.length };
}

/** `truncateRecordedTextV2` が返しうる長さの組か: 上限までは `text` が全体、超えたら上限ちょうどか 1 つ手前 */
function requireRecordedText(raw: unknown, path: string): void {
  const recorded = requirePlainObject(raw, path);
  requireExactKeys(recorded, RECORDED_TEXT_KEYS_V2, path);
  const { text } = recorded;
  if (typeof text !== 'string') throw new SpecV1Error('field-invalid', `${path}.text`);
  const length = requireCount(recorded.length, `${path}.length`);
  const max = MAX_RECORDED_TEXT_LENGTH_V2;
  const matches = length <= max ? text.length === length : text.length === max || text.length === max - 1;
  if (!matches) throw new SpecV1Error('field-invalid', `${path}.length`);
}

// ============================================================================
// edit
// ============================================================================

function validateEdit(raw: unknown): EditV2 {
  const edit = requirePlainObject(raw, 'edit');
  requireExactKeys(edit, EDIT_KEYS_V2, 'edit');
  const kind = requireOneOf(edit.kind, EDIT_KINDS_V2, 'edit.kind');
  const group = requireCount(edit.group, 'edit.group');
  if ((REPLACE_EDIT_KINDS_V2 as readonly string[]).includes(kind)) {
    const replacementSource = requireOneOf(edit.replacementSource, TEXT_SOURCES_V2, 'edit.replacementSource');
    return { kind, group, replacementSource };
  }
  if (edit.replacementSource !== null) throw new SpecV1Error('field-invalid', 'edit.replacementSource');
  return { kind, group, replacementSource: null };
}

/** イベントの `edit` を検査する: `contentChange` では必須、ほかの型では null (無いのも null とみなす) */
export function validateEventEditV2(type: string, edit: unknown): EditV2 | null {
  if (type === EDIT_EVENT_TYPE_V2) return validateEdit(edit);
  if (edit !== undefined && edit !== null) throw new SpecV1Error('field-invalid', 'edit');
  return null;
}

// ============================================================================
// イベントごとの data
// ============================================================================

function requireSearchFields(data: Record<string, unknown>): void {
  requireRecordedText(data.query, 'data.query');
  requireOneOf(data.querySource, TEXT_SOURCES_V2, 'data.querySource');
  requireBooleans(data, ['regex', 'matchCase', 'wholeWord']);
}

function requireSearchPerformed(data: Record<string, unknown>): void {
  requireExactKeys(data, SEARCH_PERFORMED_DATA_KEYS_V2, 'data');
  requireSearchFields(data);
}

function requireReplacePerformed(data: Record<string, unknown>): void {
  requireExactKeys(data, REPLACE_PERFORMED_DATA_KEYS_V2, 'data');
  requireSearchFields(data);
  requireRecordedText(data.replacement, 'data.replacement');
  requireOneOf(data.replacementSource, TEXT_SOURCES_V2, 'data.replacementSource');
  requireBooleans(data, ['preserveCase']);
  requireCount(data.group, 'data.group');
  // 一致が 0 件の置換はコードを変えないので、このイベントを残さない (ADR-0069 決定 3)
  if (data.matchCount !== null && requireCount(data.matchCount, 'data.matchCount') === 0) {
    throw new SpecV1Error('field-invalid', 'data.matchCount');
  }
}

function requireScreenshotFailed(data: Record<string, unknown>): void {
  requireExactKeys(data, SCREENSHOT_FAILED_DATA_KEYS_V2, 'data');
  requireBoundedString(data.captureType, MAX_IDENTIFIER_LENGTH_V1, 'data.captureType');
  requireOneOf(data.reason, SCREENSHOT_FAILURE_REASONS_V2, 'data.reason');
}

function requireCheckpointReceived(data: Record<string, unknown>): void {
  requireExactKeys(data, CHECKPOINT_RECEIVED_DATA_KEYS_V2, 'data');
  requireCount(data.checkpointIndex, 'data.checkpointIndex');
  requirePattern(data.envelopeHash, SHA256_HEX_V1, 'data.envelopeHash');
}

function requireEnvironmentProbe(data: Record<string, unknown>): void {
  requireExactKeys(data, ENVIRONMENT_PROBE_DATA_KEYS_V2, 'data');
  if (data.webdriver !== null) requireBooleans(data, ['webdriver']);
  const globals = data.automationGlobals;
  if (!Array.isArray(globals) || !globals.every((name) => typeof name === 'string')) {
    throw new SpecV1Error('field-invalid', 'data.automationGlobals');
  }
  // 中身の版は宣言自身の `schema` が持つ (ADR-0019) ので、ここでは object か null かだけを見る
  if (data.editorAssist !== null) requirePlainObject(data.editorAssist, 'data.editorAssist');
  requireOneOf(data.trigger, PROBE_TRIGGERS_V2, 'data.trigger');
  requireOneOf(data.status, PROBE_STATUSES_V2, 'data.status');
}

/** `ADDED_EVENT_TYPES_V2` に型を足して、ここに検査を書き忘れると tsc が落ちる */
const DATA_CHECKS: Readonly<Record<AddedEventTypeV2 | 'environmentProbe', (data: Record<string, unknown>) => void>> = {
  searchPerformed: requireSearchPerformed,
  replacePerformed: requireReplacePerformed,
  sebAttestation: (data) => {
    validateSignedEnvelopeV2(data, validateSebAttestationPayloadV1, 'data');
  },
  sebAbsent: (data) => requireExactKeys(data, [], 'data'),
  screenshotFailed: requireScreenshotFailed,
  checkpointReceived: requireCheckpointReceived,
  environmentProbe: requireEnvironmentProbe,
};

/**
 * イベントの `data` を検査する。見るのは `typing-proof@2` で足した型と `environmentProbe` だけで、ほかの型の `data` は
 * `@1` と同じくここでは見ない (`languageSet` は `deriveLanguageHistoryV1` が見る)。
 */
export function validateEventDataV2(type: string, data: unknown): void {
  if (!Object.hasOwn(DATA_CHECKS, type)) return;
  DATA_CHECKS[type as keyof typeof DATA_CHECKS](requirePlainObject(data, 'data'));
}
