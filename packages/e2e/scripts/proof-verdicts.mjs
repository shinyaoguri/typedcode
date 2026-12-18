/**
 * ZIP 内の proof と verify-cli の判定 (`--result-json`) の照合 (#1076)。`multi-tab-export.spec.ts` (名前の違う 2 タブと、
 * 同名の 2 タブ = `_proof_1.json` を含む ZIP。#1091) が使う。
 * 副作用の無い関数だけを置き、テストは proof-verdicts.test.mjs (node --test) が持つ。
 *
 * `allPassed` (tests/helpers/verifyCli.ts) は「1 件以上が返り、返った全件が正常」しか見ないので、CLI が ZIP 内の
 * proof の一部しか判定しなくても (残りを黙って落としても) 真になる。ここでは ZIP 内の proof のパスと、CLI が返した
 * 各判定の filename を多重集合として突き合わせ、次を分けて返す:
 *
 * - `missing`: ZIP にあるのに判定が返らなかった proof (同じパスが 2 つで判定が 1 つなら 1 つ残る)
 * - `unexpected`: ZIP の proof に当たらない判定 (同じ proof への 2 つ目以降の判定、ZIP に無い名前)
 * - `failed`: 返った判定のうち、valid でないか落ちた層 (`failedCheck`) があるもの
 *
 * 3 つとも空のときだけ「ZIP 内の全 proof がちょうど 1 回ずつ判定され、すべて有効」と言える。proof が 0 件で判定も
 * 0 件なら 3 つとも空になるので、何件の proof を期待するかは呼び出し側が別に確かめる (実際の CLI は proof の無い
 * ZIP に `unreadable` の判定を 1 件返すので、ここでは `unexpected` に出る)。
 */

/**
 * @typedef {{ filename: string, valid: boolean, failedCheck: string | null }} ProofVerdict
 *   `--result-json` の 1 要素のうち照合に使う部分 (verify-cli の `ResultJsonEntry`)。単一の ZIP を渡したときの
 *   `filename` は ZIP 内のエントリパス。
 * @typedef {{ missing: string[], unexpected: string[], failed: string[] }} ProofVerdictMismatch
 *   どれも名前の昇順 (並びの違いで比較が揺れないように)。
 */

/**
 * ZIP 内の proof のパスと CLI の判定を多重集合として突き合わせる。
 * @param {readonly string[]} proofPaths ZIP 内の proof のエントリパス
 * @param {readonly ProofVerdict[]} verdicts CLI が返した判定 (`--result-json` の配列)
 * @returns {ProofVerdictMismatch}
 */
export function compareProofVerdicts(proofPaths, verdicts) {
  /** @type {Map<string, number>} */
  const remaining = new Map();
  for (const path of proofPaths) remaining.set(path, (remaining.get(path) ?? 0) + 1);

  /** @type {string[]} */
  const unexpected = [];
  /** @type {string[]} */
  const failed = [];
  for (const verdict of verdicts) {
    const left = remaining.get(verdict.filename) ?? 0;
    if (left > 0) remaining.set(verdict.filename, left - 1);
    else unexpected.push(verdict.filename);
    if (!verdict.valid || verdict.failedCheck !== null) failed.push(verdict.filename);
  }

  /** @type {string[]} */
  const missing = [];
  for (const [path, left] of remaining) for (let i = 0; i < left; i++) missing.push(path);

  return { missing: missing.sort(), unexpected: unexpected.sort(), failed: failed.sort() };
}
