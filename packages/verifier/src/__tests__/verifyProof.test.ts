/**
 * `verifyProof` の結論 (#1123 受け入れ条件 1)。legacy 1.2.0 と typing-proof@2 の凍結 proof で、正直・改ざん・未対応の版・
 * 上限の超過・fast が、それぞれの `decision` と機械用の理由になることを固定する。
 */

import { describe, expect, it } from 'vitest';
import { verifyProof } from '../index.js';
import {
  FULL_VERIFY_TIMEOUT_MS,
  frozenOptions,
  loadLegacyProof,
  loadRetiredProof,
  loadV2Proof,
  type ProofJson,
} from './fixtures.js';

interface SpecCase {
  label: string;
  honest: () => ProofJson;
  /** 対応していない版を名乗らせる */
  unregistered: () => ProofJson;
  unregisteredCode: string;
  /** fast で検証した正直な proof の完全性と限定 (PoSW を持つのは legacy だけ) */
  fast: { integrity: 'partial' | 'proven'; limitations: string[] };
}

const CASES: SpecCase[] = [
  {
    label: 'legacy 1.2.0',
    honest: () => loadLegacyProof('casual-anchored'),
    unregistered: () => ({ ...loadLegacyProof('casual-anchored'), version: '9.9.9' }),
    unregisteredCode: 'version-not-registered',
    fast: { integrity: 'partial', limitations: ['legacy-spec-version-unbound', 'posw-not-recomputed'] },
  },
  {
    label: 'typing-proof@2',
    honest: () => loadV2Proof('session'),
    unregistered: () => ({ ...loadV2Proof('session'), specVersion: 3 }),
    unregisteredCode: 'kind-not-registered',
    fast: { integrity: 'proven', limitations: [] },
  },
];

describe.each(CASES)('verifyProof on a $label proof', ({ honest, unregistered, unregisteredCode, fast }) => {
  it(
    'accepts the honest proof with no reasons and proven integrity in full mode',
    async () => {
      const result = await verifyProof(honest(), frozenOptions({ mode: 'full' }));

      expect([result.decision, result.reasons, result.integrity]).toEqual(['accepted', [], 'proven']);
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it('keeps the honest proof accepted in fast mode, partial only when a PoSW was not recomputed', async () => {
    const result = await verifyProof(honest(), frozenOptions({ mode: 'fast' }));

    expect([result.decision, result.reasons, result.integrity]).toEqual(['accepted', [], fast.integrity]);
    expect(result.limitations).toEqual(fast.limitations);
  });

  it('rejects a proof whose content was changed, naming the failed check and its code', async () => {
    const proof = honest();
    proof.content = `${proof.content as string}x`;
    const result = await verifyProof(proof, frozenOptions({ mode: 'fast' }));

    expect(result.decision).toBe('rejected');
    expect(result.reasons).toContainEqual({
      source: 'check',
      check: 'content',
      status: 'fail',
      code: 'content-mismatch',
    });
  });

  it('rejects a proof whose event was changed, naming the broken chain', async () => {
    const proof = honest();
    proof.proof.events[3] = { ...proof.proof.events[3], timestamp: (proof.proof.events[3]!.timestamp as number) + 1 };
    const result = await verifyProof(proof, frozenOptions({ mode: 'fast' }));

    expect(result.decision).toBe('rejected');
    expect(result.reasons).toContainEqual({
      source: 'check',
      check: 'chain',
      status: 'fail',
      code: 'hash-mismatch',
    });
  });

  it('answers an unregistered version as unsupported with the support code, without checking it', async () => {
    const result = await verifyProof(unregistered(), frozenOptions({ mode: 'fast' }));

    expect([result.decision, result.reasons, result.integrity]).toEqual([
      'unsupported',
      [{ source: 'support', code: unregisteredCode }],
      'not-evaluated',
    ]);
  });

  it('answers a proof over limits.maxEvents as not evaluated, which is neither a failure nor unsupported', async () => {
    const result = await verifyProof(honest(), frozenOptions({ mode: 'fast', limits: { maxEvents: 1 } }));

    expect([result.decision, result.reasons, result.support.status, result.integrity]).toEqual([
      'not-evaluated',
      [{ source: 'not-evaluated', code: 'max-events-exceeded' }],
      'supported',
      'not-evaluated',
    ]);
  });

  it('rejects a proof whose spec is not in policy.acceptedSpecs, as an acceptance violation', async () => {
    const result = await verifyProof(honest(), frozenOptions({ mode: 'fast', policy: { acceptedSpecs: [] } }));

    expect([result.decision, result.reasons, result.integrity]).toEqual([
      'rejected',
      [{ source: 'acceptance', code: 'spec-not-accepted' }],
      fast.integrity,
    ]);
  });
});

describe('verifyProof on a proof of the retired typing-proof@1 (#1403)', () => {
  it.each(['casual', 'session', 'exam'] as const)(
    'answers the frozen %s proof as unsupported, never as broken or tampered',
    async (name) => {
      const result = await verifyProof(loadRetiredProof(name), frozenOptions({ mode: 'fast' }));

      expect([result.decision, result.reasons, result.integrity]).toEqual([
        'unsupported',
        [{ source: 'support', code: 'kind-not-registered' }],
        'not-evaluated',
      ]);
    }
  );
});

describe('verifyProof under an acceptance policy', () => {
  it('rejects a proof without signed checkpoints with each violation, keeping the count of unsigned tail events', async () => {
    const policy = { requireSignedCheckpoints: true, requireTerminalAnchor: true } as const;
    const result = await verifyProof(loadV2Proof('casual'), frozenOptions({ mode: 'fast', policy }));

    expect(result.reasons).toEqual([
      { source: 'acceptance', code: 'signed-checkpoints-missing' },
      { source: 'acceptance', code: 'terminal-anchor-missing' },
    ]);
    expect(result.acceptance.violations.map(({ code, unsignedTailEvents }) => [code, unsignedTailEvents])).toEqual([
      ['signed-checkpoints-missing', undefined],
      ['terminal-anchor-missing', 31],
    ]);
    expect(result.acceptance.applied).toMatchObject({ ...policy, requireRootAnchor: false });
  });
});

describe('verifyProof on input that is not a proof', () => {
  it.each([
    ['null', null, 'not-an-object'],
    ['an array', [], 'not-an-object'],
    ['an object without a version', {}, 'version-missing'],
  ])('answers %s as unsupported', async (_label, input, code) => {
    const result = await verifyProof(input, frozenOptions());

    expect([result.decision, result.reasons]).toEqual(['unsupported', [{ source: 'support', code }]]);
  });
});

describe('verifyProof copies the evaluation inputs into the result', () => {
  it('records the evaluation time, the mode and the trust label it was given', async () => {
    const result = await verifyProof(loadV2Proof('casual'), frozenOptions({ mode: 'fast' }));

    expect(result.evaluation).toEqual({ time: '2026-12-31T00:00:00.000Z', mode: 'fast' });
    expect(result.trust.snapshot.label).toBe('frozen-fixtures');
    expect(result.resultSchema).toBe(1);
  });

  it('defaults to full mode', async () => {
    const result = await verifyProof(loadV2Proof('casual'), frozenOptions());

    expect(result.evaluation.mode).toBe('full');
  });

  it('reports the progress of every event', async () => {
    const proof = loadV2Proof('casual');
    const seen: number[] = [];
    await verifyProof(proof, frozenOptions({ mode: 'fast', onProgress: (current) => seen.push(current) }));

    expect(Math.max(...seen)).toBe(proof.proof.events.length);
  });

  it('rejects with the abort reason instead of returning a result when the signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort(new Error('stop'));

    await expect(
      verifyProof(loadV2Proof('casual'), frozenOptions({ mode: 'fast', signal: controller.signal }))
    ).rejects.toThrow('stop');
  });
});
