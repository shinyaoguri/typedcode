// 新仕様 typing-proof@1 の式・正準化・固定値 (#810 段階 A / #913、ADR-0053 §3)。式の正本は system-spec §4.11。
// 検証器 (KIND_SPECS への登録、#914) と生成側 (editor・workers、#916) が使う。名前は内部用 (公開する名前は #811 で確定)
// workers の発行と照合は `issuance.ts` (#915)。workers からは `@typedcode/shared/checkpoint` 経由で使う
export * from './constants.js';
export { canonicalizeV1, isPlainObjectV1, isWellFormedStringV1 } from './canonical.js';
export { SpecV1Error } from './errors.js';
export type { CanonicalizationErrorCode, SpecV1ErrorCode, SpecV1InputErrorCode } from './errors.js';
export {
  computeContentHashV1,
  computeEventHashV1,
  computeFinalHashV1,
  computeFingerprintHashV1,
  computePoswIntermediateHashV1,
  computePoswSeedInputV1,
  computePoswSeedV1,
  computeRootV1,
  pickHashedEventFieldsV1,
  taggedHashV1,
  validateFinalHashInputV1,
  validatePoswV1,
  validateRootInputV1,
  verifyPoswV1,
} from './formulas.js';
export type {
  EventLikeV1,
  FinalHashInputV1,
  HashedEventFieldsV1,
  PoswV1,
  ProofMetadataV1,
  RootAnchorV1,
  RootInputV1,
} from './formulas.js';
export { deriveLanguageHistoryV1 } from './languageHistory.js';
export type {
  LanguageHistoryEntryV1,
  LanguageHistoryEventV1,
  LanguageHistoryResultV1,
  LanguageHistoryViolationCodeV1,
} from './languageHistory.js';
export {
  computeCheckpointLinkHashV1,
  createSessionTokenV1,
  createSignedCheckpointV1,
  validateSessionTokenPayloadV1,
  validateSignedCheckpointPayloadV1,
  verifySessionTokenV1,
  verifySignedCheckpointV1,
} from './payloads.js';
export type {
  EnvelopeSignerV1,
  EnvelopeVerificationCodeV1,
  EnvelopeVerificationV1,
  SessionTokenPayloadV1,
  SignedCheckpointPayloadV1,
  SignedEnvelopeV1,
} from './payloads.js';
export {
  computeExamPackageHashV1,
  signExamPackageCoreV1,
  validateExamKdfParamsV1,
  validateExamPackageCoreV1,
  verifyExamPackageCoreSignatureV1,
} from './examPackage.js';
export type { ExamKdfParamsV1, ExamPackageCoreV1 } from './examPackage.js';
export { importVerifyKeyV1, signCanonicalV1, signingInputV1, verifyCanonicalSignatureV1 } from './signatures.js';
export {
  ISSUABLE_SPEC_IDS,
  LEGACY_TYPING_PROOF_SPEC_ID,
  isIssuableSpecId,
  issueSessionTokenV1,
  sessionTokenSpecOf,
  signCheckpointV1,
  verifySessionTokenV1WithRegistry,
} from './issuance.js';
export type { IssuableSpecId } from './issuance.js';
