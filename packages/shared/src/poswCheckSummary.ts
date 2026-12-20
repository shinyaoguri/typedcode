/**
 * PoSW の検査の結果を、表示する区分に分ける純関数 (#1185)。
 *
 * 検証 Web と verify-cli が同じ区分と反復数を出すためのもので、**表示側で実行モードや proof の `posw` から推し量らない**
 * (モードが full でも、前段の検査で止まれば再計算は終わっていない)。判定・三層保証・exit code には効かない。
 */

import type { SpecId, SpecVerificationResult } from './specs/types.js';
import { POSW_ITERATIONS_V1 } from './specs/typingProofV1/constants.js';
import { POSW_ITERATIONS } from './version.js';

/**
 * - `pass`: 全イベントの PoSW を再計算して一致した
 * - `fail`: 再計算した PoSW が一致しなかった
 * - `skipped`: fast で検証したので再計算していない
 * - `not-reached`: full で検証したが、前段の検査で止まり再計算を終えていない
 * - `not-applicable`: 仕様に PoSW が無い
 */
export type PoswCheckStatus = 'pass' | 'fail' | 'skipped' | 'not-reached' | 'not-applicable';

export interface PoswCheckSummary {
  status: PoswCheckStatus;
  /** 仕様が定める 1 イベントあたりの反復数。proof が申告した値ではない。PoSW の無い仕様は null */
  specIterations: number | null;
}

/** 仕様が定める反復数。仕様を足して書き忘れると tsc が落ちる */
const SPEC_POSW_ITERATIONS: Readonly<Record<SpecId, number | null>> = {
  'legacy-typing-proof@1.2.0': POSW_ITERATIONS,
  'typing-proof@1': POSW_ITERATIONS_V1,
  'typing-proof@2': null,
};

/** 検査を実施していない proof (対応していない版・構造の不正・上限で始めなかった検証) は null */
export function summarizePoswCheck(verification: SpecVerificationResult): PoswCheckSummary | null {
  const { support, checks, evaluation } = verification;
  if (support.status !== 'supported' || support.spec === undefined || verification.notEvaluated) return null;
  const { status } = checks.posw;
  return {
    status: status !== 'not-checked' ? status : evaluation.mode === 'fast' ? 'skipped' : 'not-reached',
    specIterations: SPEC_POSW_ITERATIONS[support.spec],
  };
}
