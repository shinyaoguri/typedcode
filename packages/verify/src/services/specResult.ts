/**
 * 仕様別の入口 (`verifyProofBySpec`) の共通の結果を、verify (web) の既存の表示 (信頼バッジ・三層保証・分析・タブ status) が
 * 読む形へ写す (#934 / #916 D2)。
 *
 * 純関数だけを置く。試験束縛を除く写し (`FullVerificationResult` の形の射影・言語の履歴・post-hoc の照合の有無) は
 * shared の `projectSpecResult` が持ち、verify-cli と同じ関数を呼ぶ (#942。規則はそちらの冒頭と
 * `packages/verify-cli/docs/spec-dispatch.md`)。ここに残すのは、出力の形が CLI と違う試験束縛の写し
 * (Web の `VerificationResultData['exam']`) だけ。`services/__tests__/specWebCliParity.test.ts` が、凍結 proof と改ざんで
 * `valid` / 各検査 / 時刻の層 / 束縛が verify-cli の結果と一致することを固定する。
 */

import {
  projectSpecResult as projectSharedSpecResult,
  describeCheckCode,
  type ExamBindingVerificationResult,
  type SpecResultProjection,
  type SpecVerificationResult,
} from '@typedcode/shared';
import type { VerificationResultData } from '../types.js';

type Events = ReadonlyArray<{ inputType?: string | null }>;

/** 写像の結果。`proofVerification.ts` が後半の処理に渡す */
export interface SpecProjection extends Omit<SpecResultProjection, 'supported'> {
  /** 試験束縛の結果 (Web の `VerificationResultData['exam']`)。exam ブロックが無く問題パッケージも渡されていなければ undefined */
  exam: VerificationResultData['exam'];
}

interface ProofClaims {
  exam?: { examId: string; problemId: string; variant?: string | null };
}

const NO_EXAM_BLOCK_REASON = 'Proof has no exam block';

/** 失敗した束縛 (全項目 false)。理由だけを持つ。個別の項目が false なのは「通らなかった」であって「その検査が失敗した」ではない */
export function rejectedBinding(reason: string): ExamBindingVerificationResult {
  return {
    valid: false,
    packageSignatureValid: false,
    packageHashMatches: false,
    rootMatches: false,
    problemContentHashMatches: false,
    identifiersMatch: false,
    timeBox: null,
    reason,
  };
}

function projectExam(
  claims: ProofClaims,
  spec: SpecVerificationResult,
  packageProvided: boolean,
  rootValid: boolean
): VerificationResultData['exam'] {
  const detail = spec.detail && 'languageHistory' in spec.detail ? spec.detail.examBinding : undefined;
  const check = spec.checks.problemBinding;
  if (!claims.exam) {
    // #218: package を渡したのに exam ブロックが無い proof も失敗にする (採点ゲートのサイレント無効化を許さない)
    return packageProvided
      ? { present: false, rootValid: false, packageProvided: true, binding: rejectedBinding(NO_EXAM_BLOCK_REASON) }
      : undefined;
  }
  const verifiedIds = check.status === 'pass' ? detail?.verifiedIds : undefined;
  let binding: ExamBindingVerificationResult | undefined;
  if (packageProvided) {
    binding =
      check.status === 'pass'
        ? {
            valid: true,
            packageSignatureValid: true,
            packageHashMatches: true,
            rootMatches: rootValid,
            problemContentHashMatches: true,
            identifiersMatch: true,
            timeBox: detail?.timeBox ?? null,
            ...(verifiedIds ? { verifiedIds } : {}),
            ...(detail?.starter ? { starter: detail.starter } : {}),
          }
        : {
            ...rejectedBinding(describeCheckCode(check.code)),
            timeBox: detail?.timeBox ?? null,
            ...(detail?.starter ? { starter: detail.starter } : {}),
          };
  }
  // typing-proof@1 の束縛は 1 つの検査 (署名・packageHash・識別子・復号・問題の hash・starter・許可言語) なので、段ごとの合否は作らない
  return { present: true, rootValid, packageProvided, binding };
}

export interface ProjectInput {
  /** `verifyProofBySpec` に渡した入力そのもの (新形式の識別子を持つ入力) */
  proof: unknown;
  events: Events;
  spec: SpecVerificationResult;
  packageProvided: boolean;
}

/** `verifyProofBySpec` の結果を、`FullVerificationResult` の形の射影と表示用の値に写す */
export function projectSpecResult(input: ProjectInput): SpecProjection {
  const { supported, ...projection } = projectSharedSpecResult(input);
  return {
    ...projection,
    exam: supported
      ? projectExam(input.proof as ProofClaims, input.spec, input.packageProvided, projection.result.rootValid === true)
      : undefined,
  };
}
