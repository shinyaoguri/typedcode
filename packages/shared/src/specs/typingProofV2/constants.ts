/**
 * 新仕様 `typing-proof@2` の識別子・ドメイン分離タグ・キー集合・値の一覧 (#1140、ADR-0068 決定 4 / ADR-0069)。
 *
 * 式の正本は docs/system-spec.md §4.12。`@1` との違いは、PoSW を持たないこと、`contentChange` に編集の原因 `edit` が
 * 付くこと、新しいイベントがあること、root が `exam-package@2` だけを受けること。ここに無い値 (hash・時刻・識別子の
 * 文字種、`mode` の値、`metadata` の 9 項目、言語の記録など) は `@1` と同じで、`typingProofV1/constants.ts` のものをそのまま使う。
 *
 * **固定ベクタ (`__tests__/fixtures/spec-vectors/typing-proof-2/`) で凍結した値なので変えない。** 変えるなら、新しい
 * specVersion を割り当てる (`edit.kind` などの一覧に値を足すのも同じ。受け入れる範囲が変わる)。
 * 使う所: 検証器 (`KIND_SPECS` に登録済み。#1141) と workers の発行 (`issuance.ts`。#1142)、記録 (書き手は #1175、編集の原因の見分けと新しいイベントは #1143)。
 */

/** proof の仕様識別子 */
export const TYPING_PROOF_SPEC_V2 = 'typing-proof@2';
/** 問題パッケージの仕様識別子 (署名の対象と検査は examPackage.ts)。root の exam の anchor もこの値を名乗る */
export const EXAM_PACKAGE_SPEC_V2 = 'exam-package@2';
/** セッション開始トークンの仕様識別子 */
export const SESSION_TOKEN_SPEC_V2 = 'session-token@2';
/** 署名チェックポイントの仕様識別子 */
export const SIGNED_CHECKPOINT_SPEC_V2 = 'signed-checkpoint@2';
/** SEB の中で受験したことの署名付きの記録の仕様識別子 (ADR-0069 決定 5。最初の版) */
export const SEB_ATTESTATION_SPEC_V1 = 'seb-attestation@1';

/** `specVersion`。`kind` は `@1` と同じ値 (`typingProofV1/constants.ts` の `*_KIND`) を使う */
export const SPEC_VERSION_V2 = 2;
export const SEB_ATTESTATION_KIND = 'seb-attestation';
export const SEB_ATTESTATION_SPEC_VERSION_V1 = 1;

/**
 * `typing-proof@2` と組める仕様 (§4.12「識別子と組み合わせ」)。この 4 つ以外 (`@1` の token・署名 cp・問題パッケージ、
 * legacy のもの) とは組めない。
 */
export const TYPING_PROOF_V2_COMPANION_SPECS = [
  EXAM_PACKAGE_SPEC_V2,
  SESSION_TOKEN_SPEC_V2,
  SIGNED_CHECKPOINT_SPEC_V2,
  SEB_ATTESTATION_SPEC_V1,
] as const;

/** ドメイン分離タグ (`H(tag, body)` は `taggedHashV1`)。PoSW が無いので、種のタグも無い */
export const SPEC_V2_TAGS = {
  root: 'typedcode:typing-proof@2:root',
  event: 'typedcode:typing-proof@2:event',
  final: 'typedcode:typing-proof@2:final',
  checkpointLink: 'typedcode:signed-checkpoint@2:link',
  checkpointEnvelope: 'typedcode:signed-checkpoint@2:envelope',
  examPackageCore: 'typedcode:exam-package@2:core',
} as const;

// ============================================================================
// 編集の原因 `edit`
// ============================================================================

/** `edit` が付くイベント型。ほかの型では null */
export const EDIT_EVENT_TYPE_V2 = 'contentChange';

/** `edit` のキー (完全一致を要求する) */
export const EDIT_KEYS_V2 = ['kind', 'group', 'replacementSource'] as const;

/**
 * `edit.kind` の値。**型 (`EditKindV2`) と検査はこの一覧だけから導く**ので、値の増減はここの 1 行で済む
 * (仕様書の表とテストの一覧は、独立した写しとして別に直す)。
 *
 * `codeAction` (クイックフィックス) は、今の Monaco では名前の変更などと見分けられないので editor は記録しない
 * (`unknown` になる)。見分けられるようになったとき、版を上げずに使えるように残す (ADR-0069 決定 2)。
 */
export const EDIT_KINDS_V2 = [
  'type',
  'composition',
  'paste',
  'cut',
  'delete',
  'drag',
  'drop',
  'replace',
  'replaceAll',
  'suggest',
  'snippet',
  'inlineCompletion',
  'codeAction',
  'command',
  'undo',
  'redo',
  'program',
  'unknown',
] as const;
export type EditKindV2 = (typeof EDIT_KINDS_V2)[number];

/** 検索・置換の窓からの編集。`edit.replacementSource` が値を持つのは、この 2 つだけ */
export const REPLACE_EDIT_KINDS_V2 = ['replace', 'replaceAll'] as const satisfies readonly EditKindV2[];

/** 検索語と置換の文字列の出どころ。決められないときは `unknown` */
export const TEXT_SOURCES_V2 = ['typed', 'pasted', 'internal', 'mixed', 'unknown'] as const;
export type TextSourceV2 = (typeof TEXT_SOURCES_V2)[number];

// ============================================================================
// 新しいイベント
// ============================================================================

/**
 * `typing-proof@2` で足すイベント型。仕様が許す型の全体は `specs/eventTypes.ts` の `TYPING_PROOF_V2_EVENT_TYPES`。
 * `@1` と legacy の書き手は、仕様ごとの一覧に無いので受け付けない (`typingProof/writerSpecs.ts`)。
 */
export const ADDED_EVENT_TYPES_V2 = [
  'searchPerformed',
  'replacePerformed',
  'sebAttestation',
  'sebAbsent',
  'screenshotFailed',
  'checkpointReceived',
] as const;
export type AddedEventTypeV2 = (typeof ADDED_EVENT_TYPES_V2)[number];

/** 検索語・置換の文字列として残す長さの上限 (UTF-16 のコード単位)。超えた分は切り詰め、元の長さを添える */
export const MAX_RECORDED_TEXT_LENGTH_V2 = 1000;
/** 残す文字列 1 つのキー */
export const RECORDED_TEXT_KEYS_V2 = ['text', 'length'] as const;

/** `searchPerformed` の `data` のキー */
export const SEARCH_PERFORMED_DATA_KEYS_V2 = ['query', 'querySource', 'regex', 'matchCase', 'wholeWord'] as const;
/** `replacePerformed` の `data` のキー (検索の項目 + 置換の項目) */
export const REPLACE_PERFORMED_DATA_KEYS_V2 = [
  ...SEARCH_PERFORMED_DATA_KEYS_V2,
  'replacement',
  'replacementSource',
  'preserveCase',
  'group',
  'matchCount',
] as const;

/** `screenshotFailed` の `data` のキー */
export const SCREENSHOT_FAILED_DATA_KEYS_V2 = ['captureType', 'reason'] as const;
/** 撮影できなかった理由 (閉じた一覧。例外の文面は入れない) */
export const SCREENSHOT_FAILURE_REASONS_V2 = ['frame-unavailable', 'encode-failed', 'share-ended', 'other'] as const;
export type ScreenshotFailureReasonV2 = (typeof SCREENSHOT_FAILURE_REASONS_V2)[number];

/** `checkpointReceived` の `data` のキー */
export const CHECKPOINT_RECEIVED_DATA_KEYS_V2 = ['checkpointIndex', 'envelopeHash'] as const;

/** `environmentProbe` の `data` のキー (`@1` までの 3 項目 + `trigger`・`status`) */
export const ENVIRONMENT_PROBE_DATA_KEYS_V2 = [
  'webdriver',
  'automationGlobals',
  'editorAssist',
  'trigger',
  'status',
] as const;
/** 環境を確かめたきっかけ */
export const PROBE_TRIGGERS_V2 = ['start', 'resume', 'visible', 'periodic'] as const;
export type ProbeTriggerV2 = (typeof PROBE_TRIGGERS_V2)[number];
/** 環境を確かめられたか */
export const PROBE_STATUSES_V2 = ['ok', 'failed'] as const;
export type ProbeStatusV2 = (typeof PROBE_STATUSES_V2)[number];

// ============================================================================
// 署名付きの payload と envelope
// ============================================================================

/** session-token@2 の payload のキー (`@1` から `poswIterations` を除いた。完全一致を要求する) */
export const SESSION_TOKEN_PAYLOAD_KEYS_V2 = [
  'kind',
  'specVersion',
  'proofSpec',
  'sessionId',
  'serverNonce',
  'fingerprintHash',
  'issuedAt',
  'turnstileVerified',
  'hostname',
  'action',
] as const;

/** signed-checkpoint@2 の payload のキー (`@1` から `poswIterations` を除いた。完全一致を要求する) */
export const SIGNED_CHECKPOINT_PAYLOAD_KEYS_V2 = [
  'kind',
  'specVersion',
  'proofSpec',
  'sessionId',
  'tabId',
  'checkpointIndex',
  'eventIndex',
  'initialEventChainHash',
  'chainHash',
  'contentHash',
  'previousSignedCheckpointHash',
  'totalEventsSincePrevious',
  'clientTimestamp',
  'serverTimestamp',
  'firstSeenAt',
] as const;

/** seb-attestation@1 の payload のキー (完全一致を要求する) */
export const SEB_ATTESTATION_PAYLOAD_KEYS_V1 = [
  'kind',
  'specVersion',
  'proofSpec',
  'sessionId',
  'chainHash',
  'url',
  'nonce',
  'configKeyHash',
  'browserExamKeyHash',
  'serverTimestamp',
  'environment',
] as const;
/** seb-attestation@1 の `url` と `nonce` の長さの上限 (`nonce` は `url` のクエリに入る値。中身の形は発行側の #1052 が決める) */
export const MAX_SEB_TEXT_LENGTH_V1 = 2048;
/**
 * seb-attestation@1 の `environment` の文字種。**値の一覧では見ない**: 鍵の環境 (`CheckpointKeyEnvironment`) は後から
 * 増えるので、一覧に縛ると凍結した仕様の受け入れ範囲が変わる。署名した鍵の環境と一致することは検証器が見る (#1141)
 */
export const SEB_ENVIRONMENT_PATTERN_V1 = /^[a-z][a-z0-9-]{0,63}$/;

/** チェーンに入れる envelope (`sebAttestation` の `data`・`envelopeHash` の入力) のキー (完全一致を要求する) */
export const SIGNED_ENVELOPE_KEYS_V2 = ['payload', 'signature', 'keyId', 'algorithm'] as const;

// ============================================================================
// 問題パッケージ exam-package@2 (検査と packageHash は examPackage.ts。#1172)
// ============================================================================
//
// ここ (タグ `examPackageCore` も) は、別の固定ベクタ `spec-vectors/exam-package-2/` で凍結した (#1402)

/** exam-package@2 の署名 core のキー (`@1` に `seb` と `input` を足した。完全一致を要求する) */
export const EXAM_PACKAGE_CORE_KEYS_V2 = [
  'kind',
  'specVersion',
  'examId',
  'problemId',
  'variant',
  'kdf',
  'cipher',
  'releaseTime',
  'deadline',
  'allowed',
  'seb',
  'input',
  'keyId',
  'algorithm',
] as const;

/** 署名 core の `seb` が null でないときのキー (完全一致を要求する) */
export const EXAM_PACKAGE_SEB_KEYS_V2 = ['configKeys'] as const;
/** `seb.configKeys` の件数の上限 (下限は 1。SEB を求めないことは null で表す) */
export const MAX_SEB_CONFIG_KEYS_V2 = 8;

/** 署名 core の `input` が null でないときのキー (完全一致を要求する。ADR-1017) */
export const EXAM_PACKAGE_INPUT_KEYS_V2 = ['externalText', 'assist'] as const;
/** `input.externalText` が null でないときの値 */
export const EXAM_PACKAGE_EXTERNAL_TEXT_V2 = ['allow', 'deny'] as const;
/** `input.assist` が null でないときのキー (完全一致を要求する。値は boolean) */
export const EXAM_PACKAGE_ASSIST_KEYS_V2 = ['completion', 'brackets', 'indent'] as const;
