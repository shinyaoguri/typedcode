/**
 * proof-verdicts.mjs のテスト (#1076)。ZIP 内の proof と verify-cli の判定の照合が、判定の欠落・同じ proof への
 * 重複・ZIP に無い名前・無効の判定を落とし、全件がちょうど 1 回ずつ有効なときだけ通すことを、配列だけで確かめる
 * (`multi-tab-export.spec.ts` の負の対照)。
 *
 * 実行: `node --test packages/e2e/scripts/proof-verdicts.test.mjs` (CI は deploy.yml の check job が回す)。
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareProofVerdicts } from './proof-verdicts.mjs';

const FIRST = 'Untitled-1_proof.json';
const SECOND = 'Untitled-2_proof.json';
const ZIP = [FIRST, SECOND];
const NONE = { missing: [], unexpected: [], failed: [] };

/** 有効な判定 1 件 */
function ok(filename) {
  return { filename, valid: true, failedCheck: null };
}

test('every proof in the ZIP verified exactly once and valid leaves nothing to report', () => {
  assert.deepEqual(compareProofVerdicts(ZIP, [ok(FIRST), ok(SECOND)]), NONE);
});

test('the order of the verdicts does not matter', () => {
  assert.deepEqual(compareProofVerdicts(ZIP, [ok(SECOND), ok(FIRST)]), NONE);
});

test('a proof the CLI returned no verdict for is reported as missing', () => {
  assert.deepEqual(compareProofVerdicts(ZIP, [ok(FIRST)]), { ...NONE, missing: [SECOND] });
});

test('a second verdict for the same proof does not stand in for the proof it displaced', () => {
  assert.deepEqual(compareProofVerdicts(ZIP, [ok(FIRST), ok(FIRST)]), {
    ...NONE,
    missing: [SECOND],
    unexpected: [FIRST],
  });
});

test('an extra verdict for a proof that was already verified is reported as unexpected', () => {
  assert.deepEqual(compareProofVerdicts(ZIP, [ok(FIRST), ok(SECOND), ok(SECOND)]), { ...NONE, unexpected: [SECOND] });
});

test('a verdict whose filename is not a proof in the ZIP is reported as unexpected', () => {
  assert.deepEqual(compareProofVerdicts(ZIP, [ok(FIRST), ok(SECOND), ok('other.zip')]), {
    ...NONE,
    unexpected: ['other.zip'],
  });
});

test('a verdict marked invalid is reported as failed on its own, without relying on a named failed check', () => {
  const verdicts = [ok(FIRST), { filename: SECOND, valid: false, failedCheck: null }];
  assert.deepEqual(compareProofVerdicts(ZIP, verdicts), { ...NONE, failed: [SECOND] });
});

test('a verdict that names a failed check is reported as failed even if it claims to be valid', () => {
  const verdicts = [ok(FIRST), { filename: SECOND, valid: true, failedCheck: 'policy' }];
  assert.deepEqual(compareProofVerdicts(ZIP, verdicts), { ...NONE, failed: [SECOND] });
});
