/**
 * model-based E2E (tests/model/runner.ts) の fast-check の回し方と合否 (#1075)。ブラウザに触れない部分だけを置き、
 * 1 列を流す処理 (`runSequence`) は呼び出し側から受け取る。テストは model-check.test.mjs (node --test) が持つ。
 *
 * 時間の上限は `fc.interruptAfterTimeLimit` で掛ける。この打ち切りは列と列の間だけでなく、走っている列も待たない:
 * fast-check は走っている列の promise と上限のタイマーを競わせ、タイマーが先ならその列の結果を捨てて戻る。
 * 列そのものは止まらず裏で走り続けるので、後始末は呼び出し側の `afterRuns` がする (runner.ts はブラウザの
 * コンテキストを閉じる)。
 *
 * fast-check は打ち切りを失敗にしない。反例が無ければ、予定の本数に届かなくても (1 本も終わらなくても)
 * `failed: false` で戻る。これを緑にすると、夜間の長い列が途中で打ち切られても
 * 完走と区別できない (#1075)。そこで合否を次の 3 つに分ける:
 * - passed: 反例が無く、予定の列を流し終えた (打ち切られていない)
 * - incomplete: 反例が無いまま、予定の列を流し終える前に終わった (時間切れ)。完了本数・予定本数・シードを書いて落とす
 * - counterexample: 反例がある。縮約の途中で打ち切られても、fast-check がそれまでに確かめた反例と、そこへ辿る
 *   seed・path は残る。打ち切りで結果を捨てられた列が後から落ちても (コンテキストを閉じたときなど)、反例の列とは
 *   取り違えない (`failingRunNo` は反例の値を流した列の番号)
 *
 * 再実行の入口 (FC_*) の読み取り (`modelEnv`。FC_RUNS / FC_STEPS は 1 以上) も持つ。テストはブラウザの代わりに検査用の
 * ドライバを注入する。
 */

import * as fc from 'fast-check';

/**
 * @typedef {{ kind: 'passed' } | { kind: 'incomplete', message: string } | { kind: 'counterexample' }} ModelCheckVerdict
 */

/**
 * @template T
 * @typedef {{ kind: 'incomplete', message: string, details: import('fast-check').RunDetails<[T]> }
 *   | { kind: 'counterexample', details: import('fast-check').RunDetails<[T]>, failingRunNo: number | undefined }} ModelCheckFailure
 *   `failingRunNo` は反例の値を流した列の番号 (`runSequence` の第 2 引数。失敗の報告に添える操作ログを引く)。
 */

/**
 * fast-check の結果の合否。反例を先に見る (縮約の途中で打ち切られても反例として報告する)。
 * 予定の本数に届いたかは `interrupted` で見る (打ち切られなければ fast-check は予定の値を流し終えている。
 * `numRuns` と比べないのは、FC_PATH に縮約の path を渡すと流す値の数が `runs` と一致しないため)。
 * @param {Pick<import('fast-check').RunDetails<unknown>, 'failed' | 'interrupted' | 'numRuns' | 'seed' | 'counterexample'>} details
 * @param {{ runs: number, timeLimitMs: number, path?: string }} planned
 * @returns {ModelCheckVerdict}
 */
export function judgeModelCheck(details, { runs, timeLimitMs, path }) {
  if (details.counterexample !== null && details.counterexample !== undefined) return { kind: 'counterexample' };
  if (!details.interrupted && !details.failed) return { kind: 'passed' };
  const cause = details.interrupted ? `cut off by the ${timeLimitMs} ms time limit` : 'ended by fast-check';
  return {
    kind: 'incomplete',
    message:
      `model-based E2E stopped before finishing the planned runs: ${details.numRuns} of ${runs} run(s) completed ` +
      `without a counterexample, ${cause} (seed=${details.seed}${path ? `, path=${path}` : ''})`,
  };
}

/**
 * 列を `runs` 本流し、失敗したら縮約する (`shrink: false` なら最初の失敗で止める)。`timeLimitMs` を超えたら
 * 走っている列も待たずに打ち切る。passed なら戻り、それ以外は `report` (失敗の報告を書き、本文を返す。
 * 無ければ短い文) の本文で throw する。
 * @template T
 * @param {{
 *   arbitrary: import('fast-check').Arbitrary<T>,
 *   runSequence: (value: T, runNo: number) => Promise<void>,
 *   seed: number,
 *   runs: number,
 *   timeLimitMs: number,
 *   shrink: boolean,
 *   path?: string,
 *   afterRuns?: () => Promise<void>,
 *   report?: (failure: ModelCheckFailure<T>) => Promise<string>,
 * }} o `runSequence` の第 2 引数は 1 から数える列の番号。`afterRuns` は fast-check が戻った直後 (合否の前) に呼ぶ
 * @returns {Promise<void>}
 */
export async function runModelCheck(o) {
  let runNo = 0;
  /** @type {Map<T, number>} 落ちた列の値 → その列の番号 (反例の列を値で引く) */
  const failedRuns = new Map();
  const property = fc.property(o.arbitrary, async (value) => {
    runNo += 1;
    const current = runNo;
    try {
      await o.runSequence(value, current);
    } catch (e) {
      failedRuns.set(value, current);
      throw e;
    }
  });

  /** @type {import('fast-check').RunDetails<[T]> | undefined} */
  let details;
  /** @type {unknown} */
  let thrown;
  try {
    // 結果は onAllRunsComplete で受け取り、合否は下で決める (noDefaultPlugins で fast-check 自身の失敗の報告を外す)。
    // interruptAfterTimeLimit は 1 本も終わらずに打ち切ると自分で throw するが、そのときも結果は受け取れている
    await fc.assert(property, {
      seed: o.seed,
      numRuns: o.runs,
      path: o.path,
      endOnFailure: !o.shrink,
      noDefaultPlugins: true,
      plugins: [
        fc.interruptAfterTimeLimit(o.timeLimitMs),
        () => ({
          onAllRunsComplete: (runDetails) => {
            details = runDetails;
          },
        }),
      ],
    });
  } catch (e) {
    thrown = e;
  } finally {
    await o.afterRuns?.();
  }
  if (details === undefined) throw thrown ?? new Error('fast-check finished without reporting the run details');

  const verdict = judgeModelCheck(details, o);
  if (verdict.kind === 'passed') {
    if (thrown !== undefined) throw thrown;
    return;
  }
  /** @type {ModelCheckFailure<T>} */
  const failure =
    verdict.kind === 'incomplete'
      ? { ...verdict, details }
      : {
          kind: 'counterexample',
          details,
          failingRunNo: failedRuns.get(/** @type {[T]} */ (details.counterexample)[0]),
        };
  const text = o.report
    ? await o.report(failure)
    : failure.kind === 'incomplete'
      ? failure.message
      : `model-based E2E found a counterexample (seed=${details.seed}, path=${details.counterexamplePath})`;
  throw new Error(text);
}

/**
 * 環境変数の整数 (無い・空なら undefined)。整数でない値と `min` を下回る値は throw する。
 * @param {Record<string, string | undefined>} env
 * @param {string} name
 * @param {number} [min]
 * @returns {number | undefined}
 */
function envInt(env, name, min) {
  const raw = env[name];
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new Error(`${name} must be an integer (got ${JSON.stringify(raw)})`);
  if (min !== undefined && n < min) throw new Error(`${name} must be ${min} or more (got ${JSON.stringify(raw)})`);
  return n;
}

/**
 * model-based E2E の再実行の入口 (環境変数)。無い項目は undefined (spec の既定値を使う)。
 * - FC_SEED: fast-check のシード。0 や負数も正しいシードなので受け付ける
 * - FC_STEPS / FC_RUNS: 列の長さ (maxCommands) と本数 (numRuns)。1 以上だけ受け付ける (0 だと 1 手も打たない・
 *   1 本も流さないまま緑になる。#1075)
 * - FC_PATH / FC_REPLAY_PATH: fast-check の path と fc.commands の replayPath
 * - FC_NO_SHRINK=1: 縮約せず最初の失敗で止める (調査用)
 * @param {Record<string, string | undefined>} [env]
 */
export function modelEnv(env = process.env) {
  return {
    seed: envInt(env, 'FC_SEED'),
    steps: envInt(env, 'FC_STEPS', 1),
    runs: envInt(env, 'FC_RUNS', 1),
    path: env.FC_PATH || undefined,
    replayPath: env.FC_REPLAY_PATH || undefined,
    noShrink: env.FC_NO_SHRINK === '1',
  };
}
