/**
 * `@typedcode/verifier/legacy-view` — 公式アプリの既存の表示が shared の結果を読む、移行期間用の入口 (#811 段階 E)。
 *
 * **公開の契約ではない**。#813 の配布物に入れない。公式の Web (`packages/verify`) と CLI (`packages/verify-cli`) の既存の
 * 表示・出力は、shared の結果の内訳 (`detail`) と legacy の形の写し (`projectSpecResult`) を読んでいるので、公開の結果に加えて
 * それを返す。段階 F・G でアプリを `verifySubmission` に切り替えたら縮める。
 *
 * 検証の経路は公開入口の `verifyProof`・`verifySubmission` と同じ 1 本 (`verify.ts` の `runVerification` と、提出物は
 * `submission.ts` の `runSubmission`)。
 */

import {
  verifyDeclaredEventArrayStructure,
  type SpecVerificationResult,
  type StoredEvent,
  type SubmissionPair,
  type SubmissionReport,
} from '@typedcode/shared';
import type { SubmissionContainer, SubmissionReadError } from './readSubmission.js';
import { runSubmission, type CheckedScreenshots } from './submission.js';
import type {
  ProofResult,
  ReadableSubmissionResult,
  SubmissionInput,
  SubmissionVerifyOptions,
  UnreadableSubmissionResult,
  VerifyOptions,
} from './types.js';
import { runVerification } from './verify.js';

export interface ProofWithDetail {
  /** 公開の結果 (`verifyProof` の値と同じ) */
  result: ProofResult;
  /** shared の仕様別の入口の結果そのもの (`detail` 付き)。既存の表示が読む */
  spec: SpecVerificationResult;
  /** 表示・統計・分析が読んでよい events (`readableEvents(input)`) */
  events: StoredEvent[];
}

/**
 * 表示・統計・分析が読んでよい events を返す。イベントの配列として読めない形なら空。
 *
 * 対応していない版の proof も結果を出す (理由を出すため) ので、events が配列であることや要素の形を仮定できない。
 * 形だけを見て、内容の正しさは見ない。仕様の検証器に渡せた proof は構造の検査で同じ形を確かめているので、events がそのまま返る。
 * **typing-proof@2 のイベントは `posw` を持たない** (型は `StoredEvent` のまま返す)。`posw` を読む側は、あるかを確かめること。
 */
export function readableEvents(input: unknown): StoredEvent[] {
  if (!verifyDeclaredEventArrayStructure(input).valid) return [];
  return (input as { proof: { events: StoredEvent[] } }).proof.events;
}

/** `verifyProof` と同じ検証をして、公開の結果に shared の結果と表示用の events を添えて返す */
export async function verifyProofWithDetail(input: unknown, options: VerifyOptions): Promise<ProofWithDetail> {
  const { result, spec } = await runVerification(input, options);
  return { result, spec, events: readableEvents(input) };
}

/** 提出物の proof 1 件の内訳 */
export interface SubmissionProofWithDetail extends ProofWithDetail {
  /** 提出物の中のパス (未信頼)。JSON 単体には付かない */
  path?: string;
  /** JSON.parse した proof (`--extract-sources` と分析が読む) */
  proof: unknown;
  /**
   * 同梱ソースとの対。期待した名前・不一致の要約・決められなかった理由を含む。対にしたソースの本体は、`container.sources` から
   * `pair.expectedSource` で引く。JSON 単体には付かない
   */
  pair?: SubmissionPair;
}

export type SubmissionWithDetail =
  /** 読めなかった。`error.cause` が元のエラー */
  | { status: 'unreadable'; result: UnreadableSubmissionResult; error: SubmissionReadError }
  | {
      status: 'readable';
      /** 公開の結果 (`verifySubmission` の値と同じ) */
      result: ReadableSubmissionResult;
      container: SubmissionContainer;
      /** 証明として読めたファイルの内訳 (`container.proofs` と同じ順)。読めなかったファイルは `container.unreadable` */
      proofs: SubmissionProofWithDetail[];
      /** 同梱ソースの照合の全体。JSON 単体には付かない */
      report?: SubmissionReport;
      /** 画像ごとの判定と集計。JSON 単体には付かない (照合できない。全ゼロの集計とは別) */
      screenshots?: CheckedScreenshots;
    };

/** `verifySubmission` と同じ検証をして、公開の結果に、proof ごとの shared の結果・表示用の events・照合の内訳を添えて返す */
export async function verifySubmissionWithDetail(
  input: SubmissionInput | SubmissionContainer,
  options: SubmissionVerifyOptions
): Promise<SubmissionWithDetail> {
  const run = await runSubmission(input, options);
  if (run.status === 'unreadable') return run;
  return { ...run, proofs: run.proofs.map((entry) => ({ ...entry, events: readableEvents(entry.proof) })) };
}
