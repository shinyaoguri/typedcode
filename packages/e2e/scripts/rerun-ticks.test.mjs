/**
 * rerun-ticks.mjs のテスト (#1004)。停止してすぐ再実行したときの出力の判定が、新しい run の出力の遅れを待ち、
 * 出力なし・古い ID・新旧の混在を落とすことを、観測の列だけで確かめる (E2E の負の対照)。
 *
 * 実行: `node --test packages/e2e/scripts/rerun-ticks.test.mjs` (CI は deploy.yml の check job が回す)。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatRerunSamples, judgeRerunTicks, parseTickIds } from './rerun-ticks.mjs';

const OLD = 'old111';
const NEW = 'new222';
const OPTIONS = { firstId: OLD, settleMs: 500, capMs: 10_000 };

/** `fromMs` から `toMs` まで 100 ms ごとの観測 (どれも同じ ids・running) */
function samplesOf(ids, fromMs, toMs, state = 'running') {
  const samples = [];
  for (let t = fromMs; t <= toMs; t += 100) samples.push({ atMs: t, ids, state, run: 2 });
  return samples;
}

test('a new run whose first tick shows up well after 600 ms passes once its id has stayed alone for the settle window', () => {
  const samples = [...samplesOf([], 0, 1_400), ...samplesOf([NEW], 1_500, 2_000)];
  assert.deepEqual(judgeRerunTicks(samples, OPTIONS), { kind: 'pass', newId: NEW, firstNewAtMs: 1_500 });
});

test('a new id is not accepted before the settle window has passed', () => {
  const samples = [...samplesOf([], 0, 300), ...samplesOf([NEW], 400, 800)];
  assert.equal(judgeRerunTicks(samples, OPTIONS).kind, 'wait');
});

test('no output at all is reported as no-output once the cap has passed, and waited on before it', () => {
  assert.equal(judgeRerunTicks(samplesOf([], 0, 9_900), OPTIONS).kind, 'wait');
  assert.equal(judgeRerunTicks(samplesOf([], 0, 10_000), OPTIONS).kind, 'no-output');
});

test('only the old id on screen is reported as old-only as soon as it is seen', () => {
  const samples = [...samplesOf([], 0, 200), ...samplesOf([OLD], 300, 300)];
  assert.equal(judgeRerunTicks(samples, OPTIONS).kind, 'old-only');
});

test('old and new ids on screen together are reported as mixed', () => {
  const samples = [...samplesOf([], 0, 200), ...samplesOf([OLD, NEW], 300, 300)];
  assert.equal(judgeRerunTicks(samples, OPTIONS).kind, 'mixed');
  assert.equal(judgeRerunTicks(samplesOf([NEW, OLD], 0, 0), OPTIONS).kind, 'mixed');
});

test('old output that appears after the new id was briefly seen alone is reported as old-after-new', () => {
  const samples = [...samplesOf([NEW], 0, 200), ...samplesOf([NEW, OLD], 300, 300)];
  assert.equal(judgeRerunTicks(samples, OPTIONS).kind, 'old-after-new');
});

test('two different ids that are both not the first run id are reported as several-new', () => {
  const samples = [...samplesOf([NEW], 0, 100), ...samplesOf([NEW, 'zzz999'], 200, 200)];
  assert.equal(judgeRerunTicks(samples, OPTIONS).kind, 'several-new');
});

test('a run that stops being running before the new id has settled is reported as not-running', () => {
  assert.equal(judgeRerunTicks(samplesOf([], 0, 300, 'idle'), OPTIONS).kind, 'not-running');
  const samples = [...samplesOf([NEW], 0, 200), ...samplesOf([NEW], 300, 300, 'idle')];
  assert.equal(judgeRerunTicks(samples, OPTIONS).kind, 'not-running');
});

test('tick ids are read from terminal text in order of first appearance without duplicates', () => {
  const text = '$ Running JavaScript (main.js)...\ntick abc123\ntick abc123\ntick 0z9y8x\n[System] execution aborted';
  assert.deepEqual(parseTickIds(text), ['abc123', '0z9y8x']);
  assert.deepEqual(parseTickIds('tick abc\ntick abcdefg'), []);
});

test('the failure report lists each observed id set together with the run state', () => {
  const samples = [...samplesOf([], 0, 200), ...samplesOf([NEW], 300, 400), ...samplesOf([NEW, OLD], 500, 500)];
  assert.equal(
    formatRerunSamples(samples),
    `0ms run=2 state=running ids=[] → 300ms run=2 state=running ids=[${NEW}] → 500ms run=2 state=running ids=[${NEW},${OLD}]`
  );
});
