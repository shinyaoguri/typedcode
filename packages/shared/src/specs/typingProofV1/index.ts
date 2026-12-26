// 新仕様の式と検査の部品 (#913)。名前の `V1` は、最初に `typing-proof@1` のために書いたときのもの。その仕様は #1403 で外したが、
// 正準化・タグ付きの hash・fingerprint と内容の hash・envelope の署名などは `typing-proof@2` (`../typingProofV2/`) が今も使うので、
// 名前を変えずに残している。式の正本は system-spec §4.12。名前は内部用で、公開 API ではない (#811)
export * from './constants.js';
export { canonicalizeV1, isPlainObjectV1, isWellFormedStringV1 } from './canonical.js';
export { SpecV1Error } from './errors.js';
export type { CanonicalizationErrorCode, SpecV1ErrorCode, SpecV1InputErrorCode } from './errors.js';
export {
  computeContentHashV1,
  computeFingerprintHashV1,
  pickHashedEventFieldsV1,
  taggedHashV1,
  validateFinalHashInputV1,
} from './formulas.js';
export type { EventLikeV1, FinalHashInputV1, HashedEventFieldsV1, ProofMetadataV1 } from './formulas.js';
export { deriveLanguageHistoryV1 } from './languageHistory.js';
export type {
  LanguageHistoryEntryV1,
  LanguageHistoryEventV1,
  LanguageHistoryResultV1,
  LanguageHistoryViolationCodeV1,
} from './languageHistory.js';
export type {
  EnvelopeSignerV1,
  EnvelopeVerificationCodeV1,
  EnvelopeVerificationV1,
  SignedEnvelopeV1,
} from './payloads.js';
export { validateExamKdfParamsV1 } from './examPackage.js';
export type { ExamKdfParamsV1 } from './examPackage.js';
export { importVerifyKeyV1, signCanonicalV1, signingInputV1, verifyCanonicalSignatureV1 } from './signatures.js';
export { ISSUABLE_SPEC_IDS, LEGACY_TYPING_PROOF_SPEC_ID, isIssuableSpecId, sessionTokenSpecOf } from './issuance.js';
export type { IssuableSpecId } from './issuance.js';
