/**
 * session-token@2 と signed-checkpoint@2 の payload・envelope・連鎖 hash と、受け取った署名 cp の hash
 * (#1140、system-spec §4.12)。`@1` との混在は specV2NegativeControls.test.ts。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  computeCheckpointEnvelopeHashV2,
  computeCheckpointLinkHashV2,
  createSessionTokenV2,
  createSignedCheckpointV2,
  validateSessionTokenPayloadV2,
  validateSignedCheckpointPayloadV2,
  verifySessionTokenV2,
  verifySignedCheckpointV2,
  type SessionTokenPayloadV2,
  type SignedCheckpointPayloadV2,
} from '../specs/typingProofV2/index.js';
import {
  CHECKPOINT_PAYLOAD,
  HEX_A,
  TOKEN_PAYLOAD,
  envelopeOf,
  expectedHash,
  jcs,
  rejectionOf,
  withField,
  withoutKey,
  type Json,
} from './specV2Samples.js';

let keyPair: CryptoKeyPair;
beforeAll(async () => {
  keyPair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
});
const signer = () => ({ keyId: 'spec-v2-key', privateKey: keyPair.privateKey });

/** 実装を通さずに署名を確かめる (`UTF-8(C(payload))` に対する ECDSA-P256) */
function verifiesIndependently(payload: unknown, signatureHex: string): Promise<boolean> {
  return crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    keyPair.publicKey,
    Buffer.from(signatureHex, 'hex'),
    new TextEncoder().encode(jcs(payload))
  );
}

const IDENTITY_KEYS = ['kind', 'specVersion', 'proofSpec'];
const otherKeys = (payload: object) => Object.keys(payload).filter((key) => !IDENTITY_KEYS.includes(key));

describe('session-token@2 payload', () => {
  it.each([null, 'payload', []])('rejects the non-object %j', (payload) => {
    expect(rejectionOf(() => validateSessionTokenPayloadV2(payload))).toEqual({
      code: 'not-an-object',
      path: 'payload',
    });
  });

  it('accepts the payload of the spec', () => {
    expect(validateSessionTokenPayloadV2(TOKEN_PAYLOAD)).toEqual(TOKEN_PAYLOAD);
  });

  it('rejects the poswIterations that session-token@1 carried', () => {
    const payload = { ...TOKEN_PAYLOAD, poswIterations: 1000 };
    expect(rejectionOf(() => validateSessionTokenPayloadV2(payload))).toEqual({
      code: 'key-set-mismatch',
      path: 'payload',
    });
  });

  it.each(otherKeys(TOKEN_PAYLOAD))('rejects a payload without %s', (key) => {
    expect(rejectionOf(() => validateSessionTokenPayloadV2(withoutKey(TOKEN_PAYLOAD, key)))).toEqual({
      code: 'key-set-mismatch',
      path: 'payload',
    });
  });

  it.each([
    ['sessionId', 'a:b'],
    ['serverNonce', 'ab'],
    ['fingerprintHash', HEX_A.toUpperCase()],
    ['issuedAt', 'yesterday'],
    ['turnstileVerified', 'true'],
    ['hostname', 1],
    ['action', 1],
  ])('rejects a malformed %s', (key, value) => {
    expect(rejectionOf(() => validateSessionTokenPayloadV2({ ...TOKEN_PAYLOAD, [key]: value }))).toEqual({
      code: 'field-invalid',
      path: `payload.${key}`,
    });
  });
});

describe('signed-checkpoint@2 payload', () => {
  it.each([null, 'payload', []])('rejects the non-object %j', (payload) => {
    expect(rejectionOf(() => validateSignedCheckpointPayloadV2(payload))).toEqual({
      code: 'not-an-object',
      path: 'payload',
    });
  });

  it('accepts the payload of the spec', () => {
    expect(validateSignedCheckpointPayloadV2(CHECKPOINT_PAYLOAD)).toEqual(CHECKPOINT_PAYLOAD);
  });

  it('rejects the poswIterations that signed-checkpoint@1 carried', () => {
    const payload = { ...CHECKPOINT_PAYLOAD, poswIterations: 1000 };
    expect(rejectionOf(() => validateSignedCheckpointPayloadV2(payload))).toEqual({
      code: 'key-set-mismatch',
      path: 'payload',
    });
  });

  it.each(otherKeys(CHECKPOINT_PAYLOAD))('rejects a payload without %s', (key) => {
    expect(rejectionOf(() => validateSignedCheckpointPayloadV2(withoutKey(CHECKPOINT_PAYLOAD, key)))).toEqual({
      code: 'key-set-mismatch',
      path: 'payload',
    });
  });

  it.each([
    ['sessionId', 'a:b'],
    ['tabId', 'a/b'],
    ['checkpointIndex', -1],
    ['eventIndex', 0.5],
    ['totalEventsSincePrevious', '3'],
    ['initialEventChainHash', 'ab'],
    ['chainHash', 'ab'],
    ['contentHash', ''],
    ['previousSignedCheckpointHash', ''],
    ['clientTimestamp', 'now'],
    ['serverTimestamp', ''],
    ['firstSeenAt', 0],
  ])('rejects a malformed %s', (key, value) => {
    expect(rejectionOf(() => validateSignedCheckpointPayloadV2({ ...CHECKPOINT_PAYLOAD, [key]: value }))).toEqual({
      code: 'field-invalid',
      path: `payload.${key}`,
    });
  });
});

describe('@2 envelopes', () => {
  it('signs the canonical form of the session token payload', async () => {
    const token = await createSessionTokenV2(TOKEN_PAYLOAD, signer());
    expect(await verifiesIndependently(TOKEN_PAYLOAD, token.signature)).toBe(true);
  });

  it('signs the canonical form of the checkpoint payload', async () => {
    const checkpoint = await createSignedCheckpointV2(CHECKPOINT_PAYLOAD, signer());
    expect(await verifiesIndependently(CHECKPOINT_PAYLOAD, checkpoint.signature)).toBe(true);
  });

  it('verifies a session token with the matching public key', async () => {
    const token = await createSessionTokenV2(TOKEN_PAYLOAD, signer());
    expect(await verifySessionTokenV2(token, keyPair.publicKey)).toEqual({ valid: true, payload: TOKEN_PAYLOAD });
  });

  it('verifies a signed checkpoint with the matching public key', async () => {
    const checkpoint = await createSignedCheckpointV2(CHECKPOINT_PAYLOAD, signer());
    expect(await verifySignedCheckpointV2(checkpoint, keyPair.publicKey)).toEqual({
      valid: true,
      payload: CHECKPOINT_PAYLOAD,
    });
  });

  it('fails a session token whose payload changed after signing', async () => {
    const token = await createSessionTokenV2(TOKEN_PAYLOAD, signer());
    const changed = withField(token, 'payload.issuedAt', '2026-12-01T00:00:00.001Z');
    expect(await verifySessionTokenV2(changed, keyPair.publicKey)).toEqual({ valid: false, code: 'signature-invalid' });
  });

  it('fails a signed checkpoint whose payload changed after signing', async () => {
    const checkpoint = await createSignedCheckpointV2(CHECKPOINT_PAYLOAD, signer());
    const changed = withField(checkpoint, 'payload.serverTimestamp', '2026-12-01T00:00:01.001Z');
    expect(await verifySignedCheckpointV2(changed, keyPair.publicKey)).toEqual({
      valid: false,
      code: 'signature-invalid',
    });
  });

  it('refuses to sign a session token payload that breaks the spec', async () => {
    const payload = { ...TOKEN_PAYLOAD, poswIterations: 1000 } as SessionTokenPayloadV2;
    await expect(createSessionTokenV2(payload, signer())).rejects.toMatchObject({ code: 'key-set-mismatch' });
  });

  it('refuses to sign a checkpoint payload that breaks the spec', async () => {
    const payload = { ...CHECKPOINT_PAYLOAD, eventIndex: -1 } as SignedCheckpointPayloadV2;
    await expect(createSignedCheckpointV2(payload, signer())).rejects.toMatchObject({ code: 'field-invalid' });
  });
});

describe('computeCheckpointLinkHashV2', () => {
  it('matches the independently computed link hash', () => {
    expect(computeCheckpointLinkHashV2(CHECKPOINT_PAYLOAD)).toBe(
      expectedHash('typedcode:signed-checkpoint@2:link', CHECKPOINT_PAYLOAD)
    );
  });

  it('rejects a payload that breaks the spec', () => {
    const payload = { ...CHECKPOINT_PAYLOAD, poswIterations: 1000 } as SignedCheckpointPayloadV2;
    expect(rejectionOf(() => computeCheckpointLinkHashV2(payload))).toEqual({
      code: 'key-set-mismatch',
      path: 'payload',
    });
  });
});

describe('computeCheckpointEnvelopeHashV2', () => {
  const ENVELOPE = envelopeOf(CHECKPOINT_PAYLOAD);
  const hashOf = (envelope: Json) => computeCheckpointEnvelopeHashV2(envelope as never);

  it('matches the independently computed hash of payload, signature, keyId and algorithm', () => {
    expect(hashOf(ENVELOPE)).toBe(expectedHash('typedcode:signed-checkpoint@2:envelope', ENVELOPE));
  });

  it.each([
    ['payload.serverTimestamp', '2026-12-01T00:00:01.001Z'],
    ['signature', 'f'.repeat(128)],
    ['keyId', 'spec-v2-key-2'],
  ])('changes when %s changes', (path, replacement) => {
    expect(hashOf(withField(ENVELOPE, path, replacement))).not.toBe(hashOf(ENVELOPE));
  });

  it.each([
    ['an extra key', { ...ENVELOPE, receivedAt: 1 }, { code: 'key-set-mismatch', path: 'envelope' }],
    ['no signature', withoutKey(ENVELOPE, 'signature'), { code: 'key-set-mismatch', path: 'envelope' }],
    [
      'an uppercase signature',
      { ...ENVELOPE, signature: 'F'.repeat(128) },
      { code: 'field-invalid', path: 'envelope.signature' },
    ],
    ['another algorithm', { ...ENVELOPE, algorithm: 'Ed25519' }, { code: 'field-invalid', path: 'envelope.algorithm' }],
    ['an empty keyId', { ...ENVELOPE, keyId: '' }, { code: 'field-invalid', path: 'envelope.keyId' }],
    ['a session token', envelopeOf(TOKEN_PAYLOAD), { code: 'kind-mismatch', path: 'payload.kind' }],
  ])('rejects an envelope with %s', (_name, envelope, expected) => {
    expect(rejectionOf(() => hashOf(envelope))).toEqual(expected);
  });
});
