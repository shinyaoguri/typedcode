/**
 * SEB の中で受験したことの記録の発行 (#1052、system-spec §4.12): nonce (`specs/typingProofV2/sebNonce.ts`) と
 * `seb-attestation@1` (`issuance.ts`)。
 *
 * nonce の検査が、形・鍵・署名・期限のどれが悪いかを分けて返すこと、ほかの署名を nonce として受けないこと、発行した記録が
 * 検証器と同じ検査を通ることを固定する。鍵はテストごとに作る。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import type { CheckpointPublicKey } from '../checkpointKeys/index.js';
import { canonicalizeV1, importVerifyKeyV1 } from '../specs/typingProofV1/index.js';
import { signCanonicalV1 } from '../specs/typingProofV1/signatures.js';
import { MAX_SEB_TEXT_LENGTH_V1, SEB_NONCE_QUERY } from '../specs/typingProofV2/index.js';
import { verifySebAttestationV1 } from '../specs/typingProofV2/payloads.js';
import { issueSebAttestationV1, issueSessionTokenV2, validateSebReading } from '../specs/typingProofV2/issuance.js';
import {
  MAX_SEB_NONCE_LENGTH,
  SEB_NONCE_FUTURE_TOLERANCE_MS,
  SEB_NONCE_TTL_MS,
  issueSebNonce,
  verifySebNonce,
} from '../specs/typingProofV2/sebNonce.js';
import { TEST_ISSUED_AT, createTestKeys, type TestKeys } from './fixtures/recordedProofFixtures.js';

const ISSUED_AT_MS = Date.parse(TEST_ISSUED_AT);
const INPUT = { sessionId: 'seb-session', chainHash: 'a'.repeat(64) };
const CONTEXT = { issuedAt: TEST_ISSUED_AT, random: '0123456789abcdef'.repeat(2) };

let keys: TestKeys;
let nonce: string;

const base64Url = (bytes: Uint8Array | string): string => Buffer.from(bytes).toString('base64url');

/** nonce と同じ書き方で、好きな payload に正しい鍵で署名する */
async function signAsNonce(payload: unknown): Promise<string> {
  const signature = await signCanonicalV1(payload, keys.checkpoint.privateKey);
  return `${base64Url(canonicalizeV1(payload))}.${base64Url(Buffer.from(signature, 'hex'))}`;
}

function payloadOf(value: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(value.split('.')[0]!, 'base64url').toString('utf-8')) as Record<string, unknown>;
}

beforeAll(async () => {
  keys = await createTestKeys();
  nonce = await issueSebNonce(INPUT, CONTEXT, keys.checkpoint);
});

describe('SEB nonce', () => {
  it('accepts a nonce it issued and returns the bound sessionId and chainHash', async () => {
    expect(await verifySebNonce(nonce, keys.checkpointEntry, ISSUED_AT_MS)).toEqual({
      valid: true,
      payload: {
        kind: 'seb-nonce',
        specVersion: 1,
        proofSpec: 'typing-proof@2',
        ...INPUT,
        ...CONTEXT,
        keyId: keys.checkpoint.keyId,
      },
    });
  });

  it('is not rewritten when it is put in a URL query', () => {
    const url = new URL('https://typedcode.dev/seb/w/exam/e1');
    url.searchParams.set(SEB_NONCE_QUERY, nonce);
    expect(url.search).toBe(`?${SEB_NONCE_QUERY}=${nonce}`);
  });

  it('fits the length limit with the longest sessionId and keyId, leaving 1,000 characters of the URL limit', async () => {
    const longest = await issueSebNonce({ ...INPUT, sessionId: 's'.repeat(200) }, CONTEXT, {
      ...keys.checkpoint,
      keyId: 'k'.repeat(200),
    });
    expect(longest.length).toBeLessThanOrEqual(MAX_SEB_NONCE_LENGTH);
    expect(MAX_SEB_TEXT_LENGTH_V1 - MAX_SEB_NONCE_LENGTH).toBeGreaterThanOrEqual(1000);
  });

  it('is accepted until the end of its lifetime and rejected as expired after it', async () => {
    const at = (ms: number) => verifySebNonce(nonce, keys.checkpointEntry, ISSUED_AT_MS + ms);
    expect((await at(SEB_NONCE_TTL_MS)).valid).toBe(true);
    expect(await at(SEB_NONCE_TTL_MS + 1)).toEqual({ valid: false, reason: 'expired' });
  });

  it('is rejected when it was issued further in the future than the clock tolerance', async () => {
    const at = (ms: number) => verifySebNonce(nonce, keys.checkpointEntry, ISSUED_AT_MS - ms);
    expect((await at(SEB_NONCE_FUTURE_TOLERANCE_MS)).valid).toBe(true);
    expect(await at(SEB_NONCE_FUTURE_TOLERANCE_MS + 1)).toEqual({ valid: false, reason: 'issued-in-future' });
  });

  it('is rejected when its payload was changed after signing', async () => {
    const [, signature] = nonce.split('.');
    const changed = canonicalizeV1({ ...payloadOf(nonce), chainHash: 'b'.repeat(64) });
    expect(await verifySebNonce(`${base64Url(changed)}.${signature}`, keys.checkpointEntry, ISSUED_AT_MS)).toEqual({
      valid: false,
      reason: 'signature-invalid',
    });
  });

  it('is rejected when another key signed it under the current keyId', async () => {
    const other = await createTestKeys();
    const forged = await issueSebNonce(INPUT, CONTEXT, { ...other.checkpoint, keyId: keys.checkpoint.keyId });
    expect(await verifySebNonce(forged, keys.checkpointEntry, ISSUED_AT_MS)).toEqual({
      valid: false,
      reason: 'signature-invalid',
    });
  });

  it('is rejected when the signing key has changed since it was issued', async () => {
    const rotated: CheckpointPublicKey = { ...keys.checkpointEntry, keyId: 'rotated' };
    expect(await verifySebNonce(nonce, rotated, ISSUED_AT_MS)).toEqual({ valid: false, reason: 'key-changed' });
  });

  it('does not accept a payload of another kind signed by the same key', async () => {
    const token = await issueSessionTokenV2(
      { sessionId: INPUT.sessionId, fingerprintHash: 'f'.repeat(64) },
      {
        serverNonce: 'a'.repeat(64),
        issuedAt: TEST_ISSUED_AT,
        turnstileVerified: true,
        hostname: 'typedcode.dev',
        action: null,
      },
      keys.checkpoint
    );
    expect(await verifySebNonce(await signAsNonce(token.payload), keys.checkpointEntry, ISSUED_AT_MS)).toEqual({
      valid: false,
      reason: 'malformed',
    });
    const renamed = await signAsNonce({ ...payloadOf(nonce), kind: 'seb-attestation' });
    expect(await verifySebNonce(renamed, keys.checkpointEntry, ISSUED_AT_MS)).toEqual({
      valid: false,
      reason: 'malformed',
    });
  });

  it('does not accept a correctly signed payload with an unknown key', async () => {
    const extended = await signAsNonce({ ...payloadOf(nonce), extra: 1 });
    expect(await verifySebNonce(extended, keys.checkpointEntry, ISSUED_AT_MS)).toEqual({
      valid: false,
      reason: 'malformed',
    });
  });

  it('accepts only one spelling of the same content', async () => {
    const [, signature] = nonce.split('.');
    const spaced = base64Url(JSON.stringify(payloadOf(nonce), null, 1));
    expect(await verifySebNonce(`${spaced}.${signature}`, keys.checkpointEntry, ISSUED_AT_MS)).toEqual({
      valid: false,
      reason: 'malformed',
    });
  });

  it.each(['', 'nonce', 'a.b.c', '!.!', `${'a'.repeat(MAX_SEB_NONCE_LENGTH)}.b`])(
    'rejects a value that is not a nonce (%#)',
    async (value) => {
      expect(await verifySebNonce(value, keys.checkpointEntry, ISSUED_AT_MS)).toEqual({
        valid: false,
        reason: 'malformed',
      });
    }
  );
});

describe('seb-attestation@1 issuance', () => {
  const reading = () => ({
    url: `https://typedcode.dev/seb/w/exam/e1?${SEB_NONCE_QUERY}=${nonce}`,
    nonce,
    configKeyHash: 'c'.repeat(64),
    browserExamKeyHash: null,
  });
  const serverContext = { serverTimestamp: '2026-12-01T00:00:02.000Z' };

  it('signs an envelope the verifier accepts, with the environment of the signing key', async () => {
    const attestation = await issueSebAttestationV1(
      { ...INPUT, ...reading() },
      serverContext,
      keys.checkpoint,
      keys.checkpointEntry
    );
    const publicKey = await importVerifyKeyV1(keys.checkpointEntry.publicKeyJwk);
    expect(await verifySebAttestationV1(attestation, publicKey)).toMatchObject({
      valid: true,
    });
    expect(attestation.payload).toEqual({
      kind: 'seb-attestation',
      specVersion: 1,
      proofSpec: 'typing-proof@2',
      ...INPUT,
      ...reading(),
      ...serverContext,
      environment: keys.checkpointEntry.environment,
    });
  });

  it('does not sign when the registry entry of the signing key has no environment', async () => {
    await expect(
      issueSebAttestationV1({ ...INPUT, ...reading() }, serverContext, keys.checkpoint, {
        keyId: keys.checkpoint.keyId,
      })
    ).rejects.toMatchObject({ code: 'field-invalid', path: 'payload.environment' });
  });

  it('accepts the longest nonce in a URL at the limit of the record', () => {
    const longNonce = 'n'.repeat(MAX_SEB_NONCE_LENGTH);
    const prefix = `https://typedcode.dev/?${SEB_NONCE_QUERY}=${longNonce}&a=`;
    const url = prefix.padEnd(MAX_SEB_TEXT_LENGTH_V1, 'a');
    expect(validateSebReading({ ...reading(), nonce: longNonce, url }).ok).toBe(true);
    expect(validateSebReading({ ...reading(), nonce: longNonce, url: `${url}a` }).ok).toBe(false);
  });

  it.each([
    ['a missing hash', { configKeyHash: undefined }],
    ['an uppercase hash', { configKeyHash: 'C'.repeat(64) }],
    ['a browser exam key hash that is not a hash', { browserExamKeyHash: 'none' }],
    ['an empty URL', { url: '' }],
    ['a URL that cannot be signed', { url: 'https://typedcode.dev/\ud800' }],
    ['a nonce that is not a string', { nonce: 1 }],
  ])('refuses a reading with %s', (_label, override) => {
    expect(validateSebReading({ ...reading(), ...override }).ok).toBe(false);
  });

  it('does not repeat the refused value in the reason', () => {
    const result = validateSebReading({ ...reading(), configKeyHash: 'secret-looking-value' });
    expect(result).toEqual({ ok: false, reason: 'Invalid SEB reading (field-invalid at payload.configKeyHash)' });
  });
});
