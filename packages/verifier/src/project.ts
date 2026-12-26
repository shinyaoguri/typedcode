/**
 * shared の仕様別の入口の結果 (`SpecVerificationResult`) を、公開の結果 (`ProofResult`) の軸へ欄ごとに写す (#811 段階 E)。
 *
 * - 仕様ごとの内訳 (`detail`) は持ち込まない (公開の契約にしない。公式アプリの表示は `legacy-view` が別に受け取る)
 * - 配列と object はコピーする (呼び出し側が結果を書き換えても shared の値に戻らない)
 * - 写すときに shared の型を公開型へ代入するので、欄やコードがずれたら typecheck が落ちる。欄の集合と union の両方向の一致は
 *   `__tests__/publicTypes.test.ts` が固定する
 */

import type {
  MonitoringViolationCode,
  SpecAcceptanceResult,
  SpecAcceptanceViolation,
  SpecCheck,
  SpecChecks,
  SpecSupport,
  SpecTrustedKey,
  SpecVerificationResult,
} from '@typedcode/shared';
import type {
  AcceptanceResult,
  AcceptanceViolation,
  AcceptanceViolationCode,
  Check,
  Checks,
  Evaluation,
  ProofResult,
  ProofSupport,
  TrustedKey,
  TrustResult,
} from './types.js';

/** 公開の結果のうち、shared の結果から写す欄 (`decision` と `reasons` は `decision.ts` が足す) */
export type ProjectedResult = Omit<ProofResult, 'resultSchema' | 'decision' | 'reasons'>;

function copyCheck(check: SpecCheck): Check {
  return check.code === undefined ? { status: check.status } : { status: check.status, code: check.code };
}

function copyChecks(checks: SpecChecks): Checks {
  return {
    structure: copyCheck(checks.structure),
    metadata: copyCheck(checks.metadata),
    root: copyCheck(checks.root),
    chain: copyCheck(checks.chain),
    posw: copyCheck(checks.posw),
    finalHash: copyCheck(checks.finalHash),
    content: copyCheck(checks.content),
    checkpoints: copyCheck(checks.checkpoints),
    signedCheckpoints: copyCheck(checks.signedCheckpoints),
    sessionAnchor: copyCheck(checks.sessionAnchor),
    problemBinding: copyCheck(checks.problemBinding),
    declarations: copyCheck(checks.declarations),
  };
}

export function copySupport(support: SpecSupport): ProofSupport {
  const copy: ProofSupport = { status: support.status };
  if (support.spec !== undefined) copy.spec = support.spec;
  if (support.declared !== undefined) copy.declared = { ...support.declared };
  if (support.code !== undefined) copy.code = support.code;
  return copy;
}

function copyKey(key: SpecTrustedKey): TrustedKey {
  const copy: TrustedKey = { role: key.role, status: key.status };
  if (key.keyId !== undefined) copy.keyId = key.keyId;
  if (key.untrustedEnvironment !== undefined) copy.untrustedEnvironment = key.untrustedEnvironment;
  if (key.anchor !== undefined) copy.anchor = key.anchor;
  return copy;
}

function copyTrust(trust: SpecVerificationResult['trust']): TrustResult {
  const { label, digest } = trust.snapshot;
  return {
    snapshot: label === undefined ? { digest } : { label, digest },
    keys: trust.keys.map(copyKey),
  };
}

/**
 * 仕様別の入口が返しうる違反のコード。監視証拠の要件 (`MonitoringViolationCode`) は proof の外の材料 (ZIP の画像) で、
 * 入口では評価しない (verify-cli が後から足す) ので除く
 */
type ProofViolationCode = Exclude<SpecAcceptanceViolation['code'], MonitoringViolationCode>;

function copyViolation(violation: SpecAcceptanceViolation): AcceptanceViolation {
  // 入口は監視のコードを返さない (上の型)。万一来ても違反として残す (捨てると `decision` が甘くなる)
  const code: AcceptanceViolationCode = violation.code as ProofViolationCode;
  const copy: AcceptanceViolation = { code, message: violation.message };
  if ('unsignedTailEvents' in violation && violation.unsignedTailEvents !== undefined) {
    copy.unsignedTailEvents = violation.unsignedTailEvents;
  }
  return copy;
}

function copyAcceptance(acceptance: SpecAcceptanceResult): AcceptanceResult {
  const { applied } = acceptance;
  return {
    applied: {
      requireRootAnchor: applied.requireRootAnchor,
      requireAnchorDensity: applied.requireAnchorDensity,
      requireSignedCheckpoints: applied.requireSignedCheckpoints,
      requireTerminalAnchor: applied.requireTerminalAnchor,
      acceptedSpecs: [...applied.acceptedSpecs],
    },
    evaluated: acceptance.evaluated,
    violations: acceptance.violations.map(copyViolation),
  };
}

function copyEvaluation(evaluation: SpecVerificationResult['evaluation']): Evaluation {
  // verifier は `full` か `fast` しか渡さない。shared の `audit` は `full` と同じ扱い
  return { time: evaluation.time, mode: evaluation.mode === 'fast' ? 'fast' : 'full' };
}

/** shared の結果を公開の軸へ写す (`detail` は写さない) */
export function projectPublicResult(spec: SpecVerificationResult): ProjectedResult {
  const projected: ProjectedResult = {
    support: copySupport(spec.support),
    integrity: spec.integrity,
    checks: copyChecks(spec.checks),
    limitations: [...spec.limitations],
    trust: copyTrust(spec.trust),
    acceptance: copyAcceptance(spec.acceptance),
    evaluation: copyEvaluation(spec.evaluation),
  };
  if (spec.notEvaluated) projected.notEvaluated = { code: spec.notEvaluated.code };
  return projected;
}
