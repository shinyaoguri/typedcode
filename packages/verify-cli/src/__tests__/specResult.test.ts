/**
 * `projectSpecResult` の写し方の規則 (#933)。仕様の検証器が返した結果のうち、`fail` ではないが `pass` でもない検査
 * (`not-checked`) を成功に数えないこと (shared/AGENTS.md 不変条件 15「legacy より甘くしない」)。
 */

import { describe, expect, it } from 'vitest';
import { verifyProofBySpec, type SpecVerificationResult } from '@typedcode/shared';
import { projectSpecResult } from '../specResult.js';
import { frozenKeyOptions, loadFrozenProof } from './helpers/frozenV1.js';

async function verifiedCasual(): Promise<{ proof: unknown; events: []; spec: SpecVerificationResult }> {
  const proof = loadFrozenProof('casual');
  const keys = frozenKeyOptions();
  const spec = await verifyProofBySpec(proof, {
    mode: 'fast',
    trust: {
      label: 'verify-cli',
      checkpointKeys: keys.signedCheckpointKeyRegistry,
      examAuthorityKeys: keys.examAuthorityKeyRegistry,
    },
    evaluationTime: keys.evaluationTime,
  });
  return { proof, events: (proof as unknown as { proof: { events: [] } }).proof.events, spec };
}

describe('projectSpecResult', () => {
  it('projects an honest typing-proof@1 result as valid', async () => {
    const { proof, events, spec } = await verifiedCasual();
    const { result } = projectSpecResult({ proof, events, spec, packageProvided: false });
    expect(result.integrityValid).toBe(true);
    expect(result.valid).toBe(true);
  });

  it.each(['chain', 'metadata', 'root', 'structure', 'finalHash', 'content'] as const)(
    'does not count a %s check left as not-checked as integrity',
    async (name) => {
      const { proof, events, spec } = await verifiedCasual();
      const tampered: SpecVerificationResult = {
        ...spec,
        checks: { ...spec.checks, [name]: { ...spec.checks[name], status: 'not-checked' } },
      };
      const { result } = projectSpecResult({ proof, events, spec: tampered, packageProvided: false });
      expect(result.integrityValid).toBe(false);
      expect(result.valid).toBe(false);
    }
  );
});
