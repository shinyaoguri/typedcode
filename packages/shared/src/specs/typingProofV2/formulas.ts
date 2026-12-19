/**
 * `typing-proof@2` の式: root・event・最終 hash (#1140、system-spec §4.12)。
 *
 * `@1` との違いはタグと、PoSW が無いこと、event の hash の対象に `edit` が入ること、root の exam の anchor が
 * `exam-package@2` だけを受けること。ドメイン分離 hash `H(tag, body)` (`taggedHashV1`)・正準化 C・`fingerprintHash`
 * (`computeFingerprintHashV1`)・`finalContentHash` (`computeContentHashV1`)・言語の履歴 (`deriveLanguageHistoryV1`)・
 * 最終 hash の入力の検査は、版の情報を持たないので `typingProofV1/` のものをそのまま使う。違反は `SpecV1Error`
 * (版によらない検査の部品と共通の例外。`code` で分岐する) を投げる。
 */

import { SpecV1Error } from '../typingProofV1/errors.js';
import {
  pickHashedEventFieldsV1,
  taggedHashV1,
  validateFinalHashInputV1,
  validateRootInputOf,
  type EventLikeV1,
  type FinalHashInputV1,
  type HashedEventFieldsV1,
  type RootAnchorOf,
  type RootInputOf,
} from '../typingProofV1/formulas.js';
import { requirePlainObject } from '../typingProofV1/inputChecks.js';
import { ADDED_EVENT_TYPES_V2, EXAM_PACKAGE_SPEC_V2, SPEC_V2_TAGS } from './constants.js';
import { validateEventDataV2, validateEventEditV2, type EditV2 } from './events.js';

// ============================================================================
// root
// ============================================================================

export type RootAnchorV2 = RootAnchorOf<typeof EXAM_PACKAGE_SPEC_V2>;
export type RootInputV2 = RootInputOf<typeof EXAM_PACKAGE_SPEC_V2>;

/** root の入力を検査する (`@1` と同じ検査で、exam の anchor は exam-package@2 だけを受ける) */
export function validateRootInputV2(raw: unknown): RootInputV2 {
  return validateRootInputOf(raw, EXAM_PACKAGE_SPEC_V2);
}

/** `root = H("typedcode:typing-proof@2:root", {mode, fingerprintHash, nonce, anchor})` */
export function computeRootV2(input: RootInputV2): string {
  return taggedHashV1(SPEC_V2_TAGS.root, validateRootInputV2(input));
}

// ============================================================================
// event
// ============================================================================

/** E⁻: event のうち hash の対象 (`@1` の 9 項目 + `edit`) */
export interface HashedEventFieldsV2 extends HashedEventFieldsV1 {
  edit: EditV2 | null;
}

const ADDED_EVENT_TYPES: ReadonlySet<string> = new Set(ADDED_EVENT_TYPES_V2);
/** `@2` で足したイベントでは null の項目 (コードの編集ではない。`languageSet` と同じ形) */
const EDIT_ONLY_FIELDS = ['inputType', 'rangeOffset', 'rangeLength', 'range'] as const;

/**
 * event を E⁻ に射影して検査する。欠けた項目は `@1` と同じく null にする (`edit` も。ただし `contentChange` では必須)。
 *
 * - `posw` のキーがあれば、値によらず拒否する。hash の対象に無い項目 (`description` など) は射影で落とすが、`posw` だけは
 *   黙って落とさない (計算していない PoSW を、持っているように見せられる。ADR-0068 決定 4)
 * - `@2` で足したイベントと `environmentProbe` の `data` は、仕様が決めた形であること (`validateEventDataV2`)
 */
export function pickHashedEventFieldsV2(event: EventLikeV1): HashedEventFieldsV2 {
  if (Object.hasOwn(requirePlainObject(event, 'event'), 'posw')) throw new SpecV1Error('key-set-mismatch', 'posw');
  const fields = pickHashedEventFieldsV1(event);
  const edit = validateEventEditV2(fields.type, event.edit);
  if (ADDED_EVENT_TYPES.has(fields.type)) {
    for (const key of EDIT_ONLY_FIELDS) {
      if (fields[key] !== null) throw new SpecV1Error('field-invalid', key);
    }
  }
  validateEventDataV2(fields.type, fields.data);
  return { ...fields, edit };
}

/** event の hash `h_i = H("typedcode:typing-proof@2:event", E⁻)` */
export function computeEventHashV2(event: EventLikeV1): string {
  return taggedHashV1(SPEC_V2_TAGS.event, pickHashedEventFieldsV2(event));
}

// ============================================================================
// 最終 hash
// ============================================================================

/**
 * `H("typedcode:typing-proof@2:final", {initialEventChainHash, finalEventChainHash, finalContentHash, fingerprintHash, nonce, metadata})`。
 * 入力は `@1` と同じ形 (`metadata` の 9 項目を含む)。
 */
export function computeFinalHashV2(input: FinalHashInputV1): string {
  return taggedHashV1(SPEC_V2_TAGS.final, validateFinalHashInputV1(input));
}
