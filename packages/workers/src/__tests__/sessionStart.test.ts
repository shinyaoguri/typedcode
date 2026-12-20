/**
 * /api/session/start (ADR-0017) ハンドラのフローテスト。
 *
 * - Turnstile siteverify はグローバル fetch をモックして成功/失敗を注入する。
 * - 署名鍵は ECDSA-P256 を都度生成し、その公開鍵を registry に載せて使う。getSigningKey は
 *   env の秘密 JWK と registry の公開鍵が対であることを検査する (#285) ので、本番 registry の
 *   keyId に別鍵を紐付ける従来のやり方は使えない。`CHECKPOINT_PUBLIC_KEYS` を差し替え可能な
 *   配列に置き換え (vi.mock)、テストごとに push / splice する。
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from 'vitest';
import {
  importVerifyKeyV1,
  verifySessionTokenV1,
  verifySessionTokenV2,
  verifySignedCheckpointV2,
} from '@typedcode/shared/checkpoint';
import type { CheckpointPublicKey } from '@typedcode/shared/checkpoint';

const hoisted = vi.hoisted(() => ({ registry: [] as unknown[] }));

vi.mock('@typedcode/shared/checkpoint', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@typedcode/shared/checkpoint')>();
  return { ...actual, CHECKPOINT_PUBLIC_KEYS: hoisted.registry as readonly CheckpointPublicKey[] };
});

import worker from '../index.js';
import { wranglerVar } from './wranglerConfig.js';

type TestEnv = Parameters<typeof worker.fetch>[1];

/** テスト用 registry に載せる署名鍵の keyId */
const REGISTERED_KEY_ID = 'tcp-test-session-start';

const SHA256_HEX = /^[0-9a-f]{64}$/;

const registry = hoisted.registry as CheckpointPublicKey[];
let signingJwk: string;
let registryEntry: CheckpointPublicKey;
const originalFetch = globalThis.fetch;

beforeAll(async () => {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  signingJwk = JSON.stringify(await crypto.subtle.exportKey('jwk', keyPair.privateKey));
  registryEntry = {
    keyId: REGISTERED_KEY_ID,
    algorithm: 'ECDSA-P256',
    publicKeyJwk: await crypto.subtle.exportKey('jwk', keyPair.publicKey),
    status: 'active',
    validFrom: '2026-01-01T00:00:00.000Z',
    environment: 'production',
  };
});

afterAll(() => {
  globalThis.fetch = originalFetch;
});

/** Turnstile siteverify をモックする (success と hostname を制御)。 */
function mockTurnstile(success: boolean, hostname = 'typedcode.dev', action = 'create_tab'): void {
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success, hostname, action, challenge_ts: '2026-06-12T00:00:00.000Z' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as typeof fetch;
}

beforeEach(() => {
  mockTurnstile(true);
  registry.splice(0, registry.length, registryEntry);
});

afterEach(() => {
  registry.splice(0, registry.length);
  vi.restoreAllMocks();
});

/**
 * Cloudflare の公開テストキーの secret で siteverify したときの結果 (#660 の実測と同じ形)。
 * hostname は常に example.com になる。
 */
function mockTurnstileTestingKey(): void {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        success: true,
        hostname: 'example.com',
        challenge_ts: '2026-11-07T00:00:00.000Z',
        'error-codes': [],
        metadata: { result_with_testing_key: true },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )) as typeof fetch;
}

/** staging Worker と同じ ALLOWED_ORIGINS (wrangler.staging.toml) */
const STAGING_ALLOWED_ORIGINS = 'https://*.typedcode.pages.dev';
/** production Worker と同じ ALLOWED_ORIGINS (wrangler.production.toml) */
const PRODUCTION_ALLOWED_ORIGINS = 'https://typedcode.dev,https://typedcode.pages.dev';

function makeEnv(overrides: Partial<Record<string, string>> = {}): TestEnv {
  return {
    TURNSTILE_SECRET_KEY: 'secret',
    ENVIRONMENT: 'production',
    ALLOWED_ORIGINS: 'https://typedcode.dev',
    CHECKPOINT_SIGNING_KEY_JWK: signingJwk,
    CHECKPOINT_SIGNING_KEY_ID: REGISTERED_KEY_ID,
    ...overrides,
  } as unknown as TestEnv;
}

function sessionStartReq(body: unknown): Request {
  return new Request('https://workers.test/api/session/start', {
    method: 'POST',
    body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Origin: 'https://typedcode.dev' },
  });
}

const validBody = {
  turnstileToken: 'tt',
  sessionId: 'session-A',
  fingerprintHash: 'f'.repeat(64),
};

interface SessionStartResponse {
  success: boolean;
  message?: string;
  token?: {
    payload: {
      version: number;
      sessionId: string;
      serverNonce: string;
      fingerprintHash: string;
      issuedAt: string;
      turnstileVerified: boolean;
      poswIterations: number;
    };
    keyId: string;
    algorithm: string;
  };
}

describe('handleSessionStart (POST /api/session/start)', () => {
  it('issues a signed token with a fresh serverNonce on Turnstile success', async () => {
    const res = await worker.fetch(sessionStartReq(validBody), makeEnv());
    expect(res.status).toBe(200);
    const body = (await res.json()) as SessionStartResponse;
    expect(body.success).toBe(true);
    expect(body.token).toBeDefined();
    expect(body.token!.payload.sessionId).toBe('session-A');
    expect(body.token!.payload.fingerprintHash).toBe('f'.repeat(64));
    expect(body.token!.payload.serverNonce).toMatch(SHA256_HEX);
    expect(body.token!.payload.turnstileVerified).toBe(true);
    expect(body.token!.payload.version).toBe(1);
    expect(body.token!.payload.poswIterations).toBe(10000);
    expect(body.token!.keyId).toBe(REGISTERED_KEY_ID);
    expect(body.token!.algorithm).toBe('ECDSA-P256');
  });

  it('returns JSON 503 when the Turnstile upstream is unreachable (no uncaught 1101)', async () => {
    // siteverify への fetch が reject する一時障害。未捕捉例外 (1101) にせず 503 で返し、
    // editor が明示的なエラー経路 (非アンカーへのフォールバック) に乗れるようにする (#153)。
    globalThis.fetch = (async () => {
      throw new Error('network unreachable');
    }) as typeof fetch;
    const res = await worker.fetch(sessionStartReq(validBody), makeEnv());
    expect(res.status).toBe(503);
    const body = (await res.json()) as SessionStartResponse;
    expect(body.success).toBe(false);
  });

  it('issues a different serverNonce on each call (nonce is server-random)', async () => {
    const a = (await (await worker.fetch(sessionStartReq(validBody), makeEnv())).json()) as SessionStartResponse;
    const b = (await (await worker.fetch(sessionStartReq(validBody), makeEnv())).json()) as SessionStartResponse;
    expect(a.token!.payload.serverNonce).not.toBe(b.token!.payload.serverNonce);
  });

  it('returns 403 when Turnstile verification fails', async () => {
    mockTurnstile(false);
    const res = await worker.fetch(sessionStartReq(validBody), makeEnv());
    expect(res.status).toBe(403);
    const body = (await res.json()) as SessionStartResponse;
    expect(body.success).toBe(false);
  });

  it('returns 403 when Turnstile is solved on a disallowed hostname', async () => {
    mockTurnstile(true, 'evil.example.com');
    const res = await worker.fetch(sessionStartReq(validBody), makeEnv());
    expect(res.status).toBe(403);
  });

  it('returns 400 for a missing turnstileToken', async () => {
    const res = await worker.fetch(sessionStartReq({ sessionId: 'x', fingerprintHash: 'f'.repeat(64) }), makeEnv());
    expect(res.status).toBe(400);
  });

  it('returns 400 for an invalid fingerprintHash', async () => {
    const res = await worker.fetch(sessionStartReq({ ...validBody, fingerprintHash: 'not-hex' }), makeEnv());
    expect(res.status).toBe(400);
  });

  it('returns 500 when the signing key is not configured', async () => {
    const env = makeEnv({ CHECKPOINT_SIGNING_KEY_JWK: undefined });
    const res = await worker.fetch(sessionStartReq(validBody), env);
    expect(res.status).toBe(500);
  });

  it('returns 500 with a fixed message when the env private key is not the registry key pair', async () => {
    // registry の公開鍵と対にならない秘密鍵で token を署名すると、検証側で全 token が無効になる。
    const other = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const otherJwk = JSON.stringify(await crypto.subtle.exportKey('jwk', other.privateKey));
    const res = await worker.fetch(sessionStartReq(validBody), makeEnv({ CHECKPOINT_SIGNING_KEY_JWK: otherJwk }));
    expect(res.status).toBe(500);
    const body = (await res.json()) as SessionStartResponse;
    expect(body.success).toBe(false);
    expect(body.message).toBe('Signing key is not available');
  });

  it('returns 500 with a fixed message when the signing key is revoked in the registry', async () => {
    registry.splice(0, registry.length, {
      ...registryEntry,
      status: 'revoked',
      revokedAt: '2026-02-01T00:00:00.000Z',
    });
    const res = await worker.fetch(sessionStartReq(validBody), makeEnv());
    expect(res.status).toBe(500);
    const body = (await res.json()) as SessionStartResponse;
    expect(body.message).toBe('Signing key is not available');
  });
});

describe('handleSessionStart with a Turnstile testing-key result (#660)', () => {
  it('issues a token on staging even though the testing key reports hostname example.com', async () => {
    mockTurnstileTestingKey();
    const env = makeEnv({ ENVIRONMENT: 'staging', ALLOWED_ORIGINS: STAGING_ALLOWED_ORIGINS });
    const res = await worker.fetch(sessionStartReq(validBody), env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as SessionStartResponse;
    expect(body.success).toBe(true);
    expect(body.token!.payload.sessionId).toBe('session-A');
  });

  // ALLOWED_ORIGINS が無い行は hostname 照合が飛ぶので、testing key の拒否だけが 403 の理由になる。
  it.each([
    ['production', 'production', PRODUCTION_ALLOWED_ORIGINS],
    ['the one of wrangler.beta.toml', wranglerVar('beta', 'ENVIRONMENT'), undefined],
    ['unset', undefined, undefined],
    ['an unknown value', 'preview', undefined],
  ])(
    'rejects a testing-key result with 403 when ENVIRONMENT is %s (fail-closed)',
    async (_label, environment, allowedOrigins) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      mockTurnstileTestingKey();
      const env = makeEnv({ ENVIRONMENT: environment, ALLOWED_ORIGINS: allowedOrigins });
      const res = await worker.fetch(sessionStartReq(validBody), env);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ success: false, message: 'Turnstile verification failed' });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('testing key'), 'example.com');
    }
  );

  it('keeps the development rule for a testing-key result (no ALLOWED_ORIGINS means no hostname check)', async () => {
    mockTurnstileTestingKey();
    const env = makeEnv({ ENVIRONMENT: 'development', ALLOWED_ORIGINS: undefined });
    const res = await worker.fetch(sessionStartReq(validBody), env);
    expect(res.status).toBe(200);
  });

  it('still rejects a non-testing-key result solved on a disallowed hostname on staging', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockTurnstile(true, 'example.com');
    const env = makeEnv({ ENVIRONMENT: 'staging', ALLOWED_ORIGINS: STAGING_ALLOWED_ORIGINS });
    const res = await worker.fetch(sessionStartReq(validBody), env);
    expect(res.status).toBe(403);
  });
});

describe('handleSessionStart with a requested proofSpec (#915)', () => {
  async function issuedToken(body: unknown): Promise<Record<string, unknown> & { payload: Record<string, unknown> }> {
    const res = await worker.fetch(sessionStartReq(body), makeEnv());
    expect(res.status).toBe(200);
    return ((await res.json()) as { token: Record<string, unknown> & { payload: Record<string, unknown> } }).token;
  }

  it('issues a session-token@1 with 1,000 PoSW iterations when proofSpec is typing-proof@1', async () => {
    const token = await issuedToken({ ...validBody, proofSpec: 'typing-proof@1' });

    expect({ kind: token.payload.kind, poswIterations: token.payload.poswIterations }).toEqual({
      kind: 'session-token',
      poswIterations: 1000,
    });
  });

  it('issues a session-token@1 that the shared session-token@1 verifier accepts', async () => {
    const token = await issuedToken({ ...validBody, proofSpec: 'typing-proof@1' });
    const publicKey = await importVerifyKeyV1(registryEntry.publicKeyJwk);

    expect(await verifySessionTokenV1(token, publicKey)).toMatchObject({ valid: true });
  });

  it('issues a session-token@2 without poswIterations when proofSpec is typing-proof@2 (#1142)', async () => {
    const { payload } = await issuedToken({ ...validBody, proofSpec: 'typing-proof@2' });

    expect({
      kind: payload.kind,
      specVersion: payload.specVersion,
      proofSpec: payload.proofSpec,
      hasPoswIterations: 'poswIterations' in payload,
    }).toEqual({ kind: 'session-token', specVersion: 2, proofSpec: 'typing-proof@2', hasPoswIterations: false });
  });

  it('issues a session-token@2 that the shared session-token@2 verifier accepts', async () => {
    const token = await issuedToken({ ...validBody, proofSpec: 'typing-proof@2' });
    const publicKey = await importVerifyKeyV1(registryEntry.publicKeyJwk);

    expect(await verifySessionTokenV2(token, publicKey)).toMatchObject({ valid: true });
  });

  it('issues a session-token@2 that /api/checkpoint/sign accepts and answers with a signed-checkpoint@2', async () => {
    const token = await issuedToken({ ...validBody, proofSpec: 'typing-proof@2' });
    const kv = { get: async () => null, put: async () => {} };
    const signRequest = new Request('https://workers.test/api/checkpoint/sign', {
      method: 'POST',
      body: JSON.stringify({
        sessionId: validBody.sessionId,
        tabId: 'tab-1',
        checkpointIndex: 0,
        eventIndex: 9,
        initialEventChainHash: 'a'.repeat(64),
        chainHash: 'b'.repeat(64),
        contentHash: 'c'.repeat(64),
        previousSignedCheckpointHash: null,
        totalEventsSincePrevious: 10,
        clientTimestamp: new Date().toISOString(),
        sessionStartToken: token,
      }),
    });

    const res = await worker.fetch(signRequest, { ...makeEnv(), CHECKPOINT_SESSIONS: kv } as unknown as TestEnv);

    const { envelope } = (await res.json()) as { envelope: unknown };
    const publicKey = await importVerifyKeyV1(registryEntry.publicKeyJwk);
    expect(await verifySignedCheckpointV2(envelope, publicKey)).toMatchObject({ valid: true });
  });

  it('issues a legacy version 1 token with 10,000 PoSW iterations when proofSpec names the legacy spec', async () => {
    const token = await issuedToken({ ...validBody, proofSpec: 'legacy-typing-proof@1.2.0' });

    expect({ version: token.payload.version, poswIterations: token.payload.poswIterations }).toEqual({
      version: 1,
      poswIterations: 10000,
    });
  });

  it('issues a legacy version 1 token when proofSpec is omitted', async () => {
    const token = await issuedToken(validBody);

    expect({ version: token.payload.version, kind: token.payload.kind }).toEqual({ version: 1, kind: undefined });
  });

  it.each([['typing-proof@3'], [null], [1], [['typing-proof@1']]])(
    'returns 400 for proofSpec %j without calling Turnstile',
    async (proofSpec) => {
      let turnstileCalls = 0;
      globalThis.fetch = (async () => {
        turnstileCalls++;
        return new Response('{}');
      }) as typeof fetch;

      const res = await worker.fetch(sessionStartReq({ ...validBody, proofSpec }), makeEnv());

      expect({ status: res.status, turnstileCalls }).toEqual({ status: 400, turnstileCalls: 0 });
    }
  );
});
