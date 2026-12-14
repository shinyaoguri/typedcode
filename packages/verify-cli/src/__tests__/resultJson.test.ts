import { describe, expect, it } from 'vitest';
import type { SpecSupport } from '@typedcode/shared';
import { deriveFailedCheck, unreadableResultEntry, type FailedCheckInput } from '../resultJson.js';

/**
 * `failedCheck` の優先順位 (#588)。入口の対応状況 (version) と、`verifyProofFile` の `errorMessage` が採る順
 * (metadata/root → chain → finalHash → checkpoint → content → rootAnchor → sessionToken
 * → signed checkpoint → policy) に沿わせた診断の優先順位を、分岐ごとに固定する。実行順や
 * `errorMessage` の文言とは一致しない箇所がある (root を metadata より先に選ぶなど。resultJson.ts 参照)。
 */
const OK: FailedCheckInput = {
  valid: false,
  support: { status: 'supported', spec: 'legacy-typing-proof@1.2.0', declared: { version: '1.2.0' } },
  metadataValid: true,
  rootValid: true,
  chainValid: true,
  finalHashValid: true,
  contentValid: true,
  checkpointValid: true,
  sessionTokenMismatch: false,
  policyViolationCodes: [],
};

describe('deriveFailedCheck', () => {
  it('is null when valid, whatever the fields say', () => {
    expect(deriveFailedCheck({ ...OK, valid: true })).toBeNull();
    expect(deriveFailedCheck({ ...OK, valid: true, chainValid: false })).toBeNull();
  });

  it('version: an unsupported or unreadable version wins over every other failure', () => {
    const unsupported: SpecSupport = {
      status: 'unsupported',
      declared: { version: '2.0.0' },
      code: 'version-not-registered',
    };
    const missing: SpecSupport = { status: 'malformed', code: 'version-missing' };
    expect(deriveFailedCheck({ ...OK, support: unsupported, metadataValid: false, chainValid: false })).toBe('version');
    expect(deriveFailedCheck({ ...OK, support: missing })).toBe('version');
  });

  it('metadata: a supported legacy version whose structure is broken is not blamed on the version', () => {
    const broken: SpecSupport = { status: 'malformed', declared: { version: '1.2.0' }, code: 'structure-invalid' };
    expect(deriveFailedCheck({ ...OK, support: broken, rootValid: false, metadataValid: false })).toBe('metadata');
  });

  it('root: metadata invalid because the root does not match', () => {
    expect(deriveFailedCheck({ ...OK, metadataValid: false, rootValid: false, chainValid: false })).toBe('root');
  });

  it('metadata: metadata invalid while the root is fine', () => {
    expect(deriveFailedCheck({ ...OK, metadataValid: false })).toBe('metadata');
  });

  it('chain: finalHash is forced false by a chain failure, errorAt tells them apart', () => {
    expect(
      deriveFailedCheck({ ...OK, chainValid: false, finalHashValid: false, contentValid: false, errorAt: 3 })
    ).toBe('chain');
  });

  it('finalHash: the chain verifies but the final hash differs (no errorAt)', () => {
    expect(deriveFailedCheck({ ...OK, chainValid: false, finalHashValid: false })).toBe('finalHash');
  });

  it('checkpoint: only the hash-chain checkpoints fail', () => {
    expect(deriveFailedCheck({ ...OK, chainValid: false, checkpointValid: false, errorAt: 5 })).toBe('checkpoint');
  });

  it('content: only the replayed content differs', () => {
    expect(deriveFailedCheck({ ...OK, chainValid: false, contentValid: false })).toBe('content');
  });

  it('chain beats content when both fail', () => {
    expect(
      deriveFailedCheck({ ...OK, chainValid: false, finalHashValid: false, contentValid: false, errorAt: 0 })
    ).toBe('chain');
  });

  it('rootAnchor: the session start token could not be verified', () => {
    expect(deriveFailedCheck({ ...OK, rootAnchorFailure: { code: 'token-invalid' } })).toBe('rootAnchor');
  });

  it('sessionToken: token and signed checkpoint disagree on the session', () => {
    expect(deriveFailedCheck({ ...OK, sessionTokenMismatch: true })).toBe('sessionToken');
  });

  it('rootAnchor beats sessionToken', () => {
    expect(deriveFailedCheck({ ...OK, rootAnchorFailure: {}, sessionTokenMismatch: true })).toBe('rootAnchor');
  });

  it('checkpoint: an anchored signed checkpoint that is invalid', () => {
    expect(deriveFailedCheck({ ...OK, signedCheckpoints: { anchored: true, valid: false } })).toBe('checkpoint');
  });

  it('an unanchored invalid signed checkpoint result does not block', () => {
    expect(deriveFailedCheck({ ...OK, signedCheckpoints: { anchored: false, valid: false } })).toBe('other');
  });

  it('policy: integrity is fine but a --require-* gate is violated', () => {
    expect(deriveFailedCheck({ ...OK, policyViolationCodes: ['signed-checkpoints-missing'] })).toBe('policy');
  });

  it('sessionToken beats policy', () => {
    expect(
      deriveFailedCheck({ ...OK, sessionTokenMismatch: true, policyViolationCodes: ['root-anchor-missing'] })
    ).toBe('sessionToken');
  });

  it('other: invalid with no layer to blame (exam binding / screenshots / submission)', () => {
    expect(deriveFailedCheck(OK)).toBe('other');
  });
});

describe('unreadableResultEntry', () => {
  it('is an invalid entry blamed on unreadable, with no assurance', () => {
    expect(unreadableResultEntry('b_proof.json', 'invalid JSON')).toEqual({
      filename: 'b_proof.json',
      valid: false,
      integrityValid: false,
      failedCheck: 'unreadable',
      errorMessage: 'invalid JSON',
      rootAnchored: false,
      temporal: null,
      policyViolations: [],
    });
  });
});
