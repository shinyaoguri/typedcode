/**
 * 記録の保存先の切り替え (`CHECKPOINT_STORE`。ADR-1416 / #1453) を、実体の Worker (`worker.fetch`) から見るテスト。
 *
 * 模擬するのは KV と Durable Object の実行環境だけ。オブジェクトの中身は本物の `CheckpointSession` を、模擬の保存先の上で動かす。
 * 配信する設定 (`wrangler.<環境>.toml`) に、値に見合う binding と class の宣言があることも、ここで見る。
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckpointPublicKey, SessionStartToken, SignedCheckpointInput } from '@typedcode/shared/checkpoint';
import worker, { CheckpointSession } from '../index.js';
import type { IssuedCheckpointEnvelope } from '../signingDecisions.js';
import type { CheckpointSessionNamespace } from '../sessionSigning.js';
import { FakeSessionStorage } from './fakeSessionStorage.js';
import { checkpointInput, createSigningFixture, type SigningFixture } from './signingFixtures.js';
import { checkpointStoreConfig } from './wranglerConfig.js';

const hoisted = vi.hoisted(() => ({ registry: [] as unknown[] }));
vi.mock('@typedcode/shared/checkpoint', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@typedcode/shared/checkpoint')>();
  return { ...actual, CHECKPOINT_PUBLIC_KEYS: hoisted.registry as readonly CheckpointPublicKey[] };
});

type Env = Parameters<typeof worker.fetch>[1];

const SESSION = 'session-under-test';
const RECORD_KEY = `session:${SESSION}:tab-1`;
const THIRTY_DAYS_S = 30 * 24 * 3600;

/** 200 なら `envelope`、断られたら `code` と `error` */
interface SignBody {
  envelope?: IssuedCheckpointEnvelope;
  code?: string;
}

/** 読み書きを順に控える KV */
class RecordingKv {
  readonly store = new Map<string, string>();
  operations: string[] = [];
  failPuts = false;

  async get(key: string): Promise<unknown> {
    this.operations.push(`get ${key}`);
    return JSON.parse(this.store.get(key) ?? 'null');
  }

  async put(key: string, value: string, options: { expirationTtl: number }): Promise<void> {
    this.operations.push(`put ${key} ttl=${options.expirationTtl}`);
    if (this.failPuts) throw new Error('simulated KV write failure');
    this.store.set(key, value);
  }
}

/** 名前ごとに本物の `CheckpointSession` を 1 つ持つ binding */
class FakeNamespace implements CheckpointSessionNamespace {
  /** `getByName` の引数。stub を作り直していることの検査にも使う */
  stubsFor: string[] = [];
  failNextCall: Error | null = null;
  private readonly objects = new Map<string, CheckpointSession>();

  constructor(private readonly env: () => Env) {}

  getByName(name: string): ReturnType<CheckpointSessionNamespace['getByName']> {
    this.stubsFor.push(name);
    const failure = this.failNextCall;
    this.failNextCall = null;
    let object = this.objects.get(name);
    if (!object) {
      const ctx = { storage: new FakeSessionStorage() } as unknown as DurableObjectState;
      object = new CheckpointSession(ctx, this.env());
      this.objects.set(name, object);
    }
    const target = object;
    return {
      sign: async (request) => {
        if (failure) throw failure;
        // RPC と同じく、要求も結果も複製して渡す
        return structuredClone(await target.sign(structuredClone(request)));
      },
    };
  }
}

describe('where the signing records are kept', () => {
  let fixture: SigningFixture;
  let token: SessionStartToken;
  let kv: RecordingKv;
  let objects: FakeNamespace;
  let env: Env;
  let logged: () => string;

  beforeAll(async () => {
    fixture = await createSigningFixture('tcp-test-store');
    hoisted.registry.push(...fixture.registry);
    token = await fixture.tokenFor(SESSION);
  });

  beforeEach(() => {
    kv = new RecordingKv();
    objects = new FakeNamespace(() => env);
    env = {
      ENVIRONMENT: 'staging',
      TURNSTILE_SECRET_KEY: 'unused',
      CHECKPOINT_SESSIONS: kv as unknown as KVNamespace,
      CHECKPOINT_SESSION_OBJECTS: objects,
      CHECKPOINT_STORE: 'durable-object',
      CHECKPOINT_SIGNING_KEY_ID: fixture.keyId,
      CHECKPOINT_SIGNING_KEY_JWK: fixture.privateJwk,
    };
    const spies = [
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
    ];
    logged = () => spies.flatMap((spy) => spy.mock.calls.flat().map(String)).join('\n');
  });

  afterEach(() => vi.restoreAllMocks());

  async function sign(overrides: Partial<SignedCheckpointInput> = {}, sessionStartToken: unknown = token) {
    const response = await worker.fetch(
      new Request('https://workers.test/api/checkpoint/sign', {
        method: 'POST',
        body: JSON.stringify({ ...checkpointInput(overrides), sessionStartToken }),
      }),
      env
    );
    return { status: response.status, body: (await response.json()) as SignBody };
  }

  describe.each([
    ['unset', undefined],
    ['"kv"', 'kv'],
  ])('CHECKPOINT_STORE %s', (_name, store) => {
    beforeEach(() => {
      env.CHECKPOINT_STORE = store;
    });

    it('never calls the object and reads and writes KV as before', async () => {
      expect((await sign()).status).toBe(200);
      expect(kv.operations).toEqual([
        `get ${RECORD_KEY}`,
        `get tabs:${SESSION}`,
        `put ${RECORD_KEY} ttl=${THIRTY_DAYS_S}`,
        `put tabs:${SESSION} ttl=${THIRTY_DAYS_S}`,
      ]);
      kv.operations = [];
      expect((await sign({ checkpointIndex: 1 })).status).toBe(200);
      expect(kv.operations).toEqual([`get ${RECORD_KEY}`, `put ${RECORD_KEY} ttl=${THIRTY_DAYS_S}`]);
      expect(objects.stubsFor).toEqual([]);
    });
  });

  describe('CHECKPOINT_STORE "durable-object"', () => {
    it('writes only the first signature of a tab to KV, under the same key and lifetime and without a tab registry', async () => {
      const first = await sign();
      expect(first.status).toBe(200);
      // オブジェクトが移行のために 1 回読み、Worker が控えを 1 回書く
      expect(kv.operations).toEqual([`get ${RECORD_KEY}`, `put ${RECORD_KEY} ttl=${THIRTY_DAYS_S}`]);
      expect(JSON.parse(kv.store.get(RECORD_KEY)!)).toMatchObject({
        signedCount: 1,
        lastEnvelope: first.body.envelope,
      });

      kv.operations = [];
      expect((await sign({ checkpointIndex: 1 })).status).toBe(200);
      expect(kv.operations).toEqual([]);
    });

    it('returns only the envelope, as the KV path does', async () => {
      expect(Object.keys((await sign()).body)).toEqual(['envelope']);
    });

    it('addresses the object by sessionId with a new stub per request', async () => {
      await sign();
      await sign({ tabId: 'tab-2' });
      expect(objects.stubsFor).toEqual([SESSION, SESSION]);
    });

    it('still returns the signature when the KV copy fails, and logs it without the ids', async () => {
      kv.failPuts = true;
      expect((await sign()).status).toBe(200);
      expect(logged()).toContain('backup to KV failed');
      expect(logged()).not.toMatch(/session-under-test|tab-1/);
      expect((await sign({ checkpointIndex: 1 })).status).toBe(200);
    });

    it('answers 503 when the object fails, logs it without the ids, and the same request then succeeds', async () => {
      objects.failNextCall = new Error('Durable Object reset because its code was updated.');
      expect(await sign()).toEqual({
        status: 503,
        body: {
          error: 'Failed to read session state; retry the signing request',
          code: 'SESSION_STATE_UNAVAILABLE',
        },
      });
      expect(logged()).toContain('signing session object failed');
      expect(logged()).not.toMatch(/session-under-test|tab-1/);
      expect((await sign()).status).toBe(200);
    });

    it('passes on a refusal by the object and logs its warning in the Worker', async () => {
      const refused = await sign({ checkpointIndex: 1 });
      expect(refused).toMatchObject({ status: 409, body: { code: 'SESSION_RECORD_MISSING' } });
      expect(Object.keys(refused.body).sort()).toEqual(['code', 'error', 'serverTimestamp']);
      expect(logged()).toContain('session record missing');
      expect(kv.store.size).toBe(0);
    });

    it('does not wake the object for a request without a valid token or over the rate limit', async () => {
      expect((await sign({}, null)).status).toBe(401);
      env.CHECKPOINT_SIGN_RATE_LIMITER = { limit: async () => ({ success: false }) };
      expect(await sign()).toMatchObject({ status: 429, body: { code: 'RATE_LIMITED' } });
      expect(objects.stubsFor).toEqual([]);
    });
  });

  it('continues with the same firstSeenAt from KV to the object, back to KV, and to the object again', async () => {
    const stores = ['kv', 'durable-object', 'kv', 'durable-object'];
    const firstSeenAt = new Set<string | undefined>();
    // タブ 1 は KV で始まり、タブ 2 はオブジェクトで始まる (切り戻しは、KV の控えから続く)
    for (const [i, store] of stores.entries()) {
      env.CHECKPOINT_STORE = store;
      const response = await sign({ checkpointIndex: i });
      expect(response.status).toBe(200);
      firstSeenAt.add(response.body.envelope?.payload.firstSeenAt);
    }
    expect(firstSeenAt.size).toBe(1);

    const started = await sign({ tabId: 'tab-2' });
    env.CHECKPOINT_STORE = 'kv';
    const continued = await sign({ tabId: 'tab-2', checkpointIndex: 1 });
    expect(continued.status).toBe(200);
    expect(continued.body.envelope?.payload.firstSeenAt).toBe(started.body.envelope?.payload.firstSeenAt);
  });

  it.each([
    ['an unknown value', { CHECKPOINT_STORE: 'durable_object' }],
    ['an empty value', { CHECKPOINT_STORE: '' }],
    ['"durable-object" without its binding', { CHECKPOINT_SESSION_OBJECTS: undefined }],
  ])('refuses to sign with %s instead of falling back to KV', async (_name, overrides) => {
    env = { ...env, ...overrides };
    expect(await sign()).toMatchObject({ status: 503, body: { code: 'SESSION_STATE_UNAVAILABLE' } });
    expect(kv.operations).toEqual([]);
    expect(objects.stubsFor).toEqual([]);
    expect(logged()).toContain('CHECKPOINT_STORE');
  });

  it.each([
    [{ CHECKPOINT_STORE: undefined }, 'kv'],
    [{ CHECKPOINT_STORE: 'kv' }, 'kv'],
    [{ CHECKPOINT_STORE: 'durable-object' }, 'durable-object'],
    [{ CHECKPOINT_STORE: 'other' }, 'misconfigured'],
    [{ CHECKPOINT_SESSION_OBJECTS: undefined }, 'misconfigured'],
  ])('reports the store in use on /health (%o)', async (overrides, checkpointStore) => {
    const response = await worker.fetch(new Request('https://workers.test/health'), { ...env, ...overrides });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ok', checkpointStore });
  });
});

describe('store settings of the deployed environments (ADR-1416 stage 1)', () => {
  it.each(['staging', 'beta'] as const)('signs with the declared object class on %s', (environment) => {
    expect(checkpointStoreConfig(environment)).toEqual({
      store: 'durable-object',
      binding: { name: 'CHECKPOINT_SESSION_OBJECTS', className: CheckpointSession.name },
      exports: { [CheckpointSession.name]: { type: '"durable-object"', storage: '"sqlite"' } },
    });
  });

  // class を足した配信より前へは戻せないので、production は宣言だけの配信 (値は kv) から始める
  it('declares the object class on production but still signs with KV', () => {
    expect(checkpointStoreConfig('production')).toEqual({
      store: 'kv',
      binding: { name: 'CHECKPOINT_SESSION_OBJECTS', className: CheckpointSession.name },
      exports: { [CheckpointSession.name]: { type: '"durable-object"', storage: '"sqlite"' } },
    });
  });
});
