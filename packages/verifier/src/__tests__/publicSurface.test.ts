/**
 * 公開入口 `@typedcode/verifier` に出すもの (#1123 受け入れ条件 5・#1254 受け入れ条件 6)。
 *
 * export を足すと赤になる (足すなら公開の契約を増やす判断として、ここの一覧と README を同じ PR で直す)。shared の記録側・UI・
 * 分析と、公式アプリの表示用の `legacy-view` の関数は出さない。公開の結果に仕様ごとの内訳 (`detail`) を入れない。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REGISTERED_SPEC_IDS } from '@typedcode/shared';
import * as verifier from '../index.js';
import { frozenOptions, loadLegacyProof, loadV1Proof } from './fixtures.js';
import { bytesOf, filesOf, honestProof, honestTab, proofJson, zipOf } from './submissions.js';

const PACKAGE_JSON = join(dirname(fileURLToPath(import.meta.url)), '../../package.json');

describe('the public entry of @typedcode/verifier', () => {
  it('exports exactly the decided values', () => {
    expect(Object.keys(verifier).sort()).toEqual([
      'REGISTERED_SPECS',
      'SubmissionReadError',
      'VERIFIER_RESULT_SCHEMA',
      'officialTrustSnapshot',
      'readSubmission',
      'verifyProof',
      'verifySubmission',
    ]);
  });

  it.each([
    'TypingProof',
    'Fingerprint',
    'runAnalysis',
    'verifyProofBySpec',
    'projectSpecResult',
    'verifyProofWithDetail',
    'verifySubmissionWithDetail',
    'readableEvents',
    'SubmissionContainer',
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

describe('the public result', () => {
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

describe('the public result of a submission', () => {
  /** object の中のキーをすべて集める */
  function keysOf(value: unknown, keys = new Set<string>()): Set<string> {
    if (typeof value !== 'object' || value === null) return keys;
    for (const [key, child] of Object.entries(value)) {
      if (!Array.isArray(value)) keys.add(key);
      keysOf(child, keys);
    }
    return keys;
  }

  const entries = {
    ...honestTab('a'),
    'b_proof.json': '{',
    'c_proof.json': proofJson(honestProof('c')),
    'screenshots/manifest.json': JSON.stringify([{ filename: 'a.webp', imageHash: 'a'.repeat(64) }]),
  };
  const options = frozenOptions({ mode: 'fast' });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('carries only the documented keys, and no per-spec detail at any depth', async () => {
    const result = await verifier.verifySubmission(await zipOf(entries), options);
    if (result.status !== 'readable') throw new Error('unexpected unreadable submission');
    const [matched, unreadable, missing] = result.files;

    expect(Object.keys(result).sort()).toEqual([
      'decision',
      'files',
      'orphanSources',
      'resultSchema',
      'screenshots',
      'status',
    ]);
    expect(Object.keys(matched!).sort()).toEqual(['decision', 'path', 'proof', 'source', 'status']);
    expect(Object.keys(unreadable!).sort()).toEqual(['code', 'decision', 'path', 'status']);
    expect([matched, missing].map((file) => 'source' in file! && Object.keys(file.source).sort())).toEqual([
      ['path', 'severity', 'status'],
      ['severity', 'status'],
    ]);
    expect(Object.keys((matched as verifier.ReadableFileResult).proof).sort()).toEqual(RESULT_KEYS);
    expect(Object.keys(result.screenshots).sort()).toEqual([
      'chainOnly',
      'missing',
      'status',
      'tampered',
      'total',
      'verified',
    ]);
    expect(keysOf(result)).not.toContain('detail');
  });

  it('carries only the status, the decision and the code when the submission cannot be read', async () => {
    const result = await verifier.verifySubmission(bytesOf('{'), options);

    expect(Object.keys(result).sort()).toEqual(['code', 'decision', 'resultSchema', 'status']);
  });

  it('copies no untrusted text of a proof except the paths of the submission', async () => {
    const proof = { ...honestProof('SECRET-name'), language: 'SECRET-language' };
    const manifest = JSON.stringify([{ filename: 'SECRET.webp', imageHash: 'SECRET-hash' }]);
    const files = filesOf({ 'a_proof.json': proofJson(proof), 'screenshots/manifest.json': manifest });

    const result = await verifier.verifySubmission(files, options);

    expect(result).toMatchObject({ files: [{ source: { status: 'missing-source' } }], screenshots: { missing: 1 } });
    expect(JSON.stringify(result)).not.toContain('SECRET');
  });

  it('is produced without calling fetch', async () => {
    const fetch = vi.fn(() => {
      throw new Error('network access is not allowed');
    });
    vi.stubGlobal('fetch', fetch);

    await verifier.verifySubmission(await zipOf(entries), options);

    expect(fetch).not.toHaveBeenCalled();
  });
});
