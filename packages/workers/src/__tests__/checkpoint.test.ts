/**
 * /api/checkpoint/sign ハンドラのテスト。
 *
 * テスト戦略 (ADR-0003 を参照):
 * - shared の検証ロジック (validateSignedCheckpointInput, isIdempotentSigningRetry,
 *   createSignedCheckpointEnvelope) は実体を呼ぶ。
 * - KV と CorsResponder のみ in-memory モックする。
 * - 署名鍵は ECDSA-P256 で都度生成し、その公開鍵を注入 registry (第 4 引数) に載せる。
 *   getSigningKey は env の秘密 JWK が registry の公開鍵と対であることを検査する (#285) ので、
 *   env には registry と対の秘密 JWK を渡す (「偽の鍵ペアでもフローは通る」前提は成り立たない)。
 * - sessionStartToken (ADR-0027) も同じ鍵対で作り、同じ registry で信頼させる。
 *
 * Node 24 が webcrypto を global crypto.subtle として提供するため、setup file 不要。
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createSessionStartToken, verifyCheckpointSignature } from '@typedcode/shared/checkpoint';
import { SESSION_TOKEN_MAX_AGE_MS } from '@typedcode/shared/checkpoint';
import {
  computeCheckpointLinkHashV1,
  importVerifyKeyV1,
  issueSessionTokenV1,
  verifySignedCheckpointV1,
} from '@typedcode/shared/checkpoint';
import type { CheckpointPublicKey, SessionStartToken, SignedCheckpointInput } from '@typedcode/shared/checkpoint';
import type { SessionTokenPayloadV1, SignedCheckpointPayloadV1, SignedEnvelopeV1 } from '@typedcode/shared/checkpoint';
import { handleSignCheckpoint, type CheckpointEnv } from '../checkpoint.js';

// ---------- 共通ヘルパ ----------

/**
 * テスト全体の基準時刻 (#227)。ハンドラの `Date.now()` は各テストでこの時刻に固定し、
 * fixture token の `issuedAt` もここから作る。固定の `issuedAt` と実時計を並べると、
 * 時間の経過で token が max-age を超えて全テストが TOKEN_EXPIRED になる。
 * #226 のクランプのテスト (T0) も同じ基準を使う。
 */
const NOW_MS = Date.parse('2026-06-04T12:00:00.000Z');

/**
 * ADR-0027: sign は sessionStartToken 前提。token の署名は実検証されるので、
 * テストでは自前の鍵対で本物の token を作り、公開鍵を registry 注入で信頼させる。
 */
const TOKEN_KEY_ID = 'tcp-test-token-key';
let tokenRegistry: readonly CheckpointPublicKey[];
/** TOKEN_KEY_ID の公開鍵と対になる秘密 JWK (env.CHECKPOINT_SIGNING_KEY_JWK に入れる) */
let tokenPrivateJwk: string;
/** token を作る署名者 (期限切れ / 期限内の境界テストで issuedAt を変えた token を作るのに使う) */
let tokenSigner: { keyId: string; privateKey: CryptoKey };
let validToken: SessionStartToken;
let foreignSessionToken: SessionStartToken; // 別 sessionId に発行された token
let forgedToken: SessionStartToken; // registry に居ない鍵で署名された token

beforeAll(async () => {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  tokenPrivateJwk = JSON.stringify(await crypto.subtle.exportKey('jwk', keyPair.privateKey));
  tokenRegistry = [
    {
      keyId: TOKEN_KEY_ID,
      algorithm: 'ECDSA-P256',
      publicKeyJwk: await crypto.subtle.exportKey('jwk', keyPair.publicKey),
      status: 'active',
      validFrom: '2026-01-01T00:00:00.000Z',
      environment: 'production',
    },
  ];
  const serverContext = {
    serverNonce: '0'.repeat(64),
    issuedAt: new Date(NOW_MS - 60_000).toISOString(),
    turnstileVerified: true,
    hostname: 'workers.test',
    action: 'session_start',
  };
  const signer = { keyId: TOKEN_KEY_ID, privateKey: keyPair.privateKey };
  tokenSigner = signer;
  validToken = await createSessionStartToken(
    { sessionId: 'test-session', fingerprintHash: 'f'.repeat(64) },
    serverContext,
    signer
  );
  foreignSessionToken = await createSessionStartToken(
    { sessionId: 'other-session', fingerprintHash: 'f'.repeat(64) },
    serverContext,
    signer
  );

  const forgedPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  forgedToken = await createSessionStartToken(
    { sessionId: 'test-session', fingerprintHash: 'f'.repeat(64) },
    serverContext,
    { keyId: 'tcp-unregistered', privateKey: forgedPair.privateKey }
  );
});

/** in-memory KV モック (KVNamespace の最小サブセット) */
class MockKV {
  store = new Map<string, string>();
  failNextPut = false;
  failNextGet = false;
  /** get / put の呼び出し回数 (「KV に触れない」ことの検査用) */
  getCount = 0;
  putCount = 0;

  async get<T = unknown>(key: string, type?: 'json' | 'text'): Promise<T | null> {
    this.getCount++;
    if (this.failNextGet) {
      this.failNextGet = false;
      throw new Error('simulated KV read failure');
    }
    const v = this.store.get(key);
    if (v === undefined) return null;
    return type === 'json' ? (JSON.parse(v) as T) : (v as unknown as T);
  }
  async put(key: string, value: string): Promise<void> {
    this.putCount++;
    if (this.failNextPut) {
      this.failNextPut = false;
      throw new Error('simulated KV write failure');
    }
    this.store.set(key, value);
  }
  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

const responder = { cors: () => ({}) };

/** per-session タブ台帳の KV キー (#297: record の `session:` 名前空間から分離) */
const TAB_REGISTRY_KEY = 'tabs:test-session';

/** registry の公開鍵と**対にならない**秘密 JWK (鍵差し替えガード SIGNING_KEY_MISMATCH 用) */
async function freshKeyPair(): Promise<{ privateJwk: string; publicJwk: JsonWebKey }> {
  const keyPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    privateJwk: JSON.stringify(await crypto.subtle.exportKey('jwk', keyPair.privateKey)),
    publicJwk: await crypto.subtle.exportKey('jwk', keyPair.publicKey),
  };
}

function makeInput(overrides: Partial<SignedCheckpointInput> = {}): SignedCheckpointInput {
  return {
    sessionId: 'test-session',
    tabId: 'tab-1',
    checkpointIndex: 0,
    eventIndex: 99,
    initialEventChainHash: 'a'.repeat(64),
    chainHash: 'b'.repeat(64),
    contentHash: 'c'.repeat(64),
    previousSignedCheckpointHash: null,
    totalEventsSincePrevious: 100,
    clientTimestamp: '2026-06-04T12:00:00.000Z',
    ...overrides,
  };
}

/**
 * sign リクエストを作る。ADR-0027 で token 必須になったため、object body には
 * validToken を既定で同送する。`token: null` で意図的に外し、任意の token に差し替え可。
 */
function makeRequest(body: unknown, token: SessionStartToken | null = validToken): Request {
  const finalBody =
    typeof body === 'string' || body === null || typeof body !== 'object'
      ? body
      : { ...(body as Record<string, unknown>), ...(token ? { sessionStartToken: token } : {}) };
  return new Request('https://workers.test/api/checkpoint/sign', {
    method: 'POST',
    body: typeof finalBody === 'string' ? finalBody : JSON.stringify(finalBody),
    headers: { 'Content-Type': 'application/json' },
  });
}

interface SignResponseBody {
  envelope: {
    payload: { firstSeenAt: string; serverTimestamp: string };
    signature: string;
    keyId: string;
  };
}

interface ErrorResponseBody {
  error: string;
  code: string;
}

// ---------- テスト本体 ----------

describe('handleSignCheckpoint', () => {
  let kv: MockKV;
  let env: CheckpointEnv;

  beforeEach(async () => {
    // Date だけを偽装する (crypto.subtle の非同期処理は実時間のまま動く)
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW_MS);
    kv = new MockKV();
    env = {
      CHECKPOINT_SESSIONS: kv as unknown as KVNamespace,
      CHECKPOINT_SIGNING_KEY_JWK: tokenPrivateJwk,
      CHECKPOINT_SIGNING_KEY_ID: TOKEN_KEY_ID,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** ADR-0027: 全テストで token 検証 registry を注入して呼ぶ共通ラッパー */
  const sign = (
    request: Request,
    targetEnv: CheckpointEnv = env,
    registry: readonly CheckpointPublicKey[] = tokenRegistry
  ) => handleSignCheckpoint(request, targetEnv, responder, registry);

  it('signs a fresh checkpoint and stores session state', async () => {
    const res = await sign(makeRequest(makeInput()));
    expect(res.status).toBe(200);
    const body = (await res.json()) as SignResponseBody;
    expect(body.envelope.keyId).toBe(TOKEN_KEY_ID);
    expect(body.envelope.signature).toMatch(/^[0-9a-f]+$/);
    expect(kv.store.has('session:test-session:tab-1')).toBe(true);
  });

  it('signs checkpointIndex 0 independently for two tabs in the same session (multi-tab, H4)', async () => {
    // 同一 sessionId・別 tabId・同じ checkpointIndex 0。タブ毎に KV をキーイングするので
    // どちらも CHECKPOINT_CONFLICT / NON_MONOTONIC にならず署名される (class モードの N 問タブ対策)。
    const resA = await sign(makeRequest(makeInput({ tabId: 'tab-1', checkpointIndex: 0 })));
    const resB = await sign(makeRequest(makeInput({ tabId: 'tab-2', checkpointIndex: 0 })));
    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    expect(kv.store.has('session:test-session:tab-1')).toBe(true);
    expect(kv.store.has('session:test-session:tab-2')).toBe(true);
  });

  it('returns CACHED envelope on identical retry (idempotency, ADR-0003)', async () => {
    const input = makeInput({ clientTimestamp: '2026-06-04T12:00:00.000Z' });
    const res1 = await sign(makeRequest(input));
    const body1 = (await res1.json()) as SignResponseBody;

    // ネットワーク再送相当: clientTimestamp だけ違う、他は同一
    const retryInput = { ...input, clientTimestamp: '2026-06-04T12:00:05.000Z' };
    const res2 = await sign(makeRequest(retryInput));
    const body2 = (await res2.json()) as SignResponseBody;

    expect(res2.status).toBe(200);
    // 同じ signature が返る = 再署名されていない (冪等)
    expect(body2.envelope.signature).toBe(body1.envelope.signature);
    expect(body2.envelope.payload.serverTimestamp).toBe(body1.envelope.payload.serverTimestamp);
  });

  it('returns CHECKPOINT_CONFLICT for same index with different content', async () => {
    await sign(makeRequest(makeInput({ chainHash: 'a'.repeat(64) })));

    const res = await sign(
      makeRequest(makeInput({ chainHash: 'd'.repeat(64) })) // 同じ index, 違う chainHash
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('CHECKPOINT_CONFLICT');
  });

  it('rejects non-monotonic checkpointIndex with NON_MONOTONIC', async () => {
    await sign(makeRequest(makeInput({ checkpointIndex: 0 })));
    expect((await sign(makeRequest(makeInput({ checkpointIndex: 5 })))).status).toBe(200);

    const res = await sign(makeRequest(makeInput({ checkpointIndex: 3 })));
    expect(res.status).toBe(409);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('NON_MONOTONIC');
  });

  it('refuses a non-first checkpoint without a session record and writes nothing (SESSION_RECORD_MISSING, #1010)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const res = await sign(makeRequest(makeInput({ checkpointIndex: 1 })));
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: 'SESSION_RECORD_MISSING',
        serverTimestamp: new Date(NOW_MS).toISOString(),
      });
      // 署名も保存もしない (別の firstSeenAt の record を作ると、次の cp が衝突し続ける)
      expect(kv.putCount).toBe(0);
      // ログに ID を出さない (docs/runbook.md)
      const logText = warnSpy.mock.calls.flat().map(String).join('\n');
      expect(logText).toContain('session record missing');
      expect(logText).not.toContain('test-session');
      expect(logText).not.toContain('tab-1');
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('signs the next checkpoint when index advances', async () => {
    await sign(makeRequest(makeInput({ checkpointIndex: 0 })));

    const res = await sign(
      makeRequest(
        makeInput({
          checkpointIndex: 1,
          previousSignedCheckpointHash: 'e'.repeat(64),
        })
      )
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as SignResponseBody;
    expect(body.envelope.signature).toMatch(/^[0-9a-f]+$/);
  });

  it('preserves firstSeenAt across multiple checkpoints (anti-replay anchor)', async () => {
    const res1 = await sign(makeRequest(makeInput({ checkpointIndex: 0 })));
    const body1 = (await res1.json()) as SignResponseBody;

    const res2 = await sign(
      makeRequest(makeInput({ checkpointIndex: 1, previousSignedCheckpointHash: 'f'.repeat(64) }))
    );
    const body2 = (await res2.json()) as SignResponseBody;

    expect(body2.envelope.payload.firstSeenAt).toBe(body1.envelope.payload.firstSeenAt);
  });

  it('returns SIGNING_KEY_NOT_CONFIGURED when JWK env is missing', async () => {
    const brokenEnv: CheckpointEnv = { ...env, CHECKPOINT_SIGNING_KEY_JWK: undefined };
    const res = await sign(makeRequest(makeInput()), brokenEnv);
    expect(res.status).toBe(500);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('SIGNING_KEY_NOT_CONFIGURED');
  });

  it('returns SIGNING_KEY_UNKNOWN for keyId not in registry', async () => {
    const wrongEnv: CheckpointEnv = { ...env, CHECKPOINT_SIGNING_KEY_ID: 'tcp-999999-deadbe' };
    const res = await sign(makeRequest(makeInput()), wrongEnv);
    expect(res.status).toBe(500);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('SIGNING_KEY_UNKNOWN');
  });

  it('returns SCHEMA_INVALID for malformed JSON', async () => {
    const res = await sign(makeRequest('{ "broken'));
    expect(res.status).toBe(400);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('SCHEMA_INVALID');
  });

  it('returns SCHEMA_INVALID for missing required fields', async () => {
    const res = await sign(makeRequest({ sessionId: 'x' }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('SCHEMA_INVALID');
  });

  it('returns SCHEMA_INVALID for a non-hex chainHash', async () => {
    const res = await sign(makeRequest(makeInput({ chainHash: 'not-a-valid-sha256' })));
    expect(res.status).toBe(400);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('SCHEMA_INVALID');
  });

  it('returns SCHEMA_INVALID when Content-Length exceeds the body size limit', async () => {
    const req = new Request('https://workers.test/api/checkpoint/sign', {
      method: 'POST',
      body: JSON.stringify(makeInput()),
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(8 * 1024 + 1) },
    });
    const res = await sign(req);
    expect(res.status).toBe(400);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('SCHEMA_INVALID');
  });

  it('rejects an oversized body even when Content-Length is understated (real-byte guard)', async () => {
    // Content-Length を小さく詐称しても、実バイト長で上限を強制する。
    const oversized = JSON.stringify({ ...makeInput(), pad: 'x'.repeat(9000) });
    const req = new Request('https://workers.test/api/checkpoint/sign', {
      method: 'POST',
      body: oversized,
      headers: { 'Content-Type': 'application/json', 'Content-Length': '10' },
    });
    const res = await sign(req);
    expect(res.status).toBe(400);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('SCHEMA_INVALID');
  });

  it('returns SESSION_LIMIT_EXCEEDED when signedCount is at cap', async () => {
    // signedCount を上限に達した状態で事前注入
    kv.store.set(
      'session:test-session:tab-1',
      JSON.stringify({
        firstSeenAt: '2026-01-01T00:00:00.000Z',
        lastCheckpointIndex: 100,
        lastServerTimestamp: '2026-01-01T00:00:00.000Z',
        signedCount: 50_000,
      })
    );
    const res = await sign(makeRequest(makeInput({ checkpointIndex: 101 })));
    expect(res.status).toBe(429);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('SESSION_LIMIT_EXCEEDED');
  });

  it('rejects with SESSION_STATE_UNAVAILABLE when the KV read fails (must not fork firstSeenAt)', async () => {
    // 既存セッションを固定してから read を失敗させる。read 失敗を「existing = null」と
    // 混同すると既存セッションに別の firstSeenAt で署名し proof 全体が無効化される (#151/#153)。
    const res1 = await sign(makeRequest(makeInput()));
    expect(res1.status).toBe(200);

    kv.failNextGet = true;
    const res2 = await sign(
      makeRequest(makeInput({ checkpointIndex: 1, previousSignedCheckpointHash: 'e'.repeat(64) }))
    );
    expect(res2.status).toBe(503);
    const body = (await res2.json()) as ErrorResponseBody;
    expect(body.code).toBe('SESSION_STATE_UNAVAILABLE');
  });

  it('rejects with SESSION_PERSIST_FAILED when the FIRST KV write fails', async () => {
    // 初回 checkpoint の KV 書き込み失敗は致命的: firstSeenAt が固定されないまま
    // envelope を返すと、次回リクエストで別の firstSeenAt が確定し proof 全体が
    // 無効化される。よって署名済み envelope は返さずクライアントにリトライさせる。
    // 失敗の原因はログに残す (#1005: 黙って捨てると KV の上限に当たったことが分からない)。
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      kv.failNextPut = true;
      const res = await sign(makeRequest(makeInput()));
      expect(res.status).toBe(503);
      const body = (await res.json()) as ErrorResponseBody;
      expect(body.code).toBe('SESSION_PERSIST_FAILED');
      // 状態は永続化されていない
      expect(kv.store.has('session:test-session:tab-1')).toBe(false);
      expect(errorSpy).toHaveBeenCalledWith(
        '[checkpoint] initial session record write failed:',
        expect.objectContaining({ message: 'simulated KV write failure' })
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('still returns envelope when a LATER KV write fails (firstSeenAt already locked)', async () => {
    // 初回は成功させて firstSeenAt を KV に固定する
    const res1 = await sign(makeRequest(makeInput({ checkpointIndex: 0 })));
    expect(res1.status).toBe(200);
    expect(kv.store.has('session:test-session:tab-1')).toBe(true);

    // 2 回目の書き込みだけ失敗させる。firstSeenAt は既に固定済みなので
    // best-effort で envelope を返してよい (graceful degradation)。
    // 200 のままでも、失敗の原因はログに残す (#1005)。
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      kv.failNextPut = true;
      const res2 = await sign(
        makeRequest(makeInput({ checkpointIndex: 1, previousSignedCheckpointHash: 'e'.repeat(64) }))
      );
      expect(res2.status).toBe(200);
      const body = (await res2.json()) as SignResponseBody;
      expect(body.envelope.signature).toMatch(/^[0-9a-f]+$/);
      expect(errorSpy).toHaveBeenCalledWith(
        '[checkpoint] session record write failed (best-effort):',
        expect.objectContaining({ message: 'simulated KV write failure' })
      );
    } finally {
      errorSpy.mockRestore();
    }
  });

  // ---------- KV の結果の見分け方 (#1012) ----------
  //
  // 「認証も /health も通るのに署名が届かない」(#1005) を、運用では HTTP ステータス・エラーコード・Workers のログの
  // 組で切り分ける (docs/runbook.md)。正常・KV の読み取り失敗・初回の保存失敗・後続の保存失敗の 4 つがその組で
  // 互いに区別でき、後続の保存失敗は応答 (200 + envelope) では正常と同じで、ログ (#1006) だけで見分けられることを固定する。

  describe('telling KV outcomes apart (#1012)', () => {
    type Outcome = 'normal' | 'read-failure' | 'first-write-failure' | 'later-write-failure';

    interface Observed {
      status: number;
      code: string | null;
      hasEnvelope: boolean;
      /** `[checkpoint] ` で始まる console.error の 1 つ目の引数 (原因の文言を除いた固定部分) */
      logs: string[];
    }

    /**
     * 新しい KV で、指定した結果になる署名を 1 回行って見え方を返す。初回の保存失敗は 1 つ目の署名
     * (checkpointIndex 0) が対象。それ以外は 1 つ目を正常に済ませ、2 つ目 (checkpointIndex 1) を対象にする。
     * `logText` は console.error の全引数を文字列にしたもの (ログに何が載るかの検査用)。
     */
    async function observe(outcome: Outcome): Promise<Observed & { logText: string }> {
      kv = new MockKV();
      env = { ...env, CHECKPOINT_SESSIONS: kv as unknown as KVNamespace };
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        let request = makeRequest(makeInput());
        if (outcome === 'first-write-failure') {
          kv.failNextPut = true;
        } else {
          const first = await sign(makeRequest(makeInput()));
          expect(first.status).toBe(200);
          errorSpy.mockClear();
          request = makeRequest(makeInput({ checkpointIndex: 1, previousSignedCheckpointHash: 'e'.repeat(64) }));
          if (outcome === 'read-failure') kv.failNextGet = true;
          if (outcome === 'later-write-failure') kv.failNextPut = true;
        }
        const res = await sign(request);
        const body = (await res.json()) as Partial<SignResponseBody & ErrorResponseBody>;
        const calls = errorSpy.mock.calls;
        return {
          status: res.status,
          code: body.code ?? null,
          hasEnvelope: body.envelope !== undefined,
          logs: calls.map((args) => String(args[0])).filter((first) => first.startsWith('[checkpoint] ')),
          logText: calls
            .map((args) => args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '))
            .join('\n'),
        };
      } finally {
        errorSpy.mockRestore();
      }
    }

    it('distinguishes normal, KV read failure, first write failure and later write failure by status, code and log', async () => {
      const expected: Record<Outcome, Observed> = {
        normal: { status: 200, code: null, hasEnvelope: true, logs: [] },
        'read-failure': {
          status: 503,
          code: 'SESSION_STATE_UNAVAILABLE',
          hasEnvelope: false,
          logs: ['[checkpoint] KV read failed:'],
        },
        'first-write-failure': {
          status: 503,
          code: 'SESSION_PERSIST_FAILED',
          hasEnvelope: false,
          logs: ['[checkpoint] initial session record write failed:'],
        },
        // 応答は正常と同じ (200 + envelope)。違いはログだけ
        'later-write-failure': {
          status: 200,
          code: null,
          hasEnvelope: true,
          logs: ['[checkpoint] session record write failed (best-effort):'],
        },
      };
      const observed: Partial<Record<Outcome, Observed>> = {};
      for (const outcome of Object.keys(expected) as Outcome[]) {
        const { logText: _, ...seen } = await observe(outcome);
        observed[outcome] = seen;
      }
      expect(observed).toEqual(expected);
      // どの 2 つも同じ見え方にならない
      expect(new Set(Object.values(observed).map((o) => JSON.stringify(o))).size).toBe(4);
    });

    it('leaves the stored record at the previous checkpoint after a later write failure', async () => {
      await observe('later-write-failure');
      const stored = JSON.parse(kv.store.get('session:test-session:tab-1')!) as {
        lastCheckpointIndex: number;
        signedCount: number;
      };
      // 応答は index 1 の envelope だが、record は index 0 のまま (次に書けた署名で追従する。kv.md)
      expect(stored.lastCheckpointIndex).toBe(0);
      expect(stored.signedCount).toBe(1);
    });

    it('keeps the sessionId and tabId out of the KV failure logs', async () => {
      // 運用の記録にログを写すとき、利用者を特定できる値が混ざらない (docs/runbook.md)
      for (const outcome of ['read-failure', 'first-write-failure', 'later-write-failure'] as const) {
        const { logText } = await observe(outcome);
        expect(logText, outcome).toContain('[checkpoint] ');
        expect(logText, outcome).not.toContain('test-session');
        expect(logText, outcome).not.toContain('tab-1');
      }
    });
  });

  // ---------- sessionStartToken 前提化 (ADR-0027 / #136) ----------

  it('rejects a request without a sessionStartToken and pays no KV cost (TOKEN_REQUIRED)', async () => {
    const res = await sign(makeRequest(makeInput(), null));
    expect(res.status).toBe(401);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('TOKEN_REQUIRED');
    // 無認証リクエストは KV に一切触れない (write 増幅 DoS を成立させない)
    expect(kv.store.size).toBe(0);
  });

  it('rejects a token signed by a key outside the registry (TOKEN_INVALID)', async () => {
    const res = await sign(makeRequest(makeInput(), forgedToken));
    expect(res.status).toBe(401);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('TOKEN_INVALID');
    expect(kv.store.size).toBe(0);
  });

  it('rejects a token whose payload was tampered after signing (TOKEN_INVALID)', async () => {
    const tampered = {
      ...validToken,
      payload: { ...validToken.payload, fingerprintHash: '0'.repeat(64) },
    };
    const res = await sign(makeRequest(makeInput(), tampered as SessionStartToken));
    expect(res.status).toBe(401);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('TOKEN_INVALID');
  });

  it('rejects a structurally broken token without throwing (TOKEN_INVALID)', async () => {
    const broken = { payload: {}, signature: 'zz', keyId: TOKEN_KEY_ID } as unknown as SessionStartToken;
    const res = await sign(makeRequest(makeInput(), broken));
    expect(res.status).toBe(401);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('TOKEN_INVALID');
  });

  it('rejects a valid token issued for a different sessionId (TOKEN_SESSION_MISMATCH)', async () => {
    // 攻撃モデル: Turnstile 1 回で得た token を使い回して新規 sessionId を連打する。
    // token.payload.sessionId と input.sessionId の一致要求がこれを塞ぐ。
    const res = await sign(makeRequest(makeInput(), foreignSessionToken));
    expect(res.status).toBe(401);
    const body = (await res.json()) as ErrorResponseBody;
    expect(body.code).toBe('TOKEN_SESSION_MISMATCH');
    expect(kv.store.size).toBe(0);
  });

  it('never reads or writes KV for a request whose token is missing, invalid or expired', async () => {
    const expired = await createSessionStartToken(
      { sessionId: 'test-session', fingerprintHash: 'f'.repeat(64) },
      {
        serverNonce: '0'.repeat(64),
        issuedAt: new Date(NOW_MS - SESSION_TOKEN_MAX_AGE_MS - 1).toISOString(),
        turnstileVerified: true,
        hostname: 'workers.test',
        action: 'session_start',
      },
      tokenSigner
    );
    const tampered = { ...validToken, payload: { ...validToken.payload, fingerprintHash: '0'.repeat(64) } };
    const rejected: Array<[SessionStartToken | null, string]> = [
      [null, 'TOKEN_REQUIRED'],
      [forgedToken, 'TOKEN_INVALID'],
      [tampered, 'TOKEN_INVALID'],
      [foreignSessionToken, 'TOKEN_SESSION_MISMATCH'],
      [expired, 'TOKEN_EXPIRED'],
    ];
    for (const [token, code] of rejected) {
      const res = await sign(makeRequest(makeInput(), token));
      expect(((await res.json()) as ErrorResponseBody).code).toBe(code);
      expect({ get: kv.getCount, put: kv.putCount }, code).toEqual({ get: 0, put: 0 });
    }
  });

  // ---------- token の鍵の環境 (#321) ----------

  describe('session token key environment', () => {
    /** staging の Worker の署名鍵。registry には production の TOKEN_KEY_ID と並んで載る */
    const STAGING_KEY_ID = 'tcp-test-staging-key';
    let stagingPrivateJwk: string;
    let stagingEntry: CheckpointPublicKey;
    let stagingToken: SessionStartToken;
    /** production と staging の鍵が並ぶ registry (本番の registry.ts と同じ形) */
    let mixedRegistry: readonly CheckpointPublicKey[];

    beforeAll(async () => {
      const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
      stagingPrivateJwk = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
      stagingEntry = {
        keyId: STAGING_KEY_ID,
        algorithm: 'ECDSA-P256',
        publicKeyJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
        status: 'active',
        validFrom: '2026-01-01T00:00:00.000Z',
        environment: 'staging',
      };
      mixedRegistry = [...tokenRegistry, stagingEntry];
      stagingToken = await createSessionStartToken(
        { sessionId: 'test-session', fingerprintHash: 'f'.repeat(64) },
        {
          serverNonce: '0'.repeat(64),
          issuedAt: new Date(NOW_MS - 60_000).toISOString(),
          turnstileVerified: true,
          hostname: 'workers.test',
          action: 'session_start',
        },
        { keyId: STAGING_KEY_ID, privateKey: pair.privateKey }
      );
    });

    /** staging の鍵で署名する Worker (staging の Worker と同じ設定) */
    const stagingWorkerEnv = (): CheckpointEnv => ({
      ...env,
      CHECKPOINT_SIGNING_KEY_ID: STAGING_KEY_ID,
      CHECKPOINT_SIGNING_KEY_JWK: stagingPrivateJwk,
    });

    it('rejects a staging-key token at a Worker that signs with a production key, before reading KV', async () => {
      const res = await sign(makeRequest(makeInput(), stagingToken), env, mixedRegistry);

      expect(res.status).toBe(401);
      expect(((await res.json()) as ErrorResponseBody).code).toBe('TOKEN_INVALID');
      expect(kv.getCount).toBe(0);
    });

    it('rejects a production-key token at a Worker that signs with a staging key', async () => {
      const res = await sign(makeRequest(makeInput(), validToken), stagingWorkerEnv(), mixedRegistry);

      expect(res.status).toBe(401);
      expect(((await res.json()) as ErrorResponseBody).code).toBe('TOKEN_INVALID');
    });

    it('signs with a staging-key token at a Worker that signs with the staging key', async () => {
      const res = await sign(makeRequest(makeInput(), stagingToken), stagingWorkerEnv(), mixedRegistry);

      expect(res.status).toBe(200);
      expect(((await res.json()) as SignResponseBody).envelope.keyId).toBe(STAGING_KEY_ID);
    });

    it('rejects a token whose registry entry has no environment, even when it is the signing key (fail-closed)', async () => {
      // token の鍵と署名鍵が同じエントリでも、環境が無ければ「同じ環境」とは言えない (undefined 同士を一致にしない)
      const { environment: _omitted, ...withoutEnvironment } = tokenRegistry[0]!;
      const registry = [withoutEnvironment as CheckpointPublicKey];

      const res = await sign(makeRequest(makeInput(), validToken), env, registry);

      expect(res.status).toBe(401);
      expect(((await res.json()) as ErrorResponseBody).code).toBe('TOKEN_INVALID');
    });
  });

  // ---------- token の最大有効期間 (#227) ----------

  describe('session token max age', () => {
    /** 指定の issuedAt で test-session 用の token を作る (registry は共通の鍵対) */
    async function tokenIssuedAt(issuedAtMs: number): Promise<SessionStartToken> {
      return createSessionStartToken(
        { sessionId: 'test-session', fingerprintHash: 'f'.repeat(64) },
        {
          serverNonce: '0'.repeat(64),
          issuedAt: new Date(issuedAtMs).toISOString(),
          turnstileVerified: true,
          hostname: 'workers.test',
          action: 'session_start',
        },
        tokenSigner
      );
    }

    it('rejects a token older than SESSION_TOKEN_MAX_AGE_MS with TOKEN_EXPIRED and never touches KV', async () => {
      const expired = await tokenIssuedAt(NOW_MS - SESSION_TOKEN_MAX_AGE_MS - 1);
      const res = await sign(makeRequest(makeInput(), expired));
      expect(res.status).toBe(401);
      expect(((await res.json()) as ErrorResponseBody).code).toBe('TOKEN_EXPIRED');
      expect(kv.getCount).toBe(0);
      expect(kv.putCount).toBe(0);
    });

    it('accepts a token just inside the max age', async () => {
      const justInside = await tokenIssuedAt(NOW_MS - SESSION_TOKEN_MAX_AGE_MS + 60_000);
      const res = await sign(makeRequest(makeInput(), justInside));
      expect(res.status).toBe(200);
    });

    it('accepts a token exactly SESSION_TOKEN_MAX_AGE_MS old (the limit is inclusive)', async () => {
      const exactly = await tokenIssuedAt(NOW_MS - SESSION_TOKEN_MAX_AGE_MS);
      const res = await sign(makeRequest(makeInput(), exactly));
      expect(res.status).toBe(200);
    });

    it('does not reject a token whose issuedAt is in the future (only key holders can mint one)', async () => {
      const future = await tokenIssuedAt(NOW_MS + 30 * 24 * 3600 * 1000);
      const res = await sign(makeRequest(makeInput(), future));
      expect(res.status).toBe(200);
    });
  });

  // ---------- per-session タブ上限 (ADR-0027) ----------

  it('registers each new tab in the per-session tab registry', async () => {
    await sign(makeRequest(makeInput({ tabId: 'tab-1' })));
    await sign(makeRequest(makeInput({ tabId: 'tab-2' })));
    expect(JSON.parse(kv.store.get(TAB_REGISTRY_KEY)!)).toEqual(['tab-1', 'tab-2']);
  });

  it('rejects a NEW tab beyond the per-session cap with TAB_LIMIT_EXCEEDED but keeps known tabs signable', async () => {
    // 1 Turnstile (= 1 token) から tabId 連打で KV キーを増幅させる残余ベクタの蓋。
    const fullTabs = Array.from({ length: 64 }, (_, i) => `tab-${i + 1}`);
    kv.store.set(TAB_REGISTRY_KEY, JSON.stringify(fullTabs));

    const rejected = await sign(makeRequest(makeInput({ tabId: 'tab-65' })));
    expect(rejected.status).toBe(429);
    expect(((await rejected.json()) as ErrorResponseBody).code).toBe('TAB_LIMIT_EXCEEDED');

    // 台帳に既にいるタブは上限到達後も署名を継続できる
    const known = await sign(makeRequest(makeInput({ tabId: 'tab-64' })));
    expect(known.status).toBe(200);
  });

  // ---------- KV キーの名前空間と保存値の形 (#297) ----------

  it('keeps the tab registry intact when a tab is literally named "tabs"', async () => {
    // 旧キーでは台帳 `session:{sid}:tabs` と tabId=tabs の record が同じキーになり、
    // record (オブジェクト) が台帳 (string[]) として読まれて後続タブの署名が例外になった。
    const resNormal = await sign(makeRequest(makeInput({ tabId: 'normal' })));
    const resTabs = await sign(makeRequest(makeInput({ tabId: 'tabs' })));
    const resAnother = await sign(makeRequest(makeInput({ tabId: 'another' })));
    expect([resNormal.status, resTabs.status, resAnother.status]).toEqual([200, 200, 200]);
    expect(JSON.parse(kv.store.get(TAB_REGISTRY_KEY)!)).toEqual(['normal', 'tabs', 'another']);
  });

  it('rejects ids containing the key separator with SCHEMA_INVALID', async () => {
    // `a:b`/`c` と `a`/`b:c` が同じ record キー `session:a:b:c` に潰れるのを入口で塞ぐ。
    const res = await sign(makeRequest(makeInput({ sessionId: 'a:b', tabId: 'b:c' })));
    expect(res.status).toBe(400);
    expect(((await res.json()) as ErrorResponseBody).code).toBe('SCHEMA_INVALID');
    expect(kv.store.size).toBe(0);
  });

  it('treats a malformed tab registry as unreadable instead of throwing', async () => {
    // 台帳は best-effort の防御線: 形が壊れていれば read 失敗と同じく cap 判定をスキップして署名を通す。
    kv.store.set(TAB_REGISTRY_KEY, JSON.stringify({ x: 1 }));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await sign(makeRequest(makeInput({ tabId: 'tab-new' })));
      expect(res.status).toBe(200);
      // ログに KV のキー (sessionId を含む) を載せない (docs/runbook.md)
      const logText = errorSpy.mock.calls
        .map((args) => args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '))
        .join('\n');
      expect(logText).toContain('malformed tab registry');
      expect(logText).not.toContain('test-session');
      expect(logText).not.toContain('tab-new');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('rejects a malformed session record with 503 instead of throwing', async () => {
    // record を null 扱いにすると既存セッションに別の firstSeenAt で署名してしまう (#151 と同じ罠)。
    kv.store.set('session:test-session:tab-1', JSON.stringify([]));
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const res = await sign(makeRequest(makeInput({ tabId: 'tab-1' })));
      expect(res.status).toBe(503);
      expect(((await res.json()) as ErrorResponseBody).code).toBe('SESSION_STATE_UNAVAILABLE');
      // ログに KV のキー (sessionId と tabId を含む) を載せない (docs/runbook.md)
      const logText = errorSpy.mock.calls
        .map((args) => args.map((a) => (a instanceof Error ? a.message : String(a))).join(' '))
        .join('\n');
      expect(logText).toContain('malformed session record');
      expect(logText).not.toContain('test-session');
      expect(logText).not.toContain('tab-1');
    } finally {
      errorSpy.mockRestore();
    }
  });

  // ---------- serverTimestamp の単調クランプ (#226) ----------

  describe('serverTimestamp monotonic clamp', () => {
    const T0 = NOW_MS;
    const next = { checkpointIndex: 1, previousSignedCheckpointHash: 'e'.repeat(64) } as const;

    /** 時計は外側の beforeEach が NOW_MS に固定済み。ここでは進める / 戻すだけ */
    function setWallClock(ms: number): void {
      vi.setSystemTime(ms);
    }

    afterEach(() => {
      vi.restoreAllMocks();
    });

    async function signedTimestamp(overrides: Partial<SignedCheckpointInput>): Promise<string> {
      const res = await sign(makeRequest(makeInput(overrides)));
      expect(res.status).toBe(200);
      return ((await res.json()) as SignResponseBody).envelope.payload.serverTimestamp;
    }

    it('keeps serverTimestamp strictly increasing when the wall clock steps back between two signatures', async () => {
      setWallClock(T0);
      const first = await signedTimestamp({ checkpointIndex: 0 });
      setWallClock(T0 - 5);
      const second = await signedTimestamp(next);
      expect(first).toBe(new Date(T0).toISOString());
      expect(second).toBe(new Date(T0 + 1).toISOString());
    });

    it('bumps the second signature by 1ms when two checkpoints are signed at the same instant', async () => {
      setWallClock(T0);
      await signedTimestamp({ checkpointIndex: 0 });
      const second = await signedTimestamp(next);
      expect(second).toBe(new Date(T0 + 1).toISOString());
    });

    it('persists the clamped value as lastServerTimestamp so the next signature clamps against it', async () => {
      setWallClock(T0);
      await signedTimestamp({ checkpointIndex: 0 });
      setWallClock(T0 - 5);
      await signedTimestamp(next);
      const record = JSON.parse(kv.store.get('session:test-session:tab-1')!) as { lastServerTimestamp: string };
      expect(record.lastServerTimestamp).toBe(new Date(T0 + 1).toISOString());

      const third = await signedTimestamp({
        ...next,
        checkpointIndex: 2,
        previousSignedCheckpointHash: 'f'.repeat(64),
      });
      expect(third).toBe(new Date(T0 + 2).toISOString());
    });

    it('does not touch serverTimestamp when the clock moves forward, and logs nothing', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      setWallClock(T0);
      await signedTimestamp({ checkpointIndex: 0 });
      setWallClock(T0 + 10_000);
      const second = await signedTimestamp(next);
      expect(second).toBe(new Date(T0 + 10_000).toISOString());
      expect(warn).not.toHaveBeenCalled();
    });

    it('logs that the clamp fired without exposing the sessionId', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      setWallClock(T0);
      await signedTimestamp({ checkpointIndex: 0 });
      setWallClock(T0 - 5);
      await signedTimestamp(next);

      const logged = warn.mock.calls.map((args) => args.map(String).join(' '));
      expect(logged.some((line) => line.includes('serverTimestamp clamped'))).toBe(true);
      expect(logged.some((line) => line.includes('test-session'))).toBe(false);
    });

    it('returns the cached envelope unchanged on an idempotent retry even if the clock stepped back', async () => {
      setWallClock(T0);
      const input = makeInput({ checkpointIndex: 0 });
      const first = (await (await sign(makeRequest(input))).json()) as SignResponseBody;
      setWallClock(T0 - 5_000);
      const retry = (await (
        await sign(makeRequest({ ...input, clientTimestamp: '2026-06-04T12:00:05.000Z' }))
      ).json()) as SignResponseBody;
      expect(retry.envelope.signature).toBe(first.envelope.signature);
      expect(retry.envelope.payload.serverTimestamp).toBe(new Date(T0).toISOString());
    });

    it('signs with the wall clock when the stored lastServerTimestamp is unparseable', async () => {
      setWallClock(T0);
      await signedTimestamp({ checkpointIndex: 0 });
      const key = 'session:test-session:tab-1';
      const record = JSON.parse(kv.store.get(key)!) as Record<string, unknown>;
      kv.store.set(key, JSON.stringify({ ...record, lastServerTimestamp: 'garbage' }));

      setWallClock(T0 + 3);
      const second = await signedTimestamp(next);
      expect(second).toBe(new Date(T0 + 3).toISOString());
    });
  });

  // ---------- 署名鍵ガード: 鍵差し替え (#285 w1) と有効性 (#285 w5) ----------

  describe('signing key guard', () => {
    /** 注入 registry に、署名鍵 (keyId) の公開鍵エントリを足して返す。token 検証用エントリは残す */
    function registryWith(entry: CheckpointPublicKey): readonly CheckpointPublicKey[] {
      return [...tokenRegistry, entry];
    }

    async function signingFixture(overrides: Partial<CheckpointPublicKey> = {}) {
      const pair = await freshKeyPair();
      const entry: CheckpointPublicKey = {
        keyId: 'tcp-test-guard-key',
        algorithm: 'ECDSA-P256',
        publicKeyJwk: pair.publicJwk,
        status: 'active',
        validFrom: '2026-01-01T00:00:00.000Z',
        ...overrides,
        environment: overrides.environment ?? 'production',
      };
      const guardEnv: CheckpointEnv = {
        CHECKPOINT_SESSIONS: kv as unknown as KVNamespace,
        CHECKPOINT_SIGNING_KEY_JWK: pair.privateJwk,
        CHECKPOINT_SIGNING_KEY_ID: entry.keyId,
      };
      return { pair, entry, guardEnv };
    }

    it('rejects with SIGNING_KEY_MISMATCH and writes nothing when the env private key is not the registry key pair', async () => {
      // 同じ keyId のまま env の JWK だけ別鍵に差し替えられると、registry の公開鍵では検証できない署名が
      // 出回る。署名前に弾き、KV にも触れない。
      const other = await freshKeyPair();
      const res = await sign(makeRequest(makeInput()), { ...env, CHECKPOINT_SIGNING_KEY_JWK: other.privateJwk });
      expect(res.status).toBe(500);
      const body = (await res.json()) as ErrorResponseBody;
      expect(body.code).toBe('SIGNING_KEY_MISMATCH');
      expect(body.error).toBe('Signing key is not available');
      expect(kv.store.size).toBe(0);
    });

    it('does not reuse a cached key after the env JWK is swapped under the same keyId', async () => {
      // 回帰 (#285 w1): 旧実装はキャッシュを keyId だけで引いたため、1 回目に正しい鍵で署名できた後に
      // 同じ keyId で JWK だけ差し替わっても古い鍵を返し続け (ガードを素通りし)、逆向きでも検査されなかった。
      const first = await sign(makeRequest(makeInput({ tabId: 'tab-cache' })));
      expect(first.status).toBe(200);

      const other = await freshKeyPair();
      const second = await sign(makeRequest(makeInput({ tabId: 'tab-cache-2' })), {
        ...env,
        CHECKPOINT_SIGNING_KEY_JWK: other.privateJwk,
      });
      expect(second.status).toBe(500);
      expect(((await second.json()) as ErrorResponseBody).code).toBe('SIGNING_KEY_MISMATCH');
    });

    it('signs with the rotated key (new keyId) and the envelope verifies against its registry public key', async () => {
      const { entry, guardEnv } = await signingFixture({ keyId: 'tcp-test-rotated' });
      const registry = registryWith(entry);
      const res = await sign(makeRequest(makeInput({ tabId: 'tab-rotated' })), guardEnv, registry);
      expect(res.status).toBe(200);
      const { envelope } = (await res.json()) as SignResponseBody;
      expect(envelope.keyId).toBe('tcp-test-rotated');
      const verdict = await verifyCheckpointSignature(envelope as never, registry);
      expect(verdict.valid).toBe(true);
    });

    it.each([
      ['revoked with a past revokedAt', { status: 'revoked', revokedAt: '2026-02-01T00:00:00.000Z' }],
      ['revoked without revokedAt', { status: 'revoked' }],
      ['validFrom in the future', { validFrom: '2999-01-01T00:00:00.000Z' }],
      ['validUntil in the past', { validUntil: '2026-02-01T00:00:00.000Z' }],
      ['validFrom is not a date', { validFrom: 'not-a-date' }],
    ] as const)(
      'rejects with SIGNING_KEY_INVALID and writes nothing when the signing key is %s',
      async (_name, patch) => {
        const { entry, guardEnv } = await signingFixture(patch as Partial<CheckpointPublicKey>);
        const res = await sign(makeRequest(makeInput()), guardEnv, registryWith(entry));
        expect(res.status).toBe(500);
        const body = (await res.json()) as ErrorResponseBody;
        expect(body.code).toBe('SIGNING_KEY_INVALID');
        expect(body.error).toBe('Signing key is not available');
        expect(kv.store.size).toBe(0);
      }
    );

    it('still signs with a key whose revokedAt is in the future (warns, does not block)', async () => {
      const { entry, guardEnv } = await signingFixture({ status: 'active', revokedAt: '2999-01-01T00:00:00.000Z' });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const res = await sign(makeRequest(makeInput()), guardEnv, registryWith(entry));
        expect(res.status).toBe(200);
        expect(warn).toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });

    it('re-checks validity on a cache hit (a key that expires after the first signature is refused)', async () => {
      const { entry, guardEnv } = await signingFixture();
      const first = await sign(makeRequest(makeInput({ tabId: 'tab-v1' })), guardEnv, registryWith(entry));
      expect(first.status).toBe(200);

      const expired = { ...entry, validUntil: '2026-02-01T00:00:00.000Z' };
      const second = await sign(makeRequest(makeInput({ tabId: 'tab-v2' })), guardEnv, registryWith(expired));
      expect(second.status).toBe(500);
      expect(((await second.json()) as ErrorResponseBody).code).toBe('SIGNING_KEY_INVALID');
    });

    it('fails as SIGNING_ERROR without echoing the JWK text when it is not valid JSON', async () => {
      // JSON.parse のエラー文には入力の断片が含まれうる。秘密鍵をログに出さない。
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        const res = await sign(makeRequest(makeInput()), {
          ...env,
          CHECKPOINT_SIGNING_KEY_JWK: '{"d":"SECRET-D-VALUE" oops',
        });
        expect(res.status).toBe(500);
        expect(((await res.json()) as ErrorResponseBody).code).toBe('SIGNING_ERROR');
        const logged = JSON.stringify(
          errorSpy.mock.calls.map((c) => c.map((a) => (a instanceof Error ? a.message : a)))
        );
        expect(logged).not.toContain('SECRET-D-VALUE');
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('never logs JWK values when the guard rejects', async () => {
      const other = await freshKeyPair();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      try {
        await sign(makeRequest(makeInput()), { ...env, CHECKPOINT_SIGNING_KEY_JWK: other.privateJwk });
        const logged = JSON.stringify(
          errorSpy.mock.calls.map((c) => c.map((a) => (a instanceof Error ? a.message : a)))
        );
        const privateD = (JSON.parse(other.privateJwk) as { d: string }).d;
        expect(logged).not.toContain(privateD);
      } finally {
        errorSpy.mockRestore();
      }
    });
  });
});

// ---------- 新仕様 typing-proof@1 の token と署名 cp (#915) ----------

describe('handleSignCheckpoint with the proof spec of the session token (#915)', () => {
  let kv: MockKV;
  let env: CheckpointEnv;
  /** test-session に発行した session-token@1 (validToken と同じ鍵・同じ入力) */
  let v1Token: SignedEnvelopeV1<SessionTokenPayloadV1>;
  let publicKey: CryptoKey;

  const v1ServerContext = (issuedAtMs = NOW_MS - 60_000) => ({
    serverNonce: '0'.repeat(64),
    issuedAt: new Date(issuedAtMs).toISOString(),
    turnstileVerified: true,
    hostname: 'workers.test',
    action: 'session_start',
  });

  beforeAll(async () => {
    v1Token = await issueSessionTokenV1(
      { sessionId: 'test-session', fingerprintHash: 'f'.repeat(64) },
      v1ServerContext(),
      tokenSigner
    );
    publicKey = await importVerifyKeyV1(tokenRegistry[0]!.publicKeyJwk);
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW_MS);
    kv = new MockKV();
    env = {
      CHECKPOINT_SESSIONS: kv as unknown as KVNamespace,
      CHECKPOINT_SIGNING_KEY_JWK: tokenPrivateJwk,
      CHECKPOINT_SIGNING_KEY_ID: TOKEN_KEY_ID,
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** token と任意の proofSpec を同送する sign リクエスト (`proofSpec` を渡さなければ body に項目を置かない) */
  function specRequest(input: SignedCheckpointInput, token: unknown, ...proofSpec: [unknown?]): Request {
    const body: Record<string, unknown> = { ...input, sessionStartToken: token };
    if (proofSpec.length > 0) body.proofSpec = proofSpec[0];
    return new Request('https://workers.test/api/checkpoint/sign', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const sign = (request: Request, registry: readonly CheckpointPublicKey[] = tokenRegistry) =>
    handleSignCheckpoint(request, env, responder, registry);

  async function signedEnvelope(res: Response): Promise<SignedEnvelopeV1<SignedCheckpointPayloadV1>> {
    expect(res.status).toBe(200);
    return ((await res.json()) as { envelope: SignedEnvelopeV1<SignedCheckpointPayloadV1> }).envelope;
  }

  async function errorCode(res: Response): Promise<{ status: number; code: string }> {
    return { status: res.status, code: ((await res.json()) as ErrorResponseBody).code };
  }

  /** KV の record (`session:test-session:tab-1`) */
  function storedRecord(): Record<string, unknown> {
    return JSON.parse(kv.store.get('session:test-session:tab-1')!) as Record<string, unknown>;
  }

  it('signs a signed-checkpoint@1 with 1,000 PoSW iterations for a session-token@1', async () => {
    const envelope = await signedEnvelope(await sign(specRequest(makeInput(), v1Token)));

    expect({ kind: envelope.payload.kind, poswIterations: envelope.payload.poswIterations }).toEqual({
      kind: 'signed-checkpoint',
      poswIterations: 1000,
    });
  });

  it('issues a cp for a session-token@1 that the shared signed-checkpoint@1 verifier accepts', async () => {
    const envelope = await signedEnvelope(await sign(specRequest(makeInput(), v1Token)));

    expect(await verifySignedCheckpointV1(envelope, publicKey)).toMatchObject({ valid: true });
  });

  it('signs a session-token@1 request whose proofSpec names the token spec', async () => {
    const res = await sign(specRequest(makeInput(), v1Token, 'typing-proof@1'));

    expect(res.status).toBe(200);
  });

  it('signs a legacy token request whose proofSpec names the legacy spec', async () => {
    const res = await sign(specRequest(makeInput(), validToken, 'legacy-typing-proof@1.2.0'));

    expect(res.status).toBe(200);
  });

  it('rejects a legacy token that asks for a typing-proof@1 cp with SPEC_MISMATCH before reading KV', async () => {
    const res = await sign(specRequest(makeInput(), validToken, 'typing-proof@1'));

    expect(await errorCode(res)).toEqual({ status: 400, code: 'SPEC_MISMATCH' });
    expect(kv.getCount).toBe(0);
  });

  it('rejects a session-token@1 that asks for a legacy cp with SPEC_MISMATCH', async () => {
    const res = await sign(specRequest(makeInput(), v1Token, 'legacy-typing-proof@1.2.0'));

    expect(await errorCode(res)).toEqual({ status: 400, code: 'SPEC_MISMATCH' });
  });

  it.each([['typing-proof@3'], [null], [1]])('rejects proofSpec %s with SCHEMA_INVALID', async (proofSpec) => {
    const res = await sign(specRequest(makeInput(), v1Token, proofSpec));

    expect(await errorCode(res)).toEqual({ status: 400, code: 'SCHEMA_INVALID' });
  });

  it('records the token spec in the session record', async () => {
    await sign(specRequest(makeInput(), v1Token));

    expect(storedRecord().proofSpec).toBe('typing-proof@1');
  });

  it('rejects a session-token@1 for a tab whose record was signed under the legacy spec (409)', async () => {
    await sign(specRequest(makeInput({ checkpointIndex: 0 }), validToken));

    const res = await sign(specRequest(makeInput({ checkpointIndex: 1 }), v1Token));

    expect(await errorCode(res)).toEqual({ status: 409, code: 'SPEC_MISMATCH' });
  });

  it('rejects a legacy token for a tab whose record was signed under typing-proof@1 (409)', async () => {
    await sign(specRequest(makeInput({ checkpointIndex: 0 }), v1Token));

    const res = await sign(specRequest(makeInput({ checkpointIndex: 1 }), validToken));

    expect(await errorCode(res)).toEqual({ status: 409, code: 'SPEC_MISMATCH' });
  });

  describe('a session record written before #915 (no proofSpec)', () => {
    /** legacy で 1 枚署名し、record から proofSpec を消す (#915 より前の Worker が書いた record と同じ形) */
    async function seedRecordWithoutProofSpec(): Promise<void> {
      await sign(specRequest(makeInput({ checkpointIndex: 0 }), validToken));
      const { proofSpec: _omitted, ...record } = storedRecord();
      kv.store.set('session:test-session:tab-1', JSON.stringify(record));
    }

    it('keeps signing the next legacy cp', async () => {
      await seedRecordWithoutProofSpec();

      const res = await sign(specRequest(makeInput({ checkpointIndex: 1 }), validToken));

      expect(res.status).toBe(200);
    });

    it('treats the record as legacy and rejects a session-token@1 (409)', async () => {
      await seedRecordWithoutProofSpec();

      const res = await sign(specRequest(makeInput({ checkpointIndex: 1 }), v1Token));

      expect(await errorCode(res)).toEqual({ status: 409, code: 'SPEC_MISMATCH' });
    });
  });

  it('rejects a session record with an unknown proofSpec as unreadable (503)', async () => {
    await sign(specRequest(makeInput({ checkpointIndex: 0 }), v1Token));
    kv.store.set('session:test-session:tab-1', JSON.stringify({ ...storedRecord(), proofSpec: 'typing-proof@3' }));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await sign(specRequest(makeInput({ checkpointIndex: 1 }), v1Token));

    expect(await errorCode(res)).toEqual({ status: 503, code: 'SESSION_STATE_UNAVAILABLE' });
  });

  it('returns the previous typing-proof@1 envelope on an identical retry (idempotency, ADR-0003)', async () => {
    const first = await signedEnvelope(await sign(specRequest(makeInput(), v1Token)));
    vi.setSystemTime(NOW_MS + 5_000);

    const retry = await signedEnvelope(
      await sign(specRequest(makeInput({ clientTimestamp: '2026-06-04T12:00:05.000Z' }), v1Token))
    );

    expect(retry).toEqual(first);
  });

  it('signs a second typing-proof@1 cp whose link to the first matches computeCheckpointLinkHashV1', async () => {
    const first = await signedEnvelope(await sign(specRequest(makeInput({ checkpointIndex: 0 }), v1Token)));
    const link = computeCheckpointLinkHashV1(first.payload);

    const second = await signedEnvelope(
      await sign(specRequest(makeInput({ checkpointIndex: 1, previousSignedCheckpointHash: link }), v1Token))
    );

    expect(second.payload.previousSignedCheckpointHash).toBe(link);
    expect(await verifySignedCheckpointV1(second, publicKey)).toMatchObject({ valid: true });
  });

  it('rejects a session-token@1 signed by a key outside the registry (TOKEN_INVALID)', async () => {
    const forgedPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ]);
    const forged = await issueSessionTokenV1(
      { sessionId: 'test-session', fingerprintHash: 'f'.repeat(64) },
      v1ServerContext(),
      { keyId: 'tcp-unregistered', privateKey: forgedPair.privateKey }
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await sign(specRequest(makeInput(), forged));

    expect(await errorCode(res)).toEqual({ status: 401, code: 'TOKEN_INVALID' });
  });

  it('rejects a session-token@1 issued by a key of another environment before reading KV (TOKEN_INVALID)', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const stagingEntry: CheckpointPublicKey = {
      ...tokenRegistry[0]!,
      keyId: 'tcp-test-staging-v1',
      publicKeyJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
      environment: 'staging',
    };
    const stagingToken = await issueSessionTokenV1(
      { sessionId: 'test-session', fingerprintHash: 'f'.repeat(64) },
      v1ServerContext(),
      { keyId: stagingEntry.keyId, privateKey: pair.privateKey }
    );
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await sign(specRequest(makeInput(), stagingToken), [...tokenRegistry, stagingEntry]);

    expect(await errorCode(res)).toEqual({ status: 401, code: 'TOKEN_INVALID' });
    expect(kv.getCount).toBe(0);
  });

  it('rejects a session-token@1 issued for a different sessionId (TOKEN_SESSION_MISMATCH)', async () => {
    const foreign = await issueSessionTokenV1(
      { sessionId: 'other-session', fingerprintHash: 'f'.repeat(64) },
      v1ServerContext(),
      tokenSigner
    );

    const res = await sign(specRequest(makeInput(), foreign));

    expect(await errorCode(res)).toEqual({ status: 401, code: 'TOKEN_SESSION_MISMATCH' });
  });

  it('rejects a session-token@1 older than SESSION_TOKEN_MAX_AGE_MS before reading KV (TOKEN_EXPIRED)', async () => {
    const expired = await issueSessionTokenV1(
      { sessionId: 'test-session', fingerprintHash: 'f'.repeat(64) },
      v1ServerContext(NOW_MS - SESSION_TOKEN_MAX_AGE_MS - 1),
      tokenSigner
    );

    const res = await sign(specRequest(makeInput(), expired));

    expect(await errorCode(res)).toEqual({ status: 401, code: 'TOKEN_EXPIRED' });
    expect(kv.getCount).toBe(0);
  });
});
