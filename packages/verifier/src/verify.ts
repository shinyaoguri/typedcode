/**
 * proof 1 件の検証 (#811 段階 E / ADR-0054 §1・§2)。
 *
 * 経路は 1 本: options を確かめ (`context.ts`)、shared の仕様別の入口 `verifyProofBySpec` に渡し、結果を公開の軸へ写し
 * (`project.ts`)、総合の結論を足す (`decision.ts`)。公開入口の `verifyProof` と、公式アプリの表示用の
 * `legacy-view` の `verifyProofWithDetail` は、どちらもここの `runVerification` を呼ぶ。
 *
 * 隠れた入力を持たない: 時計もネットワークも使わない (shared の入口も同じ)。同じ入力・信頼・方針・評価時刻なら同じ結果を返す。
 */

import { verifyProofBySpec, type SpecVerificationResult } from '@typedcode/shared';
import { assertVerifyOptions, toSpecContext } from './context.js';
import { decide } from './decision.js';
import { projectPublicResult } from './project.js';
import { VERIFIER_RESULT_SCHEMA, type ProofResult, type VerifyOptions } from './types.js';

export interface VerifiedProof {
  result: ProofResult;
  /** shared の入口の結果そのもの (`detail` 付き)。公開しない (`legacy-view` だけが返す) */
  spec: SpecVerificationResult;
}

/** 検証の経路そのもの。`verifyProof` と `verifyProofWithDetail` が共有する */
export async function runVerification(input: unknown, options: VerifyOptions): Promise<VerifiedProof> {
  assertVerifyOptions(options);
  const spec = await verifyProofBySpec(input, toSpecContext(options));
  const projected = projectPublicResult(spec);
  const { decision, reasons } = decide(projected, { examPackageProvided: options.examPackage !== undefined });
  const result: ProofResult = {
    resultSchema: VERIFIER_RESULT_SCHEMA,
    decision,
    reasons,
    support: projected.support,
    ...(projected.notEvaluated ? { notEvaluated: projected.notEvaluated } : {}),
    integrity: projected.integrity,
    checks: projected.checks,
    limitations: projected.limitations,
    trust: projected.trust,
    acceptance: projected.acceptance,
    evaluation: projected.evaluation,
  };
  return { result, spec };
}

/**
 * proof 1 件を、その版の仕様の検証規則で検証する。
 *
 * `options.trust` と `options.evaluationTime` は必須 (欠けていれば TypeError)。`input` は JSON.parse した proof (型を
 * 信じない。対応していない形は `decision: 'unsupported'` になる)。中断されたら `signal.reason` で reject する。
 */
export async function verifyProof(input: unknown, options: VerifyOptions): Promise<ProofResult> {
  return (await runVerification(input, options)).result;
}
