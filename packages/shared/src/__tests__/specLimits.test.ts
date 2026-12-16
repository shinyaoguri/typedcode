/**
 * 仕様別の入口のイベント数の上限 (#1060 受け入れ条件 4・5)。
 *
 * - 上限を 1 件でも超えたら検証器を呼ばず、`integrity: 'not-evaluated'` と `notEvaluated.code` を返す。`support` は実際の識別の
 *   結果のままで、「失敗」にも「未対応」にも「構造不正」にもしない
 * - ちょうど上限なら検証する。既定の上限は無い
 * - 結果を読む写し (`projectSpecResult`・`projectExamBinding`) も、改ざんや未対応として説明しない
 */

import { describe, expect, it, vi } from 'vitest';
import {
  projectExamBinding,
  projectSpecResult,
  verifyProofBySpec,
  type ProofFile,
  type SpecVerificationContext,
} from '../index.js';
import {
  frozenContext,
  loadFrozenExamPackage,
  loadFrozenFixture,
  loadFrozenProof,
} from './fixtures/frozenProofFixtures.js';

const PROOFS: Array<{ spec: string; load: () => ProofFile }> = [
  { spec: 'legacy-typing-proof@1.2.0', load: () => loadFrozenProof('casual-anchored') },
  { spec: 'typing-proof@1', load: () => loadFrozenFixture<ProofFile>('typing-proof-1/casual.proof.json') },
];

const fast = (overrides: Partial<SpecVerificationContext> = {}): SpecVerificationContext =>
  frozenContext({ mode: 'fast', ...overrides });

describe.each(PROOFS)('verifyProofBySpec with limits.maxEvents on a $spec proof', ({ spec, load }) => {
  const proof = load();
  const eventCount = proof.proof.events.length;

  it('does not evaluate a proof with one event more than the limit, and says why apart from support', async () => {
    const result = await verifyProofBySpec(proof, fast({ limits: { maxEvents: eventCount - 1 } }));
    expect({
      integrity: result.integrity,
      notEvaluated: result.notEvaluated,
      support: [result.support.status, result.support.spec, result.support.code],
    }).toEqual({
      integrity: 'not-evaluated',
      notEvaluated: { code: 'max-events-exceeded' },
      support: ['supported', spec, undefined],
    });
  });

  it('runs no check and gives no detail when the limit is exceeded', async () => {
    const onProgress = vi.fn();
    const result = await verifyProofBySpec(proof, fast({ limits: { maxEvents: eventCount - 1 }, onProgress }));
    expect({
      statuses: new Set(Object.values(result.checks).map((check) => check.status)),
      detail: result.detail,
      progress: onProgress.mock.calls.length,
    }).toEqual({ statuses: new Set(['not-checked']), detail: undefined, progress: 0 });
  });

  it('does not evaluate the acceptance policy when the limit is exceeded', async () => {
    const context = fast({ limits: { maxEvents: 0 }, policy: { requireRootAnchor: true, acceptedSpecs: [] } });
    const { acceptance } = await verifyProofBySpec(proof, context);
    expect({ evaluated: acceptance.evaluated, violations: acceptance.violations }).toEqual({
      evaluated: false,
      violations: [],
    });
  });

  it('verifies a proof with exactly the limit as if there were no limit', async () => {
    const limited = await verifyProofBySpec(proof, fast({ limits: { maxEvents: eventCount } }));
    expect(limited).toStrictEqual(await verifyProofBySpec(proof, fast()));
  });

  it('adds no notEvaluated key to a result when no limit is given', async () => {
    expect(await verifyProofBySpec(proof, fast())).not.toHaveProperty('notEvaluated');
  });

  it('is projected as not evaluated, without calling it tampered or unsupported', async () => {
    const result = await verifyProofBySpec(proof, fast({ limits: { maxEvents: eventCount - 1 } }));
    const projection = projectSpecResult({ proof, events: proof.proof.events, spec: result });
    expect({
      valid: projection.result.valid,
      notEvaluated: projection.notEvaluated,
      anchored: projection.result.signedCheckpoints?.anchored,
      errorMessage: projection.result.errorMessage,
    }).toEqual({
      valid: false,
      notEvaluated: { code: 'max-events-exceeded' },
      anchored: false,
      errorMessage: 'The proof has more events than the limit set for this verification, so nothing was checked',
    });
  });
});

describe('verifyProofBySpec limits on inputs no verifier reads', () => {
  it.each([
    { label: 'an unsupported version', version: '2.0.0', status: 'unsupported' },
    { label: 'a malformed version', version: 'abc', status: 'malformed' },
  ])('keeps reporting $label through support, not through the limit', async ({ version, status }) => {
    const input = { ...loadFrozenProof('casual-anchored'), version };
    const result = await verifyProofBySpec(input, fast({ limits: { maxEvents: 0 } }));
    expect([result.support.status, 'notEvaluated' in result]).toEqual([status, false]);
  });
});

describe('verifyProofBySpec limits validation', () => {
  const proof = loadFrozenProof('casual-anchored');

  it.each([
    ['a negative number', -1],
    ['NaN', Number.NaN],
    ['a fraction', 1.5],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a string', '10'],
    ['null', null],
  ])('throws a TypeError when maxEvents is %s', async (_label, maxEvents) => {
    const verification = verifyProofBySpec(proof, fast({ limits: { maxEvents: maxEvents as number } }));
    await expect(verification).rejects.toThrow(
      new TypeError('verifyProofBySpec: context.limits.maxEvents must be a non-negative integer')
    );
  });

  it.each([
    ['null', null],
    ['a bare number', 100],
  ])('throws a TypeError instead of verifying without a limit when limits is %s', async (_label, limits) => {
    const context = fast({ limits: limits as unknown as SpecVerificationContext['limits'] });
    await expect(verifyProofBySpec(proof, context)).rejects.toThrow(
      new TypeError('verifyProofBySpec: context.limits must be an object')
    );
  });

  it('treats an empty limits object as no limit', async () => {
    const result = await verifyProofBySpec(proof, fast({ limits: {} }));
    expect(result.integrity).toBe('partial');
  });
});

describe('projectExamBinding on a proof over the event limit', () => {
  it.each([
    {
      spec: 'legacy-typing-proof@1.2.0',
      load: () => loadFrozenProof('exam-v2'),
      examPackage: () => loadFrozenExamPackage('exam-v2'),
    },
    {
      spec: 'typing-proof@1',
      load: () => loadFrozenFixture<ProofFile>('typing-proof-1/exam.proof.json'),
      examPackage: () => loadFrozenFixture<unknown>('typing-proof-1/exam.package.json'),
    },
  ])('says nothing about the binding of a $spec proof instead of reporting it as failed', async (fixture) => {
    const proof = fixture.load();
    const examPackage = fixture.examPackage();
    const spec = await verifyProofBySpec(proof, fast({ examPackage, limits: { maxEvents: 1 } }));
    expect(projectExamBinding({ proof, spec, examPackage })).toBeUndefined();
  });
});
