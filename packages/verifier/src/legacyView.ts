/**
 * `@typedcode/verifier/legacy-view` — 公式アプリの既存の表示が shared の結果を読む、移行期間用の入口 (#811 段階 E)。
 *
 * **公開の契約ではない**。#813 の配布物に入れない。公式の Web (`packages/verify`) と CLI (`packages/verify-cli`) の既存の
 * 表示・出力は、shared の結果の内訳 (`detail`) と legacy の形の写し (`projectSpecResult`) を読んでいるので、公開の結果に加えて
 * それを返す。段階 F・G でアプリを `verifySubmission` に切り替えたら縮める。
 *
 * 検証の経路は公開入口の `verifyProof` と同じ 1 本 (`verify.ts` の `runVerification`)。
 */

import { verifyDeclaredEventArrayStructure, type SpecVerificationResult, type StoredEvent } from '@typedcode/shared';
import type { ProofResult, VerifyOptions } from './types.js';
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
