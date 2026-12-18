/**
 * 公開入口 `@typedcode/verifier` に出すもの (#1123 受け入れ条件 5)。
 *
 * export を足すと赤になる (足すなら公開の契約を増やす判断として、ここの一覧と README を同じ PR で直す)。shared の記録側・UI・
 * 分析と、公式アプリの表示用の `legacy-view` の関数は出さない。公開の結果に仕様ごとの内訳 (`detail`) を入れない。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { REGISTERED_SPEC_IDS } from '@typedcode/shared';
import * as verifier from '../index.js';
import { frozenOptions, loadLegacyProof, loadV1Proof } from './fixtures.js';

const PACKAGE_JSON = join(dirname(fileURLToPath(import.meta.url)), '../../package.json');

describe('the public entry of @typedcode/verifier', () => {
  it('exports exactly the decided values', () => {
    expect(Object.keys(verifier).sort()).toEqual([
      'REGISTERED_SPECS',
      'VERIFIER_RESULT_SCHEMA',
      'officialTrustSnapshot',
      'verifyProof',
    ]);
  });

  it.each([
    'TypingProof',
    'Fingerprint',
    'runAnalysis',
    'verifyProofBySpec',
    'projectSpecResult',
    'verifyProofWithDetail',
    'readableEvents',
  ])('does not export %s', (name) => {
    expect(Object.keys(verifier)).not.toContain(name);
  });

  it('pins the result schema to 1 and lists the registered specs of shared', () => {
    expect([verifier.VERIFIER_RESULT_SCHEMA, verifier.REGISTERED_SPECS]).toEqual([1, [...REGISTERED_SPEC_IDS]]);
  });

  it('declares only the public entry and the legacy-view entry in package.json exports', () => {
    const pkg = JSON.parse(readFileSync(PACKAGE_JSON, 'utf-8')) as { exports: Record<string, string> };

    expect(Object.keys(pkg.exports)).toEqual(['.', './legacy-view']);
  });
});

describe('the public result', () => {
  const RESULT_KEYS = [
    'acceptance',
    'checks',
    'decision',
    'evaluation',
    'integrity',
    'limitations',
    'reasons',
    'resultSchema',
    'support',
    'trust',
  ];

  it.each([
    ['a legacy 1.2.0 proof', () => loadLegacyProof('exam-v1')],
    ['a typing-proof@1 proof', () => loadV1Proof('session')],
  ])('carries no per-spec detail for %s, only the documented axes', async (_label, load) => {
    const result = await verifier.verifyProof(load(), frozenOptions({ mode: 'fast' }));

    expect('detail' in result).toBe(false);
    expect(Object.keys(result).sort()).toEqual(RESULT_KEYS);
  });

  it('adds only notEvaluated to the documented axes for a proof over the limits', async () => {
    const result = await verifier.verifyProof(
      loadV1Proof('session'),
      frozenOptions({ mode: 'fast', limits: { maxEvents: 0 } })
    );

    expect(Object.keys(result).sort()).toEqual([...RESULT_KEYS, 'notEvaluated'].sort());
  });
});
