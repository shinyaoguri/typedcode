/**
 * 仕様別の検証の入口 (#809 / ADR-0053)。
 *
 * 1. 入力を識別し、静的な registry から検証器を 1 つだけ選ぶ (`identify.ts`)
 * 2. `supported` なら `support.spec` の検証器 (legacy 1.2.0・typing-proof@1・typing-proof@2) を原本に適用する。
 *    `unsupported` / `malformed` なら**どの検証器も呼ばない** (未知の版を 1.2.0 の規則で読まない。
 *    検証に失敗しても別の版で試し直さない)
 * 3. 結果を共通の結果 (`types.ts`) に写し、信頼の識別と評価時刻を残す
 * 4. 受理方針の `acceptedSpecs` に含まれない仕様なら、整合性は変えず acceptance に `spec-not-accepted` を足す
 *    (ADR-0053 §3。整合性が落ちた・評価していない proof では acceptance を評価しない)
 *
 * 中断と上限 (#1060): `signal` の中断は結果にせず `signal.reason` で reject し、`limits.maxEvents` の超過は検証器を呼ばずに
 * `notEvaluated` を付けて返す。どちらも渡さなければ結果は変わらない。
 *
 * 隠れた入力を持たない: 時計 (`Date.now()`・引数なしの `new Date()`・`performance.now()`) もネットワーク
 * (`fetch`) も使わない。信頼する鍵・鍵の環境の範囲・評価時刻は `context` で必ず受け取り、既定の registry や既定の範囲に
 * 黙って落とさない。
 * 同じ入力・同じ信頼・同じ方針・同じ評価時刻なら同じ結果を返す。
 *
 * 公式の検証器 (`packages/verify-cli/src/verify.ts`・`packages/verify/src/services/proofVerification.ts`) は
 * すべての proof を `@typedcode/verifier` (`packages/verifier`) 経由でここへ渡す (#995 / #1123。直接は呼ばない)。editor の自己検証 (`packages/editor/src/export/selfVerify.ts`) も、legacy で記録した
 * タブを含めてすべての proof をここへ渡す (#1034)。legacy 1.2.0 の検証器の中身 `verifyProofFile` は shared の内部で、
 * index から公開しない。
 */

import { normalizeAcceptancePolicy, type AcceptancePolicyResult } from '../acceptancePolicy.js';
import type { ExportedProofV1 } from '../types/typingProofV1.js';
import type { ExportedProofV2 } from '../types/typingProofV2.js';
import { AbortGate } from '../utils/abortGate.js';
import { computeHash, deterministicStringify } from '../utils/hashUtils.js';
import type { ProofFile } from '../verification.js';
import { identifyProofSpec } from './identify.js';
import { verifyLegacyTypingProof } from './legacyTypingProof.js';
import { verifyTypingProofV1 } from './typingProofV1Verifier.js';
import { verifyTypingProofV2 } from './typingProofV2Verifier.js';
import {
  REGISTERED_SPEC_IDS,
  SPEC_RESULT_SCHEMA,
  type LegacyTypingProofDetail,
  type SpecAcceptanceResult,
  type SpecChecks,
  type SpecId,
  type SpecIntegrity,
  type SpecLimitationCode,
  type SpecTrustedKey,
  type SpecTrustResult,
  type SpecVerificationContext,
  type SpecVerificationDetail,
  type SpecVerificationResult,
} from './types.js';

/** `acceptedSpecs` に含まれない仕様の proof の違反の文言 (固定の英文。proof 由来の値を含まない) */
export const SPEC_NOT_ACCEPTED_MESSAGE = "The proof's spec is not one of the specs this acceptance policy accepts";

const NOT_CHECKED_CHECKS: SpecChecks = {
  structure: { status: 'not-checked' },
  metadata: { status: 'not-checked' },
  root: { status: 'not-checked' },
  chain: { status: 'not-checked' },
  posw: { status: 'not-checked' },
  finalHash: { status: 'not-checked' },
  content: { status: 'not-checked' },
  checkpoints: { status: 'not-checked' },
  signedCheckpoints: { status: 'not-checked' },
  sessionAnchor: { status: 'not-checked' },
  problemBinding: { status: 'not-checked' },
  declarations: { status: 'not-checked' },
};

/** 検証器が共通の結果に組み込む部分 (仕様ごとの検証器の出力を揃えた形) */
interface SpecOutcome {
  integrity: SpecIntegrity;
  checks: SpecChecks;
  limitations: SpecLimitationCode[];
  keys: SpecTrustedKey[];
  acceptance: AcceptancePolicyResult;
  detail: SpecVerificationDetail;
}

/** `context` の必須の値を確かめる。欠けていれば既定に落とさず throw する (呼び出し側の誤り) */
function assertContext(context: SpecVerificationContext): void {
  const trust = context?.trust;
  if (
    !trust ||
    !Array.isArray(trust.checkpointKeys) ||
    !Array.isArray(trust.checkpointKeyEnvironments) ||
    !Array.isArray(trust.examAuthorityKeys)
  ) {
    throw new TypeError(
      'verifyProofBySpec: context.trust.checkpointKeys, checkpointKeyEnvironments and examAuthorityKeys are required'
    );
  }
  if (typeof context.evaluationTime !== 'string' || !Number.isFinite(Date.parse(context.evaluationTime))) {
    throw new TypeError('verifyProofBySpec: context.evaluationTime must be an ISO 8601 date string');
  }
  const accepted = context.policy?.acceptedSpecs;
  if (
    accepted !== undefined &&
    (!Array.isArray(accepted) || !accepted.every((spec) => (REGISTERED_SPEC_IDS as readonly unknown[]).includes(spec)))
  ) {
    throw new TypeError('verifyProofBySpec: context.policy.acceptedSpecs must list registered spec ids');
  }
  const limits: unknown = context.limits;
  if (limits !== undefined && (typeof limits !== 'object' || limits === null)) {
    throw new TypeError('verifyProofBySpec: context.limits must be an object');
  }
  const maxEvents = context.limits?.maxEvents;
  if (maxEvents !== undefined && (!Number.isInteger(maxEvents) || maxEvents < 0)) {
    throw new TypeError('verifyProofBySpec: context.limits.maxEvents must be a non-negative integer');
  }
}

/** イベントの数が上限を超えるか (#1060)。`input` は構造の検査を通った proof で、どの仕様でも `proof.events` は配列 */
function exceedsMaxEvents(input: unknown, limits: SpecVerificationContext['limits']): boolean {
  const maxEvents = limits?.maxEvents;
  return maxEvents !== undefined && (input as ProofFile).proof.events.length > maxEvents;
}

/**
 * 受理方針に `acceptedSpecs` を足す。整合性が通って評価した proof のうち、受理しない仕様のものにだけ
 * 違反 `spec-not-accepted` を先頭に足す (整合性は変えない)。評価していなければ違反は足さない。
 */
function applyAcceptedSpecs(
  acceptance: AcceptancePolicyResult,
  spec: SpecId | undefined,
  context: SpecVerificationContext
): SpecAcceptanceResult {
  const acceptedSpecs = [...(context.policy?.acceptedSpecs ?? REGISTERED_SPEC_IDS)];
  const result: SpecAcceptanceResult = {
    applied: { ...acceptance.applied, acceptedSpecs },
    evaluated: acceptance.evaluated,
    violations: [...acceptance.violations],
  };
  if (acceptance.evaluated && spec !== undefined && !acceptedSpecs.includes(spec)) {
    result.violations.unshift({ code: 'spec-not-accepted', message: SPEC_NOT_ACCEPTED_MESSAGE });
  }
  return result;
}

/** 仕様の検証器。登録した仕様には必ず 1 つある (仕様を足して書き忘れると tsc が落ちる) */
const VERIFIERS: Readonly<
  Record<
    SpecId,
    (input: unknown, context: SpecVerificationContext, gate: AbortGate | undefined) => Promise<SpecOutcome>
  >
> = {
  'legacy-typing-proof@1.2.0': async (input, context, gate) => {
    const outcome = await verifyLegacyTypingProof(input as ProofFile, context, gate);
    const detail: LegacyTypingProofDetail = { legacyProof: outcome.legacyProof };
    if (outcome.examBinding) detail.examBinding = outcome.examBinding;
    return { ...outcome, detail };
  },
  'typing-proof@1': (input, context, gate) => verifyTypingProofV1(input as ExportedProofV1, context, gate),
  'typing-proof@2': (input, context, gate) => verifyTypingProofV2(input as ExportedProofV2, context, gate),
};

/** 信頼の入力の識別。鍵一覧や信頼する環境の範囲が 1 つでも違えば digest も変わる */
async function trustSnapshot(context: SpecVerificationContext): Promise<SpecTrustResult['snapshot']> {
  const digest = await computeHash(
    deterministicStringify({
      checkpointKeys: context.trust.checkpointKeys,
      checkpointKeyEnvironments: context.trust.checkpointKeyEnvironments,
      examAuthorityKeys: context.trust.examAuthorityKeys,
    })
  );
  return context.trust.label === undefined ? { digest } : { label: context.trust.label, digest };
}

/**
 * proof を、その版の仕様の検証器で検証する。
 *
 * `context.trust` と `context.evaluationTime` は必須。`evaluationTime` は結果に写すだけで、いまのどの仕様の規則も
 * 評価時刻を判定に使わない (鍵の有効期間は証拠側の時刻で判定する。system-spec §6.5)。
 * `context.policy.acceptedSpecs` は登録済みの仕様の id だけを受ける (それ以外は throw)。
 */
export async function verifyProofBySpec(
  input: unknown,
  context: SpecVerificationContext
): Promise<SpecVerificationResult> {
  assertContext(context);
  const { signal } = context;
  if (!signal) return verifyIdentified(input, context, undefined);
  signal.throwIfAborted();
  const gate = new AbortGate(signal);
  try {
    const result = await verifyIdentified(input, context, gate);
    // 最後の検査の途中で中断されていても、結果は返さない
    gate.throwIfAborted();
    return result;
  } finally {
    gate.close();
  }
}

async function verifyIdentified(
  input: unknown,
  context: SpecVerificationContext,
  gate: AbortGate | undefined
): Promise<SpecVerificationResult> {
  const mode = context.mode ?? 'full';
  const support = identifyProofSpec(input);
  const snapshot = await trustSnapshot(context);
  const evaluation = { time: context.evaluationTime, mode };
  /** 検証器を呼ばなかった結果 */
  const notEvaluated = (reason: Pick<SpecVerificationResult, 'notEvaluated'>): SpecVerificationResult => ({
    resultSchema: SPEC_RESULT_SCHEMA,
    support,
    ...reason,
    integrity: 'not-evaluated',
    checks: NOT_CHECKED_CHECKS,
    limitations: [],
    trust: { snapshot, keys: [] },
    acceptance: applyAcceptedSpecs(
      { applied: normalizeAcceptancePolicy(context.policy ?? {}), evaluated: false, violations: [] },
      support.spec,
      context
    ),
    evaluation,
  });

  if (support.status !== 'supported' || support.spec === undefined) return notEvaluated({});
  if (exceedsMaxEvents(input, context.limits)) return notEvaluated({ notEvaluated: { code: 'max-events-exceeded' } });

  // 信頼の識別を計算する間に中断されていれば、検証器 (問題パッケージの復号を含む) を始めない
  gate?.throwIfAborted();
  // 検証器は 1 つだけ呼ぶ (失敗しても別の版で試し直さない)
  const outcome = await VERIFIERS[support.spec](input, { ...context, mode }, gate);
  return {
    resultSchema: SPEC_RESULT_SCHEMA,
    support,
    integrity: outcome.integrity,
    checks: outcome.checks,
    limitations: outcome.limitations,
    trust: { snapshot, keys: outcome.keys },
    acceptance: applyAcceptedSpecs(outcome.acceptance, support.spec, context),
    evaluation,
    detail: outcome.detail,
  };
}
