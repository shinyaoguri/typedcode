// 仕様別の検証 (#809 / ADR-0053)。型名は内部用で、公開する名前は #811 で確定する
export { verifyProofBySpec, SPEC_NOT_ACCEPTED_MESSAGE } from './verifyProofBySpec.js';
export {
  identifyProofSpec,
  isLegacyTypingProofStructure,
  isTypingProofV1Structure,
  isTypingProofV2Structure,
  verifyDeclaredEventArrayStructure,
} from './identify.js';
export { REGISTERED_SPEC_IDS, SPEC_RESULT_SCHEMA } from './types.js';
// 署名 cp の受領の記録から、イベントの区間を発行の前後に分ける (#1147。画面と CLI は `checkpointReceiptSummary.ts` の要約を通して使う)
export { checkpointIssueIntervals } from './checkpointIntervals.js';
export type {
  CheckpointIssue,
  CheckpointIssueInterval,
  CheckpointIssueIntervalsInput,
} from './checkpointIntervals.js';
// 仕様別の結果を legacy の `FullVerificationResult` の形へ写す (#942 / #995。verify-cli と verify が同じ関数を呼ぶ)
export { projectSpecResult, projectExamBinding, unsupportedLayer, describeCheckCode } from './projectSpecResult.js';
export type {
  SpecResultProjection,
  SpecResultProjectionInput,
  SpecResultProjectionOptions,
  ExamBindingProjection,
  ExamBindingProjectionInput,
} from './projectSpecResult.js';
export type {
  SpecId,
  SpecTrustInput,
  SpecVerificationContext,
  SpecVerificationLimits,
  SpecNotEvaluated,
  SpecSupportStatus,
  SpecSupportCode,
  SpecDeclaredIdentifier,
  SpecSupport,
  SpecCheckStatus,
  SpecCheckCode,
  SpecCheck,
  SpecChecks,
  SpecLimitationCode,
  SpecKeyRole,
  SpecTrustedKey,
  SpecTrustResult,
  SpecIntegrity,
  LegacyTypingProofDetail,
  TypingProofV1Detail,
  TypingProofV1ExamBindingDetail,
  TypingProofV2Detail,
  TypingProofV2ExamBindingDetail,
  ReplacementRecordsDetail,
  CheckpointReceiptsDetail,
  SebAttestationsDetail,
  SpecVerificationDetail,
  SpecAcceptancePolicy,
  SpecAppliedAcceptancePolicy,
  SpecNotAcceptedViolation,
  SpecAcceptanceViolation,
  SpecAcceptanceResult,
  SpecVerificationResult,
} from './types.js';
