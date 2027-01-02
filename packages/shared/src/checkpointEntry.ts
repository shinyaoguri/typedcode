/**
 * Workers / Node tooling 向け checkpoint 専用エントリ。
 *
 * shared の index.ts は browser-only な依存 (Worker, document など) を含むので、
 * Cloudflare Workers / Node スクリプトから import すると tsc が DOM 型の不在で
 * エラーになる。このエントリは checkpoint 関連の DOM-non-dependent な部分だけを
 * 再エクスポートする。
 */

export {
  hashSignedCheckpointPayload,
  resolveCheckpointPublicKey,
  verifyCheckpointSignature,
  verifySignedCheckpoints,
  verifyProofSignedCheckpoints,
  createSignedCheckpointEnvelope,
  validateSignedCheckpointInput,
  isIdempotentSigningRetry,
} from './signedCheckpoints.js';

export type {
  SignedCheckpointInput,
  SignedCheckpointServerContext,
  SignedCheckpointSigner,
} from './signedCheckpoints.js';

export {
  SESSION_TOKEN_MAX_AGE_MS,
  createSessionStartToken,
  validateSessionStartInput,
  verifySessionStartToken,
  computeAnchoredChainRoot,
} from './sessionStartToken.js';

export type {
  SessionStartInput,
  SessionStartServerContext,
  SessionStartSigner,
} from './sessionStartToken.js';

export type {
  SessionStartToken,
  SessionStartTokenPayload,
  SessionStartTokenVerificationResult,
  SessionStartTokenAlgorithm,
} from './types/sessionStartToken.js';

// 新仕様 typing-proof@2 の token と署名 cp (#915 / #1142)。workers が発行するのはこの仕様だけ (#938)。typingProofV2/index.js (式やイベントの
// 検査まで引く) は通さず、使うファイルだけを直接引く。検証の関数 (verify* / computeCheckpointLinkHashV2 / importVerifyKeyV1) は
// workers のテストが発行物を確かめるのに使う
export {
  ISSUABLE_SPEC_IDS,
  LEGACY_TYPING_PROOF_SPEC_ID,
  isIssuableSpecId,
  sessionTokenSpecOf,
} from './specs/typingProofV1/issuance.js';
export { importVerifyKeyV1 } from './specs/typingProofV1/signatures.js';
export type { IssuableSpecId } from './specs/typingProofV1/issuance.js';
export type { SignedEnvelopeV1 } from './specs/typingProofV1/payloads.js';
export { TYPING_PROOF_SPEC_V2 } from './specs/typingProofV2/constants.js';
export {
  issueSebAttestationV1,
  issueSessionTokenV2,
  signCheckpointV2,
  validateSebReading,
  verifySessionTokenV2WithRegistry,
} from './specs/typingProofV2/issuance.js';
// SEB の記録を求めるときの nonce (#1052)
export {
  SEB_NONCE_QUERY,
  SEB_NONCE_TTL_MS,
  issueSebNonce,
  verifySebNonce,
} from './specs/typingProofV2/sebNonce.js';
export {
  computeCheckpointLinkHashV2,
  verifySebAttestationV1,
  verifySessionTokenV2,
  verifySignedCheckpointV2,
} from './specs/typingProofV2/payloads.js';
export type { SessionTokenPayloadV2, SignedCheckpointPayloadV2 } from './specs/typingProofV2/payloads.js';

export type { SpecId } from './specs/types.js';

export {
  CHECKPOINT_PUBLIC_KEYS,
  findCheckpointPublicKey,
  checkRegistryKeyValidityAt,
} from './checkpointKeys/index.js';

export type {
  CheckpointPublicKey,
  CheckpointPublicKeyStatus,
  CheckpointKeyEnvironment,
  RegistryKeyVerdict,
} from './checkpointKeys/index.js';

export {
  POSW_ITERATIONS,
  SIGNED_CHECKPOINT_FORMAT_VERSION,
  SESSION_TOKEN_FORMAT_VERSION,
} from './version.js';

export {
  deterministicStringify,
  computeHash,
  arrayBufferToHex,
} from './utils/hashUtils.js';

export type {
  SignedCheckpointPayload,
  SignedCheckpointEnvelope,
  SignedCheckpointVerificationDetail,
  SignedCheckpointsVerificationResult,
  SignedCheckpointAlgorithm,
} from './types/signedCheckpoint.js';
