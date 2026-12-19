/**
 * `officialTrustSnapshot` (#1123 受け入れ条件 4)。公式の registry を明示的な値として返し、staging と beta の鍵は、それぞれ
 * 選んだときだけ時刻の証拠に数える。返した値を書き換えても registry は変わらない。検証も信頼の入力も通信しない。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHECKPOINT_PUBLIC_KEYS, EXAM_AUTHORITY_KEYS } from '@typedcode/shared';
import { officialTrustSnapshot, verifyProof } from '../index.js';
import { EVALUATION_TIME, frozenOptions, loadLegacyProof } from './fixtures.js';

describe('officialTrustSnapshot', () => {
  it('does not count staging keys as time evidence by default', () => {
    expect(officialTrustSnapshot().checkpointKeyEnvironments).toEqual(['production', 'development']);
  });

  it('counts staging keys, but not beta keys, as time evidence when allowStagingKeys is true', () => {
    expect(officialTrustSnapshot({ allowStagingKeys: true }).checkpointKeyEnvironments).toEqual([
      'production',
      'staging',
      'development',
    ]);
  });

  it('counts beta keys, but not staging keys, as time evidence when allowBetaKeys is true (#845)', () => {
    expect(officialTrustSnapshot({ allowBetaKeys: true }).checkpointKeyEnvironments).toEqual([
      'production',
      'beta',
      'development',
    ]);
  });

  it('lists every key of the official registries, including those of untrusted environments', () => {
    const snapshot = officialTrustSnapshot();

    expect(snapshot.checkpointKeys).toEqual(CHECKPOINT_PUBLIC_KEYS);
    expect(snapshot.examAuthorityKeys).toEqual(EXAM_AUTHORITY_KEYS);
  });

  it('labels the snapshot as official unless a label is given', () => {
    expect([officialTrustSnapshot().label, officialTrustSnapshot({ label: 'verify-cli' }).label]).toEqual([
      'typedcode-official',
      'verify-cli',
    ]);
  });

  it('returns lists and keys that the caller can change without changing the next snapshot or the registry', () => {
    const registryBefore = structuredClone([CHECKPOINT_PUBLIC_KEYS, EXAM_AUTHORITY_KEYS]);
    const snapshot = officialTrustSnapshot();
    const checkpointKeys = snapshot.checkpointKeys as Array<(typeof snapshot.checkpointKeys)[number]>;
    checkpointKeys[0]!.status = 'revoked';
    checkpointKeys[0]!.publicKeyJwk.x = 'changed';
    checkpointKeys.push(checkpointKeys[0]!);
    (snapshot.checkpointKeyEnvironments as string[]).push('staging');
    (snapshot.examAuthorityKeys as unknown[]).push({ keyId: 'injected' });

    expect([CHECKPOINT_PUBLIC_KEYS, EXAM_AUTHORITY_KEYS]).toEqual(registryBefore);
    expect(officialTrustSnapshot()).toEqual({
      label: 'typedcode-official',
      checkpointKeys: registryBefore[0],
      checkpointKeyEnvironments: ['production', 'development'],
      examAuthorityKeys: registryBefore[1],
    });
  });
});

describe('without network access', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('builds the official trust snapshot and verifies a proof while fetch throws', async () => {
    const fetch = vi.fn(() => {
      throw new Error('network access is not allowed');
    });
    vi.stubGlobal('fetch', fetch);

    const snapshot = officialTrustSnapshot({ allowStagingKeys: true });
    const result = await verifyProof(loadLegacyProof('casual-anchored'), {
      ...frozenOptions({ mode: 'fast' }),
      trust: { ...snapshot, checkpointKeys: [...snapshot.checkpointKeys, ...frozenOptions().trust.checkpointKeys] },
      evaluationTime: EVALUATION_TIME,
    });

    expect(result.decision).toBe('accepted');
    expect(fetch).not.toHaveBeenCalled();
  });
});
