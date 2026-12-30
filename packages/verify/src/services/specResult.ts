/**
 * 仕様別の入口 (`verifyProofBySpec`) の共通の結果を、verify (web) の既存の表示 (信頼バッジ・三層保証・分析・タブ status) が
 * 読む形へ写す (#934 / #995)。
 *
 * 純関数だけを置く。写し方の規則 (`FullVerificationResult` の形の射影・言語の履歴・post-hoc の照合の有無・試験束縛の判定と内訳) は
 * shared の `projectSpecResult` / `projectExamBinding` が持ち、verify-cli と同じ関数を呼ぶ (#942。規則はそちらの冒頭と
 * `packages/verify-cli/docs/spec-dispatch.md`)。ここに残すのは、出力の形が CLI と違う `VerificationResultData['exam']` の
 * 組み立てだけ。`services/__tests__/specWebCliParity.test.ts` が、凍結 proof と改ざんで `valid` / 各検査 / 時刻の層 / 束縛が
 * verify-cli の結果と一致することを固定する。
 */

import {
  projectExamBinding,
  projectSpecResult as projectSharedSpecResult,
  type SpecResultProjection,
  type SpecVerificationResult,
} from '@typedcode/shared';
import type { VerificationResultData } from '../types.js';

type Events = ReadonlyArray<{ inputType?: string | null }>;

/** 写像の結果。`proofVerification.ts` が後半の処理に渡す */
export interface SpecProjection extends SpecResultProjection {
  /** 試験束縛の結果 (Web の `VerificationResultData['exam']`)。exam ブロックが無く問題パッケージも渡されていなければ undefined */
  exam: VerificationResultData['exam'];
}

export interface ProjectInput {
  /** `verifyProofBySpec` に渡した入力そのもの */
  proof: unknown;
  events: Events;
  spec: SpecVerificationResult;
  /** `verifyProofBySpec` に渡した問題パッケージ。undefined = 渡していない */
  examPackage: unknown;
}

function projectExam(input: ProjectInput, rootValid: boolean): VerificationResultData['exam'] {
  // 検査していない入力の exam ブロックは語らない
  if (input.spec.support.status !== 'supported') return undefined;
  const binding = projectExamBinding(input)?.binding;
  if (!(input.proof as { exam?: unknown }).exam) {
    // #218: package を渡したのに exam ブロックが無い proof も結果に載せる (present: false)。
    // 総合判定 (isOverallValid) はこの binding の失敗で落ちる。
    return binding
      ? { present: false, rootValid: false, packageProvided: true, binding, withoutProctorCode: false }
      : undefined;
  }
  return {
    present: true,
    rootValid,
    packageProvided: binding !== undefined,
    binding,
    withoutProctorCode: input.spec.limitations.includes('exam-start-not-bound'),
  };
}

/** `verifyProofBySpec` の結果を、`FullVerificationResult` の形の射影と表示用の値に写す */
export function projectSpecResult(input: ProjectInput): SpecProjection {
  const projection = projectSharedSpecResult(input);
  return { ...projection, exam: projectExam(input, projection.result.rootValid === true) };
}
