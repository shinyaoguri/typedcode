/**
 * PoSW の検査の結果を表示する区分に分ける `summarizePoswCheck` のテスト (#1185)。
 *
 * 凍結 proof とその書き換えを `verifyProofBySpec` で検証した結果を渡す。区分の材料は検証器の結果だけなので、
 * 検証器が返す検査の状態が変われば、ここも一緒に落ちる。
 */

import { describe, expect, it } from 'vitest';
import {
  POSW_ITERATIONS,
  summarizePoswCheck,
  typingProofV1,
  verifyProofBySpec,
  type PoswCheckSummary,
  type ProofFile,
  type SpecVerificationContext,
} from '../index.js';
import { frozenContext, loadFrozenFixture, loadFrozenProof } from './fixtures/frozenProofFixtures.js';

const casualV1 = (): ProofFile => loadFrozenFixture<ProofFile>('typing-proof-1/casual.proof.json');
const casualV2 = (): ProofFile => loadFrozenFixture<ProofFile>('typing-proof-2/casual.proof.json');

/** 最初のイベントの PoSW だけを書き換えたコピー */
function withFirstPosw(proof: ProofFile, overrides: Partial<{ iterations: number; intermediateHash: string }>) {
  Object.assign(proof.proof.events[0]!.posw, overrides);
  return proof;
}

async function summarize(
  proof: unknown,
  overrides: Partial<SpecVerificationContext> = {}
): Promise<PoswCheckSummary | null> {
  return summarizePoswCheck(await verifyProofBySpec(proof, frozenContext({ mode: 'full', ...overrides })));
}

const V1_ITERATIONS = typingProofV1.POSW_ITERATIONS_V1;
const MISMATCH = { intermediateHash: '0'.repeat(64) };

describe('the summary of the PoSW check (#1185)', () => {
  it('passes only when every PoSW was recomputed and matched', async () => {
    expect(await summarize(casualV1())).toEqual({ status: 'pass', specIterations: V1_ITERATIONS });
  });

  it('fails when a recomputed PoSW does not match', async () => {
    expect(await summarize(withFirstPosw(casualV1(), MISMATCH))).toEqual({
      status: 'fail',
      specIterations: V1_ITERATIONS,
    });
  });

  it('is not reached in full mode when an earlier check stopped the recomputation', async () => {
    expect((await summarize(withFirstPosw(casualV1(), { iterations: 999 })))?.status).toBe('not-reached');
  });

  it('is skipped in fast mode, whether or not the chain is valid', async () => {
    const summaries = [casualV1(), withFirstPosw(casualV1(), { iterations: 999 })].map((proof) =>
      summarize(proof, { mode: 'fast' })
    );
    expect((await Promise.all(summaries)).map((summary) => summary?.status)).toEqual(['skipped', 'skipped']);
  });

  it.each(['full', 'fast'] as const)('does not apply in %s mode to a spec without PoSW', async (mode) => {
    expect(await summarize(casualV2(), { mode })).toEqual({ status: 'not-applicable', specIterations: null });
  });

  it('gives the iteration count of the spec, not the one an event declares', async () => {
    const declared999 = [casualV1(), loadFrozenProof('casual-anchored')].map((proof) =>
      summarize(withFirstPosw(proof, { iterations: 999 }))
    );
    expect((await Promise.all(declared999)).map((summary) => summary?.specIterations)).toEqual([
      V1_ITERATIONS,
      POSW_ITERATIONS,
    ]);
  });

  it.each([
    ['an unsupported spec version', { ...casualV1(), specVersion: 3 }, {}],
    ['a broken structure', { ...casualV1(), proof: { events: 'broken' } }, {}],
    ['a proof over the event limit', casualV1(), { limits: { maxEvents: 1 } }],
  ])('says nothing for %s, because no check was run', async (_label, proof, overrides) => {
    expect(await summarize(proof, overrides)).toBeNull();
  });
});
