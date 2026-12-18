/**
 * `@typedcode/verifier` の公開入口 (#811 段階 E / ADR-0054)。
 *
 * proof 1 件の検証 (`verifyProof`) と公式の信頼の入力 (`officialTrustSnapshot`) と公開型だけを出す。shared の記録側・UI・分析
 * (`TypingProof`・`Fingerprint`・`runAnalysis` など) は出さない。export の一覧は `__tests__/publicSurface.test.ts` が固定する。
 * 公式アプリの表示用の内訳は `@typedcode/verifier/legacy-view` (公開の契約ではない)。
 */

export { verifyProof } from './verify.js';
export { officialTrustSnapshot } from './trust.js';
export { VERIFIER_RESULT_SCHEMA, REGISTERED_SPECS } from './types.js';
export type {
  VerifyOptions,
  TrustSnapshot,
  OfficialTrustOptions,
  VerificationLimits,
  AcceptancePolicy,
  ProofResult,
  ProofDecision,
  ProofReason,
  SpecId,
  ProofSupport,
  SupportStatus,
  SupportCode,
  DeclaredIdentifier,
  NotEvaluated,
  IntegrityLevel,
  CheckName,
  CheckStatus,
  CheckCode,
  Check,
  Checks,
  LimitationCode,
  KeyRole,
  KeyTrustStatus,
  TrustedKey,
  TrustResult,
  AppliedAcceptancePolicy,
  AcceptanceViolationCode,
  AcceptanceViolation,
  AcceptanceResult,
  Evaluation,
  CheckpointPublicKey,
  CheckpointKeyEnvironment,
  ExamAuthorityKey,
} from './types.js';
