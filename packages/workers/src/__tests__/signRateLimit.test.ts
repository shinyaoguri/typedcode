/**
 * /api/checkpoint/sign の、sessionId ごとの要求頻度の上限 (#1328) のテスト。
 *
 * 実体の Worker (`worker.fetch`) を通すので、応答の CORS ヘッダも本物。模擬するのは KV と、Workers の Rate Limiting の
 * binding だけ (キーごとに数え、上限に達したら断り、断った要求は数えない。本物の数は拠点ごとの概算)。鍵は使い捨てを作り、
 * 公開鍵の registry に差し込む。配信する設定 (`wrangler.<環境>.toml`) に binding があることも、ここで見る。
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_TOKEN_MAX_AGE_MS, issueSessionTokenV2 } from '@typedcode/shared/checkpoint';
import type { CheckpointPublicKey } from '@typedcode/shared/checkpoint';
import worker from '../index.js';
import type { IssuedToken } from './signingFixtures.js';
import { signRateLimit } from './wranglerConfig.js';

const hoisted = vi.hoisted(() => ({ registry: [] as unknown[] }));
vi.mock('@typedcode/shared/checkpoint', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@typedcode/shared/checkpoint')>();
  return { ...actual, CHECKPOINT_PUBLIC_KEYS: hoisted.registry as readonly CheckpointPublicKey[] };
});

const KEY_ID = 'tcp-test-rate-limit';
const ORIGIN = 'https://editor.test';
const LIMIT = 3;

let privateJwk: string;
let signer: { keyId: string; privateKey: CryptoKey };

async function tokenFor(sessionId: string, issuedAtMs = Date.now() - 60_000): Promise<IssuedToken> {
  return issueSessionTokenV2(
    { sessionId, fingerprintHash: 'f'.repeat(64) },
    {
      serverNonce: '0'.repeat(64),
      issuedAt: new Date(issuedAtMs).toISOString(),
      turnstileVerified: true,
      hostname: 'editor.test',
      action: 'session_start',
    },
    signer
  );
}

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  privateJwk = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
  signer = { keyId: KEY_ID, privateKey: pair.privateKey };
  hoisted.registry.push({
    keyId: KEY_ID,
    algorithm: 'ECDSA-P256',
    publicKeyJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
    status: 'active',
    validFrom: '2026-01-01T00:00:00.000Z',
    environment: 'staging',
  });
});

describe('request rate limit of /api/checkpoint/sign per sessionId (#1328)', () => {
  let store: Map<string, string>;
  let kvCalls: number;
  /** キー (sessionId) ごとの、通した要求の数 */
  let counts: Map<string, number>;
  let limiter: RateLimit | undefined;

  beforeEach(() => {
    store = new Map();
    kvCalls = 0;
    counts = new Map();
    limiter = {
      limit: async ({ key }) => {
        const count = counts.get(key) ?? 0;
        if (count >= LIMIT) return { success: false };
        counts.set(key, count + 1);
        return { success: true };
      },
    };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** cp `checkpointIndex` への署名を求める。`token: null` なら token を同送しない */
  async function sign(sessionId: string, checkpointIndex: number, token: IssuedToken | null) {
    const kv = {
      get: async (key: string) => {
        kvCalls++;
        const value = store.get(key);
        return value === undefined ? null : JSON.parse(value);
      },
      put: async (key: string, value: string) => {
        kvCalls++;
        store.set(key, value);
      },
    };
    const res = await worker.fetch(
      new Request('https://workers.test/api/checkpoint/sign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: ORIGIN },
        body: JSON.stringify({
          sessionId,
          tabId: 'tab-1',
          checkpointIndex,
          eventIndex: checkpointIndex * 100 + 99,
          initialEventChainHash: 'a'.repeat(64),
          chainHash: 'b'.repeat(64),
          contentHash: 'c'.repeat(64),
          previousSignedCheckpointHash: checkpointIndex === 0 ? null : 'd'.repeat(64),
          totalEventsSincePrevious: 100,
          clientTimestamp: '2026-06-04T12:00:00.000Z',
          ...(token ? { sessionStartToken: token } : {}),
        }),
      }),
      {
        CHECKPOINT_SESSIONS: kv as unknown as KVNamespace,
        CHECKPOINT_SIGNING_KEY_JWK: privateJwk,
        CHECKPOINT_SIGNING_KEY_ID: KEY_ID,
        ...(limiter ? { CHECKPOINT_SIGN_RATE_LIMITER: limiter } : {}),
        TURNSTILE_SECRET_KEY: 'unused',
        ENVIRONMENT: 'staging',
        ALLOWED_ORIGINS: ORIGIN,
      }
    );
    const { code } = (await res.json()) as { code?: string };
    return { status: res.status, code, allowOrigin: res.headers.get('Access-Control-Allow-Origin') };
  }

  /** `sessionId` の要求を上限まで通す */
  async function exhaust(sessionId: string, token: IssuedToken): Promise<void> {
    for (let index = 0; index < LIMIT; index++) {
      expect((await sign(sessionId, index, token)).status).toBe(200);
    }
  }

  it('answers 429 RATE_LIMITED with the CORS header and without touching KV once the session is over the limit', async () => {
    const token = await tokenFor('busy');
    await exhaust('busy', token);
    kvCalls = 0;

    expect(await sign('busy', LIMIT, token)).toEqual({ status: 429, code: 'RATE_LIMITED', allowOrigin: ORIGIN });
    // 冪等再送 (直前の cp と同じ内容) も数に入る
    expect((await sign('busy', LIMIT - 1, token)).code).toBe('RATE_LIMITED');
    expect(kvCalls).toBe(0);
  });

  it('keeps signing for another session', async () => {
    await exhaust('busy', await tokenFor('busy'));

    expect((await sign('calm', 0, await tokenFor('calm'))).status).toBe(200);
  });

  it('adds no log line per refused request, so that a flood does not flood the logs', async () => {
    const token = await tokenFor('busy');
    await exhaust('busy', token);
    // 通した要求の行は数えない。同じミリ秒に署名が続くと、serverTimestamp を 1ms 進めた記録 (console.warn) が出る (#226)
    vi.mocked(console.warn).mockClear();
    vi.mocked(console.error).mockClear();

    await sign('busy', LIMIT, token);

    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('answers 401 and counts nothing for a missing, invalid or expired token and for a token of another session', async () => {
    const valid = await tokenFor('busy');
    const rejected: Array<[IssuedToken | null, string]> = [
      [null, 'TOKEN_REQUIRED'],
      [{ ...valid, payload: { ...valid.payload, fingerprintHash: '0'.repeat(64) } }, 'TOKEN_INVALID'],
      [await tokenFor('busy', Date.now() - SESSION_TOKEN_MAX_AGE_MS - 60_000), 'TOKEN_EXPIRED'],
      [await tokenFor('other'), 'TOKEN_SESSION_MISMATCH'],
    ];
    for (const [token, code] of rejected) {
      expect(await sign('busy', 0, token), code).toMatchObject({ status: 401, code });
    }
    expect(counts.size).toBe(0);

    // 上限を超えたセッションでも、token の検査が先に断る
    await exhaust('busy', valid);
    for (const [token, code] of rejected) {
      expect(await sign('busy', 0, token), code).toMatchObject({ status: 401, code });
    }
  });

  it('signs without the binding', async () => {
    limiter = undefined;
    const token = await tokenFor('busy');

    for (let index = 0; index <= LIMIT; index++) {
      expect((await sign('busy', index, token)).status).toBe(200);
    }
  });

  it('signs when limit() throws, and logs the failure', async () => {
    limiter = { limit: () => Promise.reject(new Error('simulated limiter failure')) };

    expect((await sign('busy', 0, await tokenFor('busy'))).status).toBe(200);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      ['[checkpoint] rate limit check failed (signing anyway):', new Error('simulated limiter failure')],
    ]);
  });
});

describe('the rate limit binding in the deployed configs (#1328)', () => {
  const environments = ['staging', 'beta', 'production'] as const;

  it('allows 600 requests per 60 seconds in every environment', () => {
    for (const environment of environments) {
      expect(signRateLimit(environment), environment).toMatchObject({ limit: 600, period: 60 });
    }
  });

  it('uses a different namespace_id in each environment, because the same id shares the counts', () => {
    const ids = environments.map((environment) => signRateLimit(environment).namespaceId);
    expect(new Set(ids).size).toBe(environments.length);
  });
});
