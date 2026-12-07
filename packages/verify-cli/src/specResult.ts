/**
 * 仕様別の入口 (`verifyProofBySpec`) の共通の結果を、verify-cli の既存の出力 (三層保証・分析・exit code) が読む形へ写す (#933 / #916 D1)。
 *
 * 純関数だけを置く。試験束縛を除く写し (`FullVerificationResult` の形の射影・言語の履歴・post-hoc の照合の有無) は
 * shared の `projectSpecResult` が持ち、verify (web) と同じ関数を呼ぶ (#942。規則はそちらの冒頭と
 * [docs/spec-dispatch.md](../docs/spec-dispatch.md))。ここに残すのは、出力の形が Web と違う試験束縛の写し (`CLIExamResult`) だけ。
 */

import {
  projectSpecResult as projectSharedSpecResult,
  describeCheckCode,
  type ExamBindingVerificationResult,
  type SpecResultProjection,
  type SpecVerificationResult,
  type TypingProofV1Detail,
} from '@typedcode/shared';
import type { CLIExamResult } from './verify.js';

/** 言語の履歴の 1 件 (shared の `LanguageHistoryEntryV1`) */
export type LanguageHistoryEntry = NonNullable<TypingProofV1Detail['languageHistory']>[number];

type Events = ReadonlyArray<{ inputType?: string | null }>;

/** 写像の結果。`verify.ts` が後半の処理に渡す */
export interface SpecProjection extends Omit<SpecResultProjection, 'supported'> {
  exam: CLIExamResult | undefined;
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
): CLIExamResult | undefined {
  const detail = spec.detail && 'languageHistory' in spec.detail ? spec.detail.examBinding : undefined;
  const check = spec.checks.problemBinding;
  if (!claims.exam) {
    // #218: package を渡したのに exam ブロックが無い proof も失敗にする (採点ゲートのサイレント無効化を許さない)
    return packageProvided
      ? {
          present: false,
          packageProvided: true,
          rootBindingValid: false,
          binding: rejectedBinding(NO_EXAM_BLOCK_REASON),
        }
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
  return {
    present: true,
    examId: verifiedIds?.examId ?? claims.exam.examId,
    problemId: verifiedIds?.problemId ?? claims.exam.problemId,
    variant: verifiedIds ? verifiedIds.variant : (claims.exam.variant ?? null),
    identifiersVerified: verifiedIds !== undefined,
    packageProvided,
    rootBindingValid: rootValid,
    binding,
    // typing-proof@1 の束縛は 1 つの検査 (署名・packageHash・識別子・復号・問題の hash・starter・許可言語) なので、段ごとの合否を作らない
    ...(binding ? { bindingSummary: { valid: binding.valid } } : {}),
  };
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
  const { supported, ...projection } = projectSharedSpecResult(input, { verifierName: 'verify-cli' });
  return {
    ...projection,
    exam: supported
      ? projectExam(input.proof as ProofClaims, input.spec, input.packageProvided, projection.result.rootValid === true)
      : undefined,
  };
}
