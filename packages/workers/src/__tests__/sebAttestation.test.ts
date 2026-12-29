/**
 * SEB の記録の API (`/api/seb/nonce`・`/api/seb/attest`、#1052) のテスト。
 *
 * 実体の Worker (`worker.fetch`) を通す。鍵は使い捨てを作り、公開鍵の registry に差し込む。KV は渡さず、読まれたら
 * 落ちるようにして、どちらの API も保存先に触れないことを全ケースで見る。時計は `Date` だけを止める。
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SEB_NONCE_QUERY,
  SEB_NONCE_TTL_MS,
  SESSION_TOKEN_MAX_AGE_MS,
  createSessionStartToken,
  importVerifyKeyV1,
  issueSebNonce,
  issueSessionTokenV2,
  verifySebAttestationV1,
} from '@typedcode/shared/checkpoint';
import type { CheckpointKeyEnvironment, CheckpointPublicKey, SignedEnvelopeV1 } from '@typedcode/shared/checkpoint';
import { MAX_JSON_BODY_BYTES } from '../body.js';
import worker from '../index.js';

const hoisted = vi.hoisted(() => ({ registry: [] as unknown[] }));
vi.mock('@typedcode/shared/checkpoint', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@typedcode/shared/checkpoint')>();
  return { ...actual, CHECKPOINT_PUBLIC_KEYS: hoisted.registry as readonly CheckpointPublicKey[] };
});

type Env = Parameters<typeof worker.fetch>[1];
type Signer = { keyId: string; privateKey: CryptoKey };

const NOW_MS = Date.parse('2026-12-01T00:00:00.000Z');
const ORIGIN = 'https://editor.test';
const SESSION_ID = 'session-under-test';
const CHAIN_HASH = 'a'.repeat(64);
const CONFIG_KEY_HASH = 'c'.repeat(64);
const PATHS = ['/api/seb/nonce', '/api/seb/attest'] as const;

/** 署名に使う鍵・同じ環境の前の鍵・別の環境の鍵 */
let signer: Signer;
let previousSigner: Signer;
let otherEnvironmentSigner: Signer;
let privateJwk: string;
let publicKey: CryptoKey;
let token: SignedEnvelopeV1<unknown>;

async function registerKey(keyId: string, environment: CheckpointKeyEnvironment) {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicKeyJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  hoisted.registry.push({
    keyId,
    algorithm: 'ECDSA-P256',
    publicKeyJwk,
    status: 'active',
    validFrom: '2026-01-01T00:00:00.000Z',
    environment,
  });
  return { signer: { keyId, privateKey: pair.privateKey }, publicKeyJwk };
}

const tokenContext = (issuedAtMs = NOW_MS - 60_000) => ({
  serverNonce: '0'.repeat(64),
  issuedAt: new Date(issuedAtMs).toISOString(),
  turnstileVerified: true,
  hostname: 'editor.test',
  action: 'session_start',
});

const tokenFor = (sessionId: string, issuedAtMs?: number, by: Signer = signer) =>
  issueSessionTokenV2({ sessionId, fingerprintHash: 'f'.repeat(64) }, tokenContext(issuedAtMs), by);

beforeAll(async () => {
  const current = await registerKey('tcp-test-seb', 'staging');
  signer = current.signer;
  privateJwk = JSON.stringify(await crypto.subtle.exportKey('jwk', signer.privateKey));
  publicKey = await importVerifyKeyV1(current.publicKeyJwk);
  previousSigner = (await registerKey('tcp-test-seb-previous', 'staging')).signer;
  otherEnvironmentSigner = (await registerKey('tcp-test-seb-production', 'production')).signer;
  token = await tokenFor(SESSION_ID);
});

let limiter: { limit: ReturnType<typeof vi.fn> };
let kvAccesses: PropertyKey[];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW_MS });
  limiter = { limit: vi.fn(async () => ({ success: true })) };
  kvAccesses = [];
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  // どのケースも、保存先に触れない
  expect(kvAccesses).toEqual([]);
});

interface Answer {
  status: number;
  json: Record<string, unknown>;
  allowOrigin: string | null;
}

async function post(path: string, body: unknown, overrides: Partial<Env> = {}): Promise<Answer> {
  const kv = new Proxy(
    {},
    {
      get: (_target, key) => {
        kvAccesses.push(key);
        throw new Error('KV must not be touched');
      },
    }
  );
  const res = await worker.fetch(
    new Request(`https://workers.test${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    {
      CHECKPOINT_SESSIONS: kv as KVNamespace,
      CHECKPOINT_SIGNING_KEY_JWK: privateJwk,
      CHECKPOINT_SIGNING_KEY_ID: signer.keyId,
      CHECKPOINT_SIGN_RATE_LIMITER: limiter as unknown as RateLimit,
      TURNSTILE_SECRET_KEY: 'unused',
      ENVIRONMENT: 'staging',
      ALLOWED_ORIGINS: ORIGIN,
      ...overrides,
    } as Env
  );
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
    allowOrigin: res.headers.get('Access-Control-Allow-Origin'),
  };
}

const refusal = ({ status, json }: Answer) => ({ status, code: json.code });

async function obtainNonce(): Promise<string> {
  const { status, json } = await post('/api/seb/nonce', { sessionStartToken: token, chainHash: CHAIN_HASH });
  expect(status).toBe(200);
  return json.nonce as string;
}

const pageUrl = (nonce: string) => `${ORIGIN}/seb/w/exam/e1?lang=ja&${SEB_NONCE_QUERY}=${nonce}`;

/** nonce に合う正しい要求。`overrides` で 1 か所だけ崩す */
const attestBody = (nonce: string, overrides: Record<string, unknown> = {}) => ({
  sessionStartToken: token,
  nonce,
  url: pageUrl(nonce),
  configKeyHash: CONFIG_KEY_HASH,
  browserExamKeyHash: null,
  ...overrides,
});

/** 発行の API を通さずに nonce を作る */
const craftNonce = (overrides: { sessionId?: string; issuedAtMs?: number } = {}, by: Signer = signer) =>
  issueSebNonce(
    { sessionId: overrides.sessionId ?? SESSION_ID, chainHash: CHAIN_HASH },
    { issuedAt: new Date(overrides.issuedAtMs ?? NOW_MS).toISOString(), random: '1'.repeat(32) },
    by
  );

describe('the SEB record API', () => {
  it('signs the values read on a URL carrying the nonce it issued', async () => {
    const nonce = await obtainNonce();
    vi.setSystemTime(NOW_MS + 1_500);

    const answer = await post('/api/seb/attest', attestBody(nonce, { browserExamKeyHash: 'd'.repeat(64) }));

    expect(answer).toMatchObject({ status: 200, allowOrigin: ORIGIN });
    const { attestation } = answer.json;
    expect(await verifySebAttestationV1(attestation, publicKey)).toEqual({
      valid: true,
      payload: {
        kind: 'seb-attestation',
        specVersion: 1,
        proofSpec: 'typing-proof@2',
        sessionId: SESSION_ID,
        chainHash: CHAIN_HASH,
        nonce,
        url: pageUrl(nonce),
        configKeyHash: CONFIG_KEY_HASH,
        browserExamKeyHash: 'd'.repeat(64),
        serverTimestamp: '2026-12-01T00:00:01.500Z',
        environment: 'staging',
      },
    });
  });

  it('signs different content each time, even at the same millisecond', async () => {
    // ECDSA の署名は毎回変わるので、署名の手前だけを比べる
    const signedPart = async () => (await obtainNonce()).split('.')[0];
    expect(await signedPart()).not.toBe(await signedPart());
  });

  describe.each(PATHS)('%s', (path) => {
    /** もう一方の条件はすべて満たした本文 */
    const bodyWith = async (sessionStartToken: unknown) => ({
      ...attestBody(await craftNonce(), { sessionStartToken }),
      chainHash: CHAIN_HASH,
    });

    it('answers 401 without a usable session token, before counting the request', async () => {
      const cases: Array<[unknown, string]> = [
        [undefined, 'TOKEN_REQUIRED'],
        [{ ...token, signature: '0'.repeat(128) }, 'TOKEN_INVALID'],
        [await tokenFor(SESSION_ID, NOW_MS - SESSION_TOKEN_MAX_AGE_MS - 1), 'TOKEN_EXPIRED'],
        [await tokenFor(SESSION_ID, undefined, otherEnvironmentSigner), 'TOKEN_INVALID'],
      ];
      for (const [sessionStartToken, code] of cases) {
        expect(refusal(await post(path, await bodyWith(sessionStartToken))), code).toEqual({ status: 401, code });
      }
      expect(limiter.limit).not.toHaveBeenCalled();
    });

    it('refuses a legacy session token, because only typing-proof@2 holds the record', async () => {
      const legacy = await createSessionStartToken(
        { sessionId: SESSION_ID, fingerprintHash: 'f'.repeat(64) },
        tokenContext(),
        signer
      );
      expect(refusal(await post(path, await bodyWith(legacy)))).toEqual({ status: 400, code: 'SPEC_MISMATCH' });
    });

    it('answers 429 with the CORS header when the session is over the request limit', async () => {
      limiter.limit.mockResolvedValue({ success: false });

      const answer = await post(path, await bodyWith(token));

      expect(refusal(answer)).toEqual({ status: 429, code: 'RATE_LIMITED' });
      expect(answer.allowOrigin).toBe(ORIGIN);
      expect(limiter.limit).toHaveBeenCalledWith({ key: SESSION_ID });
    });

    it('answers 400 to a body that is too large or not JSON', async () => {
      for (const body of [`"${'a'.repeat(MAX_JSON_BODY_BYTES)}"`, '{', 'null']) {
        expect(refusal(await post(path, body))).toEqual({ status: 400, code: 'SCHEMA_INVALID' });
      }
    });

    it('answers 500 without a signing key', async () => {
      const answer = await post(path, await bodyWith(token), { CHECKPOINT_SIGNING_KEY_JWK: undefined });
      expect(answer.status).toBe(500);
    });
  });

  it('refuses to bind a nonce to anything but a chain hash', async () => {
    for (const chainHash of [undefined, 1, 'A'.repeat(64), 'a'.repeat(63)]) {
      expect(refusal(await post('/api/seb/nonce', { sessionStartToken: token, chainHash }))).toEqual({
        status: 400,
        code: 'SCHEMA_INVALID',
      });
    }
  });

  it('refuses a reading whose hash is not a SHA-256', async () => {
    const nonce = await obtainNonce();
    expect(refusal(await post('/api/seb/attest', attestBody(nonce, { configKeyHash: 'none' })))).toEqual({
      status: 400,
      code: 'SCHEMA_INVALID',
    });
  });

  it('refuses a nonce whose signature does not match', async () => {
    const [payload] = (await obtainNonce()).split('.');
    const [, otherSignature] = (await craftNonce({ sessionId: 'another' })).split('.');
    const forged = `${payload}.${otherSignature}`;
    expect(refusal(await post('/api/seb/attest', attestBody(forged)))).toEqual({ status: 400, code: 'NONCE_INVALID' });
  });

  it('refuses another kind of payload signed by its own key as a nonce', async () => {
    const encode = (bytes: Buffer) => bytes.toString('base64url');
    const asNonce = `${encode(Buffer.from(JSON.stringify(token.payload)))}.${encode(Buffer.from(token.signature, 'hex'))}`;
    expect(refusal(await post('/api/seb/attest', attestBody(asNonce)))).toEqual({
      status: 400,
      code: 'NONCE_INVALID',
    });
  });

  it('asks for a new nonce when it expired, was issued in the future or by the previous signing key', async () => {
    const nonces = [
      await craftNonce({ issuedAtMs: NOW_MS - SEB_NONCE_TTL_MS - 1 }),
      await craftNonce({ issuedAtMs: NOW_MS + 60_000 }),
      await craftNonce({}, previousSigner),
    ];
    for (const nonce of nonces) {
      expect(refusal(await post('/api/seb/attest', attestBody(nonce)))).toEqual({ status: 400, code: 'NONCE_EXPIRED' });
    }
  });

  it('refuses a nonce issued for another session', async () => {
    const nonce = await craftNonce({ sessionId: 'another-session' });
    expect(refusal(await post('/api/seb/attest', attestBody(nonce)))).toEqual({
      status: 400,
      code: 'NONCE_SESSION_MISMATCH',
    });
  });

  it('refuses a URL that is not a page of an allowed editor origin', async () => {
    const nonce = await obtainNonce();
    const query = `?${SEB_NONCE_QUERY}=${nonce}`;
    for (const url of [
      `https://evil.test/${query}`,
      `http://editor.test/${query}`,
      `https://editor.test.evil.test/${query}`,
      `blob:${ORIGIN}/${query}`,
      `https://user@editor.test/${query}`,
      `https://:secret@editor.test/${query}`,
      `/seb/${query}`,
    ]) {
      expect(refusal(await post('/api/seb/attest', attestBody(nonce, { url }))), url.slice(0, 40)).toEqual({
        status: 400,
        code: 'URL_NOT_ALLOWED',
      });
    }
  });

  it('refuses a URL that does not carry the same nonce exactly once in its query', async () => {
    const nonce = await obtainNonce();
    const other = await craftNonce();
    for (const url of [
      `${ORIGIN}/seb/`,
      `${ORIGIN}/seb/?${SEB_NONCE_QUERY}=${other}`,
      `${ORIGIN}/seb/#?${SEB_NONCE_QUERY}=${nonce}`,
      `${pageUrl(nonce)}&${SEB_NONCE_QUERY}=${nonce}`,
      `${pageUrl(nonce)}&${SEB_NONCE_QUERY}=${other}`,
    ]) {
      expect(refusal(await post('/api/seb/attest', attestBody(nonce, { url })))).toEqual({
        status: 400,
        code: 'URL_NONCE_MISMATCH',
      });
    }
  });

  it('never logs the sessionId, the URL or the nonce', async () => {
    const nonce = await obtainNonce();
    const [payload, signature] = nonce.split('.');
    await post('/api/seb/attest', attestBody(nonce, { url: 'https://evil.test/' }));
    await post('/api/seb/attest', attestBody(`${payload}.${signature}x`));
    await post('/api/seb/attest', attestBody(nonce, { sessionStartToken: { ...token, signature: '0'.repeat(128) } }));
    limiter.limit.mockRejectedValue(new Error('simulated limiter failure'));
    await post('/api/seb/attest', attestBody(nonce));

    const logged = [...vi.mocked(console.warn).mock.calls, ...vi.mocked(console.error).mock.calls].flat().map(String);
    expect(logged.length).toBeGreaterThan(0);
    for (const line of logged) {
      for (const hidden of [SESSION_ID, payload!, 'evil.test', ORIGIN]) expect(line).not.toContain(hidden);
    }
  });
});
