// 仕様別の検証 (#809 / ADR-0053)。型名は内部用で、公開する名前は #811 で確定する
export { verifyProofBySpec, SPEC_NOT_ACCEPTED_MESSAGE } from './verifyProofBySpec.js';
export { identifyProofSpec, isLegacyTypingProofStructure, isTypingProofV1Structure } from './identify.js';
export { REGISTERED_SPEC_IDS, SPEC_RESULT_SCHEMA } from './types.js';
export type {
  SpecId,
  SpecTrustInput,
  SpecVerificationContext,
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
  SpecVerificationDetail,
  SpecAcceptancePolicy,
  SpecAppliedAcceptancePolicy,
  SpecNotAcceptedViolation,
  SpecAcceptanceViolation,
  SpecAcceptanceResult,
  SpecVerificationResult,
} from './types.js';
