/**
 * 連結の検査が止まった位置 (`chainBrokenAt`。#1441)。shared が位置を返すのは legacy だけなので、通ったイベントの数から出す。
 *
 * 凍結 proof のイベントを書き換えて、書き換えたイベントの番号と一致することを、proof の版ごとに見る。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { ProofFile, VerificationMode } from '../../types.js';
import { runProofVerification } from '../proofVerification.js';

const FROZEN = join(dirname(fileURLToPath(import.meta.url)), '../../../../shared/src/__tests__/fixtures/frozen-proofs');
const load = (path: string): ProofFile => JSON.parse(readFileSync(join(FROZEN, path), 'utf-8')) as ProofFile;
const verify = (proof: ProofFile, mode: VerificationMode = 'fast') =>
  runProofVerification(proof, { mode, evaluationTime: '2026-12-26T00:00:00.000Z' });

const PROOFS = [
  ['legacy 1.2.0', 'casual-anchored.proof.json'],
  ['typing-proof@2', 'typing-proof-2/casual.proof.json'],
] as const;

/** `index` 番目のイベントの入力を書き換える (ハッシュは直さない) */
function rewriteEvent(proof: ProofFile, index: number): ProofFile {
  const event = proof.proof!.events[index]!;
  event.timestamp += 0.5;
  return proof;
}

describe('chainBrokenAt', () => {
  it.each(PROOFS)('is absent for an untouched %s proof', async (_spec, path) => {
    const result = await verify(load(path));

    expect(result.chainValid).toBe(true);
    expect(result.chainBrokenAt).toBeUndefined();
  });

  it.each(PROOFS)('is the event that was rewritten in a %s proof', async (_spec, path) => {
    for (const index of [0, 5]) {
      const result = await verify(rewriteEvent(load(path), index));

      expect(result.chainValid).toBe(false);
      expect(result.chainBrokenAt).toBe(index);
    }
  });

  it.each(PROOFS)('is absent when the whole %s chain connects but the text was replaced', async (_spec, path) => {
    const proof = load(path);
    proof.content = `${proof.content}// added`;
    const result = await verify(proof);

    expect(result.valid).toBe(false);
    expect(result.chainBrokenAt).toBeUndefined();
  });

  it('still reports the progress to the caller', async () => {
    const seen: number[] = [];
    await runProofVerification(load('typing-proof-2/casual.proof.json'), {
      mode: 'fast',
      onChainProgress: (current) => seen.push(current),
    });
    expect(seen.length).toBeGreaterThan(0);
  });
});
