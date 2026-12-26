/**
 * workers 向けの発行・照合の関数 (#915 / #1142、`specs/typingProofV2/issuance.ts`) と、token の種類の判別。
 *
 * 発行物が `@2` の検証を通ること、registry での検証が検証器の `checkSessionAnchor` と同じ順で落とすこと、legacy と
 * 読み書きをやめた `@1` (#1403) の token を受けないことを固定する。鍵はテストごとに作り、公開鍵だけを registry に入れる。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { createSessionStartToken } from '../sessionStartToken.js';
import { REGISTERED_SPEC_IDS } from '../specs/types.js';
import {
  ISSUABLE_SPEC_IDS,
  LEGACY_TYPING_PROOF_SPEC_ID,
  importVerifyKeyV1,
  isIssuableSpecId,
  sessionTokenSpecOf,
  type SignedEnvelopeV1,
} from '../specs/typingProofV1/index.js';
import {
  verifySessionTokenV2,
  verifySignedCheckpointV2,
  type SessionTokenPayloadV2,
  type SignedCheckpointPayloadV2,
} from '../specs/typingProofV2/index.js';
import {
  issueSessionTokenV2,
  signCheckpointV2,
  verifySessionTokenV2WithRegistry,
} from '../specs/typingProofV2/issuance.js';
import { TEST_ISSUED_AT, createTestKeys, type TestKeys } from './fixtures/recordedProofFixtures.js';
import { createRetiredEnvelope } from './fixtures/retiredSpecs.js';
import { asV1Payload } from './specV2Samples.js';

const TOKEN_INPUT = { sessionId: 'issuance-session', fingerprintHash: 'f'.repeat(64) };
const TOKEN_CONTEXT = {
  serverNonce: 'a'.repeat(64),
  issuedAt: TEST_ISSUED_AT,
  turnstileVerified: true,
  hostname: 'typedcode.dev',
  action: 'create_tab',
};
const CHECKPOINT_INPUT = {
  sessionId: 'issuance-session',
  tabId: 'tab-1',
  checkpointIndex: 0,
  eventIndex: 9,
  initialEventChainHash: 'a'.repeat(64),
  chainHash: 'b'.repeat(64),
  contentHash: 'c'.repeat(64),
  previousSignedCheckpointHash: null,
  totalEventsSincePrevious: 10,
  clientTimestamp: '2026-12-01T00:00:01.000Z',
};
const CHECKPOINT_CONTEXT = { serverTimestamp: '2026-12-01T00:00:02.000Z', firstSeenAt: '2026-12-01T00:00:02.000Z' };

let keys: TestKeys;
let publicKey: CryptoKey;
let retiredToken: unknown;
let legacyToken: unknown;
let tokenV2: SignedEnvelopeV1<SessionTokenPayloadV2>;
let checkpoint: SignedEnvelopeV1<SignedCheckpointPayloadV2>;

beforeAll(async () => {
  keys = await createTestKeys();
  publicKey = await importVerifyKeyV1(keys.checkpointEntry.publicKeyJwk);
  tokenV2 = await issueSessionTokenV2(TOKEN_INPUT, TOKEN_CONTEXT, keys.checkpoint);
  retiredToken = await createRetiredEnvelope(asV1Payload(tokenV2.payload) as never, keys.checkpoint);
  legacyToken = await createSessionStartToken(TOKEN_INPUT, TOKEN_CONTEXT, keys.checkpoint);
  checkpoint = await signCheckpointV2(CHECKPOINT_INPUT, CHECKPOINT_CONTEXT, keys.checkpoint);
});

describe('issueSessionTokenV2', () => {
  it('issues a session-token@2 that verifySessionTokenV2 accepts', async () => {
    expect(await verifySessionTokenV2(tokenV2, publicKey)).toMatchObject({ valid: true });
  });

  it('puts exactly the session start input, the server context and the @2 identifiers in the payload', () => {
    expect(tokenV2.payload).toEqual({
      kind: 'session-token',
      specVersion: 2,
      proofSpec: 'typing-proof@2',
      ...TOKEN_INPUT,
      ...TOKEN_CONTEXT,
    });
  });
});

describe('signCheckpointV2', () => {
  it('signs a signed-checkpoint@2 that verifySignedCheckpointV2 accepts', async () => {
    expect(await verifySignedCheckpointV2(checkpoint, publicKey)).toMatchObject({ valid: true });
  });

  it('puts exactly the checkpoint input, the server context and the @2 identifiers in the payload', () => {
    expect(checkpoint.payload).toEqual({
      kind: 'signed-checkpoint',
      specVersion: 2,
      proofSpec: 'typing-proof@2',
      ...CHECKPOINT_INPUT,
      ...CHECKPOINT_CONTEXT,
    });
  });
});

describe('verifySessionTokenV2WithRegistry', () => {
  it('accepts a session-token@2 signed by a registry key and reports the key environment', async () => {
    expect(await verifySessionTokenV2WithRegistry(tokenV2, [keys.checkpointEntry])).toEqual({
      valid: true,
      keyId: keys.checkpointEntry.keyId,
      environment: 'production',
      keyStatus: 'trusted',
    });
  });

  it('rejects a session-token@2 whose payload was changed after signing', async () => {
    const tampered = { ...tokenV2, payload: { ...tokenV2.payload, sessionId: 'other-session' } };
    expect((await verifySessionTokenV2WithRegistry(tampered, [keys.checkpointEntry])).valid).toBe(false);
  });

  it('rejects a session-token@2 whose keyId is not in the registry without checking the signature', async () => {
    const result = await verifySessionTokenV2WithRegistry({ ...tokenV2, keyId: 'not-registered' }, [
      keys.checkpointEntry,
    ]);
    expect(result).toMatchObject({ valid: false, unknownKey: true, keyStatus: 'unknown' });
  });

  it('rejects a session-token@2 issued before the registry key became valid', async () => {
    const notYetValid = { ...keys.checkpointEntry, validFrom: '2026-12-31T00:00:00.000Z' };
    const result = await verifySessionTokenV2WithRegistry(tokenV2, [notYetValid]);
    expect(result).toMatchObject({ valid: false, keyStatus: 'not-yet-valid' });
  });

  it.each([
    ['a legacy version 1 token', () => legacyToken],
    ['a session-token@1', () => retiredToken],
  ])('rejects %s even when its signature is valid', async (_name, token) => {
    expect((await verifySessionTokenV2WithRegistry(token(), [keys.checkpointEntry])).valid).toBe(false);
  });

  it('rejects a value that is not an envelope as malformed, not as an unknown key', async () => {
    const result = await verifySessionTokenV2WithRegistry(null, [keys.checkpointEntry]);
    expect({ valid: result.valid, unknownKey: result.unknownKey }).toEqual({ valid: false, unknownKey: undefined });
  });

  it('rejects a session-token@2 when the registry public key cannot be imported', async () => {
    const broken = { ...keys.checkpointEntry, publicKeyJwk: { kty: 'EC', crv: 'P-256', x: 'AA', y: 'AA' } };
    const result = await verifySessionTokenV2WithRegistry(tokenV2, [broken]);
    expect(result).toMatchObject({ valid: false, keyId: broken.keyId });
  });
});

describe('sessionTokenSpecOf', () => {
  it('identifies a version 1 token as a legacy token', () => {
    expect(sessionTokenSpecOf(legacyToken)).toBe(LEGACY_TYPING_PROOF_SPEC_ID);
  });

  it('does not identify a session-token@1, which no verifier reads', () => {
    expect(sessionTokenSpecOf(retiredToken)).toBeNull();
  });

  it.each([
    ['an empty payload', { payload: {} }],
    ['an unknown legacy version', { payload: { version: 2 } }],
    ['a missing payload', {}],
    ['a non-object', 'token'],
  ])('returns null for %s', (_label, value) => {
    expect(sessionTokenSpecOf(value)).toBeNull();
  });

  it('identifies a session-token@2 as a typing-proof@2 token', () => {
    expect(sessionTokenSpecOf(tokenV2)).toBe('typing-proof@2');
  });

  it.each([
    ['specVersion 2 with the @1 proofSpec', { specVersion: 2, proofSpec: 'typing-proof@1' }],
    ['specVersion 1 with the @2 proofSpec', { specVersion: 1, proofSpec: 'typing-proof@2' }],
    ['an unknown version', { specVersion: 3, proofSpec: 'typing-proof@3' }],
    ['a specVersion given as a string', { specVersion: '2', proofSpec: 'typing-proof@2' }],
    ['no specVersion', { proofSpec: 'typing-proof@1' }],
    ['no proofSpec', { specVersion: 1 }],
    ['only the legacy version beside the kind', { version: 1 }],
  ])('returns null for a session-token payload with %s', (_label, identity) => {
    expect(sessionTokenSpecOf({ payload: { kind: 'session-token', ...identity } })).toBeNull();
  });
});

describe('issuable spec ids', () => {
  it('are legacy 1.2.0 and typing-proof@2, both of which the verifier can read', () => {
    expect(ISSUABLE_SPEC_IDS).toEqual(['legacy-typing-proof@1.2.0', 'typing-proof@2']);
    expect(ISSUABLE_SPEC_IDS.filter((id) => !REGISTERED_SPEC_IDS.includes(id))).toEqual([]);
  });

  it.each([['typing-proof@1'], ['typing-proof@3'], [null], [1]])('do not include %s', (value) => {
    expect(isIssuableSpecId(value)).toBe(false);
  });
});
