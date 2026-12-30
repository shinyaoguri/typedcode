/**
 * 仕様別の入口 (`verifyProofBySpec`) の共通の結果を、verify-cli の既存の出力 (三層保証・分析・exit code) が読む形へ写す (#933 / #995)。
 *
 * 純関数だけを置く。写し方の規則 (`FullVerificationResult` の形の射影・言語の履歴・post-hoc の照合の有無・試験束縛の判定と内訳) は
 * shared の `projectSpecResult` / `projectExamBinding` が持ち、verify (web) と同じ関数を呼ぶ (#942。規則はそちらの冒頭と
 * [docs/spec-dispatch.md](../docs/spec-dispatch.md))。ここに残すのは、出力の形が Web と違う `CLIExamResult` の組み立てだけ。
 */

import {
  projectExamBinding,
  projectSpecResult as projectSharedSpecResult,
  type SpecResultProjection,
  type SpecVerificationResult,
  type TypingProofV2Detail,
} from '@typedcode/shared';
import type { CLIExamResult } from './verify.js';

/** 言語の履歴の 1 件 (shared の `LanguageHistoryEntryV1`) */
export type LanguageHistoryEntry = NonNullable<TypingProofV2Detail['languageHistory']>[number];

type Events = ReadonlyArray<{ inputType?: string | null }>;

/** 写像の結果。`verify.ts` が後半の処理に渡す */
export interface SpecProjection extends SpecResultProjection {
  exam: CLIExamResult | undefined;
}

interface ProofClaims {
  exam?: { examId: string; problemId: string; variant?: string | null };
}

export interface ProjectInput {
  /** `verifyProofBySpec` に渡した入力そのもの */
  proof: unknown;
  events: Events;
  spec: SpecVerificationResult;
  /** `verifyProofBySpec` に渡した問題パッケージ。undefined = 渡していない */
  examPackage: unknown;
}

function projectExam(input: ProjectInput, rootValid: boolean): CLIExamResult | undefined {
  // 検査していない入力の exam ブロックは語らない
  if (input.spec.support.status !== 'supported') return undefined;
  const claims = (input.proof as ProofClaims).exam;
  const projected = projectExamBinding(input);
  if (!claims) {
    // #218: package を渡したのに exam ブロックが無い proof も結果に載せる (present: false)。
    // 黙って無視すると採点者に何も見えないまま exit 0 で通る。
    return projected
      ? { present: false, packageProvided: true, rootBindingValid: false, binding: projected.binding }
      : undefined;
  }
  const binding = projected?.binding;
  // #273: 束縛が合格したときだけ検証済み manifest 側の識別子を載せる。それ以外 (package 未提供・
  // 束縛失敗) は proof の自己申告値のままで、identifiersVerified=false で区別する。
  const verifiedIds = binding?.valid ? binding.verifiedIds : undefined;
  return {
    present: true,
    examId: verifiedIds?.examId ?? claims.examId,
    problemId: verifiedIds?.problemId ?? claims.problemId,
    variant: verifiedIds ? verifiedIds.variant : (claims.variant ?? null),
    identifiersVerified: verifiedIds !== undefined,
    packageProvided: projected !== undefined,
    rootBindingValid: rootValid,
    binding,
    withoutProctorCode: input.spec.limitations.includes('exam-start-not-bound'),
    ...(projected && !projected.stepwise ? { bindingSummary: { valid: projected.binding.valid } } : {}),
  };
}

/** `verifyProofBySpec` の結果を、`FullVerificationResult` の形の射影と表示用の値に写す */
export function projectSpecResult(input: ProjectInput): SpecProjection {
  const projection = projectSharedSpecResult(input, { verifierName: 'verify-cli' });
  return { ...projection, exam: projectExam(input, projection.result.rootValid === true) };
}
