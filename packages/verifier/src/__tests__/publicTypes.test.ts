/**
 * 公開型と shared の内部型の対応 (#811 段階 E)。公開型は verifier の中で名前を付けて定義する (shared の `Spec*` を公開しない)
 * が、欄の集合と union は shared と両方向で一致させる: shared に検査やコードが増えたのに公開型に無いと、その検査の `fail` を
 * `decision` が見落とすか、写しが値を落とす。
 *
 * ここは型の検査 (`expectTypeOf`) なので、ずれると `npm run typecheck` (tsc) が落ちる (vitest の実行では落ちない)。
 */

import { describe, expectTypeOf, it } from 'vitest';
import type {
  MonitoringViolationCode,
  ProofExtractionFailureReason,
  RegistryKeyTrustStatus,
  ScreenshotVerificationSummary,
  SpecAcceptancePolicy,
  SpecAcceptanceViolation,
  SpecAppliedAcceptancePolicy,
  SpecCheckCode,
  SpecCheckStatus,
  SpecChecks,
  SpecDeclaredIdentifier,
  SpecId as SharedSpecId,
  SpecIntegrity,
  SpecKeyRole,
  SpecLimitationCode,
  SpecNotEvaluated,
  SpecSupportCode,
  SpecSupportStatus,
  SpecTrustInput,
  SpecTrustedKey,
  SpecVerificationContext,
  SpecVerificationResult,
  SubmissionPairStatus,
  SubmissionSeverity,
  ZipLimits,
} from '@typedcode/shared';
import type {
  AcceptancePolicy,
  AcceptanceViolationCode,
  AppliedAcceptancePolicy,
  CheckCode,
  CheckName,
  CheckStatus,
  DeclaredIdentifier,
  IntegrityLevel,
  KeyRole,
  KeyTrustStatus,
  LimitationCode,
  NotEvaluated,
  ProofResult,
  ScreenshotSummary,
  SourceMatchSeverity,
  SourceMatchStatus,
  SpecId,
  SubmissionReadLimits,
  SupportCode,
  SupportStatus,
  TrustSnapshot,
  TrustedKey,
  UnreadableFileCode,
  VerifyOptions,
} from '../index.js';

describe('the public types match the shared result', () => {
  it('names the same checks', () => {
    expectTypeOf<CheckName>().toEqualTypeOf<keyof SpecChecks>();
  });

  it('uses the same check statuses and codes', () => {
    expectTypeOf<CheckStatus>().toEqualTypeOf<SpecCheckStatus>();
    expectTypeOf<CheckCode>().toEqualTypeOf<SpecCheckCode>();
  });

  it('uses the same support statuses, codes, spec ids and declared identifiers', () => {
    expectTypeOf<SupportStatus>().toEqualTypeOf<SpecSupportStatus>();
    expectTypeOf<SupportCode>().toEqualTypeOf<SpecSupportCode>();
    expectTypeOf<SpecId>().toEqualTypeOf<SharedSpecId>();
    expectTypeOf<DeclaredIdentifier>().toEqualTypeOf<SpecDeclaredIdentifier>();
  });

  it('uses the same integrity levels, limitations and not-evaluated codes', () => {
    expectTypeOf<IntegrityLevel>().toEqualTypeOf<SpecIntegrity>();
    expectTypeOf<LimitationCode>().toEqualTypeOf<SpecLimitationCode>();
    expectTypeOf<NotEvaluated['code']>().toEqualTypeOf<SpecNotEvaluated['code']>();
  });

  it('uses the same key roles, key statuses and key fields', () => {
    expectTypeOf<KeyRole>().toEqualTypeOf<SpecKeyRole>();
    expectTypeOf<KeyTrustStatus>().toEqualTypeOf<RegistryKeyTrustStatus>();
    expectTypeOf<keyof TrustedKey>().toEqualTypeOf<keyof SpecTrustedKey>();
  });

  it('uses the acceptance violations the shared entry can return (monitoring is evaluated outside a proof)', () => {
    expectTypeOf<AcceptanceViolationCode>().toEqualTypeOf<
      Exclude<SpecAcceptanceViolation['code'], MonitoringViolationCode>
    >();
    expectTypeOf<keyof AppliedAcceptancePolicy>().toEqualTypeOf<keyof SpecAppliedAcceptancePolicy>();
  });

  it('carries every axis of the shared result except the per-spec detail, plus the decision and its reasons', () => {
    expectTypeOf<keyof ProofResult>().toEqualTypeOf<
      Exclude<keyof SpecVerificationResult, 'detail'> | 'decision' | 'reasons'
    >();
  });
});

describe('the public types of a submission match the shared result', () => {
  it('uses the same source match statuses and severities', () => {
    expectTypeOf<SourceMatchStatus>().toEqualTypeOf<SubmissionPairStatus>();
    expectTypeOf<SourceMatchSeverity>().toEqualTypeOf<SubmissionSeverity>();
  });

  it('uses the same codes for a proof file that cannot be read', () => {
    expectTypeOf<UnreadableFileCode>().toEqualTypeOf<ProofExtractionFailureReason>();
  });

  it('carries every count of the shared screenshot summary', () => {
    type Checked = Extract<ScreenshotSummary, { status: 'checked' }>;
    expectTypeOf<Omit<Checked, 'status'>>().toEqualTypeOf<ScreenshotVerificationSummary>();
  });

  it('takes the same read limits', () => {
    expectTypeOf<SubmissionReadLimits>().toEqualTypeOf<ZipLimits>();
  });
});

describe('the public options match the shared context', () => {
  it('takes the same options, trust lists and policy requirements', () => {
    expectTypeOf<keyof VerifyOptions>().toEqualTypeOf<keyof SpecVerificationContext>();
    expectTypeOf<keyof TrustSnapshot>().toEqualTypeOf<keyof SpecTrustInput>();
    expectTypeOf<keyof AcceptancePolicy>().toEqualTypeOf<keyof SpecAcceptancePolicy>();
  });
});
