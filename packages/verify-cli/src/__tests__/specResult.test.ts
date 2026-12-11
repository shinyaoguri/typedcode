/**
 * `projectSpecResult` の写し方の規則 (#933)。仕様の検証器が返した結果のうち、`fail` ではないが `pass` でもない検査
 * (`not-checked`) を成功に数えないこと (shared/AGENTS.md 不変条件 15「legacy より甘くしない」)。
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  verifyProofBySpec,
  type SpecVerificationResult,
  type TypingProofV1Detail,
} from '@typedcode/shared';
import { projectSpecResult } from '../specResult.js';
import { frozenKeyOptions, loadFrozenProof } from './helpers/frozenV1.js';

async function verifiedFrozen(
  name: 'casual' | 'session'
): Promise<{ proof: unknown; events: []; spec: SpecVerificationResult }> {
  const proof = loadFrozenProof(name);
  const keys = frozenKeyOptions();
  const spec = await verifyProofBySpec(proof, {
    mode: 'fast',
    trust: {
      checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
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
    const { proof, events, spec } = await verifiedFrozen('casual');
    const { result } = projectSpecResult({ proof, events, spec, examPackage: undefined });
    expect(result.integrityValid).toBe(true);
    expect(result.valid).toBe(true);
  });

  it.each(['chain', 'metadata', 'root', 'structure', 'finalHash', 'content'] as const)(
    'does not count a %s check left as not-checked as integrity',
    async (name) => {
      const { proof, events, spec } = await verifiedFrozen('casual');
      const tampered: SpecVerificationResult = {
        ...spec,
        checks: { ...spec.checks, [name]: { ...spec.checks[name], status: 'not-checked' } },
      };
      const { result } = projectSpecResult({ proof, events, spec: tampered, examPackage: undefined });
      expect(result.integrityValid).toBe(false);
      expect(result.valid).toBe(false);
    }
  );

  it('carries the post-hoc comparison of the signed checkpoints over, so the timeline is not capped (#939)', async () => {
    const { proof, events, spec } = await verifiedFrozen('session');
    const projection = projectSpecResult({ proof, events, spec, examPackage: undefined });
    expect({
      postHoc: projection.result.signedCheckpoints?.temporal?.postHocSuspected,
      unchecked: projection.postHocUnchecked,
    }).toEqual({ postHoc: false, unchecked: false });
  });

  it('still caps the timeline when passing signed checkpoints come without a post-hoc comparison', async () => {
    const { proof, events, spec } = await verifiedFrozen('session');
    const detail = spec.detail as TypingProofV1Detail;
    const withoutTemporal: SpecVerificationResult = {
      ...spec,
      detail: { ...detail, signedCheckpoints: { ...detail.signedCheckpoints!, temporal: null } },
    };
    const projection = projectSpecResult({ proof, events, spec: withoutTemporal, examPackage: undefined });
    expect(projection.postHocUnchecked).toBe(true);
  });
});
