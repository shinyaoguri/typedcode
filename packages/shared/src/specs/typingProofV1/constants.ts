/**
 * 新仕様 `typing-proof@1` の識別子・ドメイン分離タグ・固定値 (#810 段階 A / #913、ADR-0053 §3)。
 *
 * 式の正本は docs/system-spec.md §4.11。ここの値は**仕様の一部**で、変えると固定ベクタ
 * (`__tests__/fixtures/spec-vectors/typing-proof-1/`) が一致しなくなる。変えるなら新しい specVersion を割り当てる。
 *
 * 使う側: 検証器は `KIND_SPECS` に登録済み (`specs/identify.ts`、#914)。生成側は workers の発行
 * (`packages/workers/src/proofSpec.ts`、#915) と、新しいタブの既定をこの仕様にした editor
 * (`packages/editor/src/config/proofSpec.ts`、#916)。
 * legacy の発行の撤去は #938、公開 SDK の切り出しは #811。
 */

/** proof の仕様識別子 */
export const TYPING_PROOF_SPEC_V1 = 'typing-proof@1';
/** 問題パッケージ (`.tcexam` の後継) の仕様識別子 */
export const EXAM_PACKAGE_SPEC_V1 = 'exam-package@1';
/** セッション開始トークンの仕様識別子 */
export const SESSION_TOKEN_SPEC_V1 = 'session-token@1';
/** 署名チェックポイントの仕様識別子 */
export const SIGNED_CHECKPOINT_SPEC_V1 = 'signed-checkpoint@1';

/** 各仕様の `kind` (ファイル・payload の `kind` に書く値) と `specVersion` */
export const TYPING_PROOF_KIND = 'typing-proof';
export const EXAM_PACKAGE_KIND = 'exam-package';
export const SESSION_TOKEN_KIND = 'session-token';
export const SIGNED_CHECKPOINT_KIND = 'signed-checkpoint';
export const SPEC_VERSION_V1 = 1;

/**
 * `typing-proof@1` と組める仕様 (§4.11「組み合わせ」)。この 3 つ以外 (legacy の `.tcexam` formatVersion 1・
 * `version: 1` の token / 署名 cp を含む) とは組めない。
 */
export const TYPING_PROOF_V1_COMPANION_SPECS = [
  EXAM_PACKAGE_SPEC_V1,
  SESSION_TOKEN_SPEC_V1,
  SIGNED_CHECKPOINT_SPEC_V1,
] as const;

/**
 * ドメイン分離タグ。`H(tag, body) = SHA-256(UTF-8(C([tag, body])))` の `tag`。
 * タグが kind と版を運ぶので、別の用途・別の版の body を同じ hash に読み替えられない。
 */
export const SPEC_V1_TAGS = {
  root: 'typedcode:typing-proof@1:root',
  poswSeed: 'typedcode:typing-proof@1:posw-seed',
  event: 'typedcode:typing-proof@1:event',
  final: 'typedcode:typing-proof@1:final',
  checkpointLink: 'typedcode:signed-checkpoint@1:link',
  examPackageCore: 'typedcode:exam-package@1:core',
} as const;

export type SpecV1Tag = (typeof SPEC_V1_TAGS)[keyof typeof SPEC_V1_TAGS];

/**
 * `typing-proof@1` の PoSW 反復数 (seed の SHA-256 を 1 回目に数え、計 1,000 回)。ADR-0045 / #611。
 * 仕様の定数で、ファイル (`posw.iterations`・token / cp の `poswIterations`) からは読まない。
 * legacy 1.2.0 の `POSW_ITERATIONS` (10,000。`version.ts`) とは別の値。
 */
export const POSW_ITERATIONS_V1 = 1000;

/** proof の記録モード。`mode === 'exam'` ⇔ anchor が exam */
export const PROOF_MODES_V1 = ['casual', 'class', 'assignment', 'exam'] as const;
export type ProofModeV1 = (typeof PROOF_MODES_V1)[number];

/** SHA-256 の小文字 hex (fingerprintHash・各 hash・serverNonce・root の nonce) */
export const SHA256_HEX_V1 = /^[0-9a-f]{64}$/;
/** PoSW の nonce (16 byte の小文字 hex。legacy の PoswManager と同じ長さ) */
export const POSW_NONCE_HEX_V1 = /^[0-9a-f]{32}$/;
/** ECDSA-P256 の署名 (IEEE P1363 の r‖s = 64 byte の小文字 hex) */
export const ECDSA_P256_SIGNATURE_HEX_V1 = /^[0-9a-f]{128}$/;
/**
 * 監督コード (`startToken`) の正準形 (`canonicalizeStartToken` の出力 = Crockford Base32 の大文字)。
 * 既定の長さは 8 文字 (`DEFAULT_PROCTOR_TOKEN_LENGTH`) だが、出題者が長さを選べるので 1〜64 文字を許す。
 */
export const START_TOKEN_V1 = /^[0-9A-HJKMNP-TV-Z]{1,64}$/;
/** sessionId / tabId (legacy の token・署名 cp の入力検査と同じ文字種と長さ。#297) */
export const ID_PATTERN_V1 = /^[A-Za-z0-9._-]{1,200}$/;
/** ISO 時刻の文字列の長さの上限 (legacy の `MAX_TIMESTAMP_LENGTH` と同じ) */
export const MAX_TIMESTAMP_LENGTH_V1 = 40;
/** 識別子 (examId・problemId・keyId など) の長さの上限 */
export const MAX_IDENTIFIER_LENGTH_V1 = 200;

/** 言語の記録 (`languageSet`。#731) */
export const LANGUAGE_SET_EVENT_TYPE_V1 = 'languageSet';
export const LANGUAGE_PATTERN_V1 = /^[a-z][a-z0-9+#-]{0,31}$/;

/**
 * 「内容を持つ」イベント型 (言語の履歴の規則。§4.11)。この型のイベントより前に `languageSet` が 1 件以上
 * 要る。エディタの内容を変える (`contentChange`・`contentSnapshot`・`externalInput`・`templateInjection`) か、
 * 言語を前提に内容を使う (`codeExecution`・`terminalInput`) もの。
 */
export const CONTENT_EVENT_TYPES_V1 = [
  'contentChange',
  'contentSnapshot',
  'externalInput',
  'templateInjection',
  'codeExecution',
  'terminalInput',
] as const;

/** 最終 hash の `metadata` のキー (legacy の `typingProofData.metadata` と同じ項目。全て必須) */
export const PROOF_METADATA_KEYS_V1 = [
  'totalEvents',
  'pasteEvents',
  'internalPasteEvents',
  'dropEvents',
  'insertEvents',
  'deleteEvents',
  'bulkInsertEvents',
  'totalTypingTime',
  'averageTypingSpeed',
] as const;

/** session-token@1 の payload のキー (完全一致を要求する) */
export const SESSION_TOKEN_PAYLOAD_KEYS_V1 = [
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
  'poswIterations',
] as const;

/** signed-checkpoint@1 の payload のキー (完全一致を要求する) */
export const SIGNED_CHECKPOINT_PAYLOAD_KEYS_V1 = [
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
  'poswIterations',
  'clientTimestamp',
  'serverTimestamp',
  'firstSeenAt',
] as const;

/** exam-package@1 の署名 core のキー (完全一致を要求する。legacy の core から formatVersion を除き kind / specVersion を足した) */
export const EXAM_PACKAGE_CORE_KEYS_V1 = [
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
  'keyId',
  'algorithm',
] as const;

/** 署名方式 (token・署名 cp・問題パッケージで共通。ファイルが方式を選ぶことはない) */
export const SIGNATURE_ALGORITHM_V1 = 'ECDSA-P256';
/** 問題パッケージの KDF と暗号 (固定) */
export const EXAM_KDF_ALGORITHM_V1 = 'argon2id';
export const EXAM_CIPHER_ALGORITHM_V1 = 'AES-256-GCM';

/**
 * Argon2id の params の値域 (両端を含む整数)。既定 (65536 KiB / 3 / 1。`DEFAULT_EXAM_KDF_PARAMS`) と
 * テスト用の極小値 (256 KiB / 1 / 1。凍結 fixture) の両方が入る。上限は受験者の端末で復号できる範囲に抑える。
 */
export const EXAM_KDF_PARAM_RANGES_V1 = {
  memKiB: { min: 256, max: 1_048_576 },
  iterations: { min: 1, max: 16 },
  parallelism: { min: 1, max: 4 },
} as const;
/** Argon2id の salt (16 byte の小文字 hex) */
export const EXAM_KDF_SALT_HEX_V1 = /^[0-9a-f]{32}$/;
/** AES-256-GCM の IV (12 byte の小文字 hex) */
export const EXAM_CIPHER_IV_HEX_V1 = /^[0-9a-f]{24}$/;
