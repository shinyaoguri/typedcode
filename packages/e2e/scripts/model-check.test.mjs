/**
 * model-check.mjs のテスト (#1075)。ブラウザの代わりに検査用のドライバ (1 列を流す処理) を注入し、fast-check の
 * 時間の上限で途中まで流して打ち切られた検査を完走と区別して落とすこと、縮約の途中で打ち切られても反例と
 * 再実行の情報 (seed・path) と反例の列の番号を失わないこと、再実行の入口 (環境変数) の読み取りを確かめる。
 *
 * 実行: `node --test packages/e2e/scripts/model-check.test.mjs` (CI は deploy.yml の check job が回す)。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { modelEnv, runModelCheck } from './model-check.mjs';

const SEED = 1075;

/**
 * 検査用のドライバ。`plan(runNo, value)` が列ごとの振る舞い (`'pass'` / `'fail'` / 待ってから決める
 * `{ waitMs, outcome }` / `afterRuns` まで終わらない `'hang'`) を決める。`afterRuns` は走っている列を止めて落とす
 * (runner.ts がブラウザのコンテキストを閉じると、走っている列がそこで落ちるのに当たる)。
 * @param {(runNo: number, value: unknown) => 'pass' | 'fail' | 'hang' | { waitMs: number, outcome: 'pass' | 'fail' }} plan
 */
function fakeDriver(plan) {
  /** @type {Map<number, unknown>} 列の番号 → 流した値 */
  const values = new Map();
  /** @type {Set<number>} afterRuns で止められた列 */
  const stopped = new Set();
  /** @type {Map<number, () => void>} 待っている列を止める関数 */
  const waiting = new Map();
  /** @type {Promise<unknown>[]} */
  const settled = [];

  const wait = (runNo, ms) =>
    new Promise((resolve, reject) => {
      const timer = ms === Number.POSITIVE_INFINITY ? undefined : setTimeout(done, ms);
      function done() {
        waiting.delete(runNo);
        resolve();
      }
      waiting.set(runNo, () => {
        clearTimeout(timer);
        waiting.delete(runNo);
        stopped.add(runNo);
        reject(new Error(`run #${runNo} stopped: context closed`));
      });
    });

  return {
    values,
    stopped,
    /** @param {unknown} value @param {number} runNo */
    runSequence(value, runNo) {
      values.set(runNo, value);
      const step = plan(runNo, value);
      const run = (async () => {
        let outcome = step;
        if (step === 'hang') await wait(runNo, Number.POSITIVE_INFINITY);
        if (typeof step === 'object') {
          await wait(runNo, step.waitMs);
          outcome = step.outcome;
        }
        if (outcome === 'fail') throw new Error(`run #${runNo} failed on ${JSON.stringify(value)}`);
      })();
      settled.push(run.catch(() => {}));
      return run;
    },
    async afterRuns() {
      for (const stop of [...waiting.values()]) stop();
      await Promise.all(settled);
    },
  };
}

/** Issue の再現: 3 本のうち 1 本目は即時に終わり、2 本目は 100 ms 待ってから通る */
const secondRunTakes100ms = () => fakeDriver((runNo) => (runNo === 2 ? { waitMs: 100, outcome: 'pass' } : 'pass'));

test('a check cut off by the time limit before the planned runs, with no counterexample, fails naming the completed and planned runs and the seed', async () => {
  const driver = secondRunTakes100ms();
  await assert.rejects(
    runModelCheck({ arbitrary: fc.nat(), ...driver, seed: SEED, runs: 3, timeLimitMs: 40, shrink: true }),
    (e) => {
      assert.match(e.message, /1 of 3 run\(s\) completed/);
      assert.match(e.message, new RegExp(`seed=${SEED}\\b`));
      return true;
    }
  );
});

test('the same runs finishing every planned run within the time limit pass', async () => {
  const driver = secondRunTakes100ms();
  await runModelCheck({ arbitrary: fc.nat(), ...driver, seed: SEED, runs: 3, timeLimitMs: 10_000, shrink: true });
  assert.deepEqual([...driver.values.keys()], [1, 2, 3]);
});

test('a time limit reached before the first run finishes is reported as incomplete, not as a counterexample', async () => {
  const driver = fakeDriver(() => 'hang');
  /** @type {import('./model-check.mjs').ModelCheckFailure<number>[]} */
  const reported = [];
  await assert.rejects(
    runModelCheck({
      arbitrary: fc.nat(),
      ...driver,
      seed: SEED,
      runs: 1,
      timeLimitMs: 40,
      shrink: true,
      report: async (failure) => {
        reported.push(failure);
        return 'reported';
      },
    }),
    /reported/
  );
  assert.equal(reported.length, 1);
  assert.equal(reported[0].kind, 'incomplete');
  assert.match(reported[0].message, /0 of 1 run\(s\) completed/);
});

/**
 * 縮約の途中で打ち切る: 10 を超える値で落ちる。最初に落ちた列の後、縮約の候補を 4 本は即時に流し、
 * 5 本目は afterRuns まで終わらない (= 上限に掛かったときに走っている列)。その列は fast-check が結果を捨てた後、
 * afterRuns で止められて落ちる。
 */
async function shrinkCutOffByTheTimeLimit() {
  let firstFailure;
  const driver = fakeDriver((runNo, value) => {
    if (firstFailure !== undefined && runNo === firstFailure + 5) return 'hang';
    if (value <= 10) return 'pass';
    firstFailure ??= runNo;
    return 'fail';
  });
  /** @type {import('./model-check.mjs').ModelCheckFailure<number> | undefined} */
  let failure;
  await assert.rejects(
    runModelCheck({
      arbitrary: fc.integer({ min: 0, max: 1000 }),
      ...driver,
      seed: SEED,
      runs: 100,
      timeLimitMs: 200,
      shrink: true,
      report: async (f) => {
        failure = f;
        return 'reported';
      },
    }),
    /reported/
  );
  assert.ok(failure, 'the failure is reported');
  return { driver, failure, cutOffRun: firstFailure + 5 };
}

test('a counterexample whose shrinking is cut off by the time limit is reported as a counterexample with its seed and path', async () => {
  const { failure } = await shrinkCutOffByTheTimeLimit();
  assert.equal(failure.kind, 'counterexample');
  assert.equal(failure.details.interrupted, true);
  assert.equal(failure.details.seed, SEED);
  assert.ok(failure.details.counterexample[0] > 10);
  assert.ok(failure.details.numShrinks >= 1, 'shrinking made progress before the cut-off');
});

test('the reported run of an interrupted shrink is the run of the counterexample, not the cut-off run that failed afterwards', async () => {
  const { driver, failure, cutOffRun } = await shrinkCutOffByTheTimeLimit();
  assert.deepEqual(
    [...driver.stopped],
    [cutOffRun],
    'the run cut off by the time limit failed once afterRuns stopped it'
  );
  assert.notEqual(failure.failingRunNo, cutOffRun);
  assert.equal(driver.values.get(failure.failingRunNo), failure.details.counterexample[0]);
});

test('the seed and path of an interrupted shrink replay the same counterexample', async () => {
  const { failure } = await shrinkCutOffByTheTimeLimit();
  const counterexample = failure.details.counterexample[0];
  const replay = fakeDriver((_runNo, value) => (value <= 10 ? 'pass' : 'fail'));
  /** @type {import('./model-check.mjs').ModelCheckFailure<number> | undefined} */
  let replayed;
  await assert.rejects(
    runModelCheck({
      arbitrary: fc.integer({ min: 0, max: 1000 }),
      ...replay,
      seed: failure.details.seed,
      path: failure.details.counterexamplePath,
      runs: 100,
      timeLimitMs: 10_000,
      shrink: false,
      report: async (f) => {
        replayed = f;
        return 'replayed';
      },
    }),
    /replayed/
  );
  assert.equal(replayed?.kind, 'counterexample');
  assert.equal(replay.values.get(1), counterexample, 'the first replayed run is the counterexample');
  assert.equal(replayed.details.counterexample[0], counterexample);
});

test('FC_RUNS and FC_STEPS reject zero and negative counts', () => {
  for (const name of ['FC_RUNS', 'FC_STEPS']) {
    for (const raw of ['0', '-1', '-0']) {
      assert.throws(() => modelEnv({ [name]: raw }), new RegExp(`${name} must be 1 or more`), `${name}=${raw}`);
    }
  }
  assert.deepEqual([modelEnv({ FC_RUNS: '1' }).runs, modelEnv({ FC_STEPS: '40' }).steps], [1, 40]);
});

test('FC_SEED accepts zero and negative integers', () => {
  assert.equal(modelEnv({ FC_SEED: '0' }).seed, 0);
  assert.equal(modelEnv({ FC_SEED: '-617230' }).seed, -617_230);
});

test('an unset or empty variable reads as undefined and a non-integer is rejected', () => {
  const unset = modelEnv({ FC_SEED: '', FC_RUNS: '', FC_PATH: '' });
  assert.deepEqual([unset.seed, unset.steps, unset.runs, unset.path], [undefined, undefined, undefined, undefined]);
  for (const name of ['FC_SEED', 'FC_RUNS', 'FC_STEPS']) {
    assert.throws(() => modelEnv({ [name]: '1.5' }), new RegExp(`${name} must be an integer`));
  }
});
