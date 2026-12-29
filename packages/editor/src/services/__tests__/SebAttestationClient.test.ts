/** SEB の記録の API のクライアント (#1052) */
import { describe, expect, it, vi } from 'vitest';
import type { SessionTokenV2 } from '../sessionToken.js';
import { SebAttestationClient, type SebAttestRequest } from '../SebAttestationClient.js';

const CHAIN_HASH = 'a'.repeat(64);
const token = { payload: { sessionId: 's1' }, signature: 'token-signature' } as unknown as SessionTokenV2;
const request: SebAttestRequest = {
  nonce: 'body.sig',
  url: 'https://editor.test/?sebNonce=body.sig',
  configKeyHash: 'c'.repeat(64),
  browserExamKeyHash: null,
};

const attestation = (overrides: Record<string, unknown> = {}) => ({
  payload: {
    kind: 'seb-attestation',
    specVersion: 1,
    proofSpec: 'typing-proof@2',
    sessionId: 's1',
    chainHash: CHAIN_HASH,
    ...request,
    serverTimestamp: '2026-12-01T00:00:00.000Z',
    environment: 'staging',
    ...overrides,
  },
  signature: '0'.repeat(128),
  keyId: 'key-1',
  algorithm: 'ECDSA-P256',
});

function clientAnswering(answer: () => Response | Promise<Response>) {
  const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => answer());
  return {
    client: new SebAttestationClient({ apiUrl: 'https://api.test/', fetchImpl: fetchImpl as never }),
    fetchImpl,
  };
}

const json =
  (body: unknown, status = 200) =>
  () =>
    new Response(JSON.stringify(body), { status });

describe('SebAttestationClient', () => {
  it('sends the token with the chain hash and returns the nonce', async () => {
    const { client, fetchImpl } = clientAnswering(json({ nonce: 'body.sig' }));

    expect(await client.requestNonce(token, CHAIN_HASH)).toEqual({ ok: true, value: 'body.sig' });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://api.test/api/seb/nonce');
    expect(JSON.parse(init.body as string)).toEqual({ sessionStartToken: token, chainHash: CHAIN_HASH });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('sends the values read from SEB and returns the attestation unchanged', async () => {
    const { client, fetchImpl } = clientAnswering(json({ attestation: attestation() }));

    expect(await client.requestAttestation(token, CHAIN_HASH, request)).toEqual({ ok: true, value: attestation() });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://api.test/api/seb/attest');
    expect(JSON.parse(init.body as string)).toEqual({ sessionStartToken: token, ...request });
  });

  it('does not return a nonce that a URL would rewrite', async () => {
    const { client } = clientAnswering(json({ nonce: 'a+b/=' }));
    expect(await client.requestNonce(token, CHAIN_HASH)).toMatchObject({ ok: false, failure: 'give-up' });
  });

  it.each([
    ['is missing', undefined],
    ['is not of the record format', { ...attestation(), extra: 1 }],
    ['is for another session', attestation({ sessionId: 's2' })],
    ['is for another chain hash', attestation({ chainHash: 'b'.repeat(64) })],
    ['is for another URL', attestation({ url: 'https://editor.test/' })],
    ['holds another hash', attestation({ configKeyHash: 'd'.repeat(64) })],
  ])('does not return an attestation that %s', async (_label, answer) => {
    const { client } = clientAnswering(json({ attestation: answer }));
    expect(await client.requestAttestation(token, CHAIN_HASH, request)).toMatchObject({
      ok: false,
      failure: 'give-up',
    });
  });

  it.each([
    ['no response', () => Promise.reject(new TypeError('Failed to fetch')), 'retry'],
    ['a server error', json({ code: 'SIGNING_ERROR' }, 500), 'retry'],
    ['a server error without JSON', () => new Response('<html>', { status: 502 }), 'retry'],
    ['a success cut off in the middle', () => new Response('{"non', { status: 200 }), 'retry'],
    ['too many requests', json({ code: 'RATE_LIMITED' }, 429), 'retry'],
    ['an expired nonce', json({ code: 'NONCE_EXPIRED' }, 400), 'retry'],
    ['an expired token', json({ code: 'TOKEN_EXPIRED' }, 401), 'token-expired'],
    ['a rejected token', json({ code: 'TOKEN_INVALID' }, 401), 'give-up'],
    ['a rejected URL', json({ code: 'URL_NOT_ALLOWED' }, 400), 'give-up'],
    ['an API without the endpoint', () => new Response('Not Found', { status: 404 }), 'give-up'],
  ])('classifies %s', async (_label, answer, failure) => {
    const { client } = clientAnswering(answer);
    expect(await client.requestNonce(token, CHAIN_HASH)).toMatchObject({ ok: false, failure });
  });
});
