/**
 * /api/checkpoint/sign で、token・要求の `proofSpec`・既存の record の仕様を組み合わせたときの結果 (#915 / #1142)。
 *
 * 署名する仕様は検証した token の種類が決める。発行するのは `typing-proof@2` だけで、発行をやめた legacy (#938) の
 * token・要求・record が混ざるどの組でも署名も保存もしないことを、下の表の全組で固定する。`@2` だけの性質
 * (再送・連鎖・token の検査) と、読み書きをやめた `typing-proof@1` (#1403) は表の後。
 * 鍵・token・KV の作り方は checkpoint.test.ts と同じで、署名は本物、模擬するのは KV と時計だけ。
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SESSION_TOKEN_MAX_AGE_MS,
  computeCheckpointLinkHashV2,
  createSessionStartToken,
  createSignedCheckpointEnvelope,
  importVerifyKeyV1,
  issueSessionTokenV2,
  verifySignedCheckpointV2,
} from '@typedcode/shared/checkpoint';
import type {
  CheckpointPublicKey,
  SignedCheckpointInput,
  SignedCheckpointPayloadV2,
  SignedEnvelopeV1,
} from '@typedcode/shared/checkpoint';
import { createRetiredEnvelope } from '../../../shared/src/__tests__/fixtures/retiredSpecs.js';
import { handleSignCheckpoint, type CheckpointEnv } from '../checkpoint.js';

const NOW_MS = Date.parse('2026-12-04T12:00:00.000Z');
const KEY_ID = 'tcp-test-spec-matrix';
const RECORD_KEY = 'session:test-session:tab-1';

const SPECS = {
  legacy: 'legacy-typing-proof@1.2.0',
  v2: 'typing-proof@2',
} as const;
type Spec = keyof typeof SPECS;

// ---------- 期待する結果の表 ----------

/** 断る理由ごとの応答。要求の `proofSpec` と token は record を読む前に見るので、`record` だけが保存先を読む */
const REFUSAL = {
  request: { status: 400, code: 'SCHEMA_INVALID', readsRecord: false },
  token: { status: 401, code: 'TOKEN_INVALID', readsRecord: false },
  record: { status: 409, code: 'SPEC_MISMATCH', readsRecord: true },
} as const;

const RECORDS = ['none', 'legacyWithoutSpec', 'legacy', 'v2'] as const;
type StoredRecord = (typeof RECORDS)[number];
type Outcome = 'sign' | keyof typeof REFUSAL;

/**
 * 行は「token・要求の `proofSpec` (omitted は省略)」、列は `RECORDS` の順の既存の record。`legacyWithoutSpec` は
 * #915 より前の Worker が書いた、`proofSpec` の項目の無い record (どちらの legacy も、撤去の後 30 日は残りうる)。
 */
const MATRIX: [token: Spec, requested: Spec | 'omitted', outcomes: Outcome[]][] = [
  ['legacy', 'omitted', ['token', 'token', 'token', 'token']],
  ['legacy', 'legacy', ['request', 'request', 'request', 'request']],
  ['legacy', 'v2', ['token', 'token', 'token', 'token']],
  ['v2', 'omitted', ['sign', 'record', 'record', 'sign']],
  ['v2', 'v2', ['sign', 'record', 'record', 'sign']],
  ['v2', 'legacy', ['request', 'request', 'request', 'request']],
];
interface MatrixCell {
  token: Spec;
  requested: Spec | 'omitted';
  record: StoredRecord;
  outcome: Outcome;
}
const CELLS: MatrixCell[] = MATRIX.flatMap(([token, requested, outcomes]) =>
  RECORDS.map((record, column) => ({ token, requested, record, outcome: outcomes[column]! }))
);

// ---------- 共通ヘルパ ----------

let registry: readonly CheckpointPublicKey[];
let privateJwk: string;
let signer: { keyId: string; privateKey: CryptoKey };
let publicKey: CryptoKey;
let tokens: Record<Spec, unknown>;

const tokenInput = { sessionId: 'test-session', fingerprintHash: 'f'.repeat(64) };
const tokenContext = (issuedAtMs = NOW_MS - 60_000) => ({
  serverNonce: '0'.repeat(64),
  issuedAt: new Date(issuedAtMs).toISOString(),
  turnstileVerified: true,
  hostname: 'workers.test',
  action: 'session_start',
});

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  privateJwk = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
  const publicKeyJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  registry = [
    {
      keyId: KEY_ID,
      algorithm: 'ECDSA-P256',
      publicKeyJwk,
      status: 'active',
      validFrom: '2026-01-01T00:00:00.000Z',
      environment: 'production',
    },
  ];
  signer = { keyId: KEY_ID, privateKey: pair.privateKey };
  publicKey = await importVerifyKeyV1(publicKeyJwk);
  tokens = {
    legacy: await createSessionStartToken(tokenInput, tokenContext(), signer),
    v2: await issueSessionTokenV2(tokenInput, tokenContext(), signer),
  };
});

/** in-memory KV (読み取りの回数も数える) */
class MockKV {
  store = new Map<string, string>();
  getCount = 0;
  async get<T = unknown>(key: string): Promise<T | null> {
    this.getCount++;
    const value = this.store.get(key);
    return value === undefined ? null : (JSON.parse(value) as T);
  }
  async put(key: string, value: string): Promise<void> {
    this.store.set(key, value);
  }
}

let kv: MockKV;
let env: CheckpointEnv;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW_MS);
  kv = new MockKV();
  env = {
    CHECKPOINT_SESSIONS: kv as unknown as KVNamespace,
    CHECKPOINT_SIGNING_KEY_JWK: privateJwk,
    CHECKPOINT_SIGNING_KEY_ID: KEY_ID,
  };
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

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
    clientTimestamp: '2026-12-04T12:00:00.000Z',
    ...overrides,
  };
}

function sign(
  input: SignedCheckpointInput,
  token: unknown,
  requested: Spec | 'omitted' = 'omitted',
  keyRegistry = registry
): Promise<Response> {
  const body = {
    ...input,
    sessionStartToken: token,
    ...(requested === 'omitted' ? {} : { proofSpec: SPECS[requested] }),
  };
  const request = new Request('https://workers.test/api/checkpoint/sign', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  });
  return handleSignCheckpoint(request, env, { cors: () => ({}) }, keyRegistry);
}

async function signedEnvelope(res: Response): Promise<SignedEnvelopeV1<SignedCheckpointPayloadV2>> {
  expect(res.status).toBe(200);
  return ((await res.json()) as { envelope: SignedEnvelopeV1<SignedCheckpointPayloadV2> }).envelope;
}

async function errorOf(res: Response): Promise<{ status: number; code: string }> {
  return { status: res.status, code: ((await res.json()) as { code: string }).code };
}

/** 0 番の cp に署名した後の record を置く。legacy は、発行していた頃の Worker が書いた形を直に置く */
async function seedRecord(record: StoredRecord): Promise<void> {
  if (record === 'none') return;
  if (record === 'v2') {
    expect((await sign(makeInput(), tokens.v2)).status).toBe(200);
  } else {
    const signedAt = new Date(NOW_MS - 20_000).toISOString();
    const lastEnvelope = await createSignedCheckpointEnvelope(
      makeInput(),
      { serverTimestamp: signedAt, firstSeenAt: signedAt },
      signer
    );
    kv.store.set(
      RECORD_KEY,
      JSON.stringify({
        ...(record === 'legacy' ? { proofSpec: SPECS.legacy } : {}),
        firstSeenAt: signedAt,
        lastCheckpointIndex: 0,
        lastServerTimestamp: signedAt,
        signedCount: 1,
        lastEnvelope,
      })
    );
  }
  kv.getCount = 0;
}

// ---------- 全組の表 ----------

describe('token spec x requested proofSpec x stored record spec', () => {
  it('covers every combination exactly once', () => {
    const keys = CELLS.map(({ token, requested, record }) => `${token}/${requested}/${record}`);
    expect({ cells: keys.length, distinct: new Set(keys).size }).toEqual({ cells: 24, distinct: 24 });
  });

  it.each(CELLS.filter(({ outcome }) => outcome === 'sign'))(
    'signs under the token spec: $token token, proofSpec $requested, record $record',
    async ({ token, requested, record }) => {
      await seedRecord(record);
      const checkpointIndex = record === 'none' ? 0 : 1;

      const envelope = await signedEnvelope(await sign(makeInput({ checkpointIndex }), tokens[token], requested));

      const stored = JSON.parse(kv.store.get(RECORD_KEY)!) as { proofSpec?: string };
      expect(await verifySignedCheckpointV2(envelope, publicKey)).toMatchObject({ valid: true });
      expect(stored.proofSpec).toBe(SPECS[token]);
    }
  );

  it.each(CELLS.filter(({ outcome }) => outcome !== 'sign'))(
    'refuses without writing KV (by the $outcome): $token token, proofSpec $requested, record $record',
    async ({ token, requested, record, outcome }) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      await seedRecord(record);
      const before = new Map(kv.store);

      const res = await sign(makeInput({ checkpointIndex: record === 'none' ? 0 : 1 }), tokens[token], requested);

      const refusal = { ...(await errorOf(res)), readsRecord: kv.getCount > 0 };
      expect(refusal).toEqual(REFUSAL[outcome as keyof typeof REFUSAL]);
      expect(kv.store).toEqual(before);
    }
  );
});

describe('an identical retry of a cp signed under the legacy spec', () => {
  it('does not return the stored legacy envelope to a session-token@2', async () => {
    await seedRecord('legacy');

    expect(await errorOf(await sign(makeInput(), tokens.v2))).toEqual({ status: 409, code: 'SPEC_MISMATCH' });
  });
});

// ---------- signed-checkpoint@2 ----------

describe('signing under a session-token@2 (#1142)', () => {
  it('issues a cp whose payload carries the @2 identifiers and no poswIterations', async () => {
    const { payload } = await signedEnvelope(await sign(makeInput(), tokens.v2));

    expect({
      kind: payload.kind,
      specVersion: payload.specVersion,
      proofSpec: payload.proofSpec,
      hasPoswIterations: 'poswIterations' in payload,
    }).toEqual({
      kind: 'signed-checkpoint',
      specVersion: 2,
      proofSpec: 'typing-proof@2',
      hasPoswIterations: false,
    });
  });

  it('returns the previous envelope on an identical retry (idempotency, ADR-0003)', async () => {
    const first = await signedEnvelope(await sign(makeInput(), tokens.v2));
    vi.setSystemTime(NOW_MS + 5_000);

    const retry = await signedEnvelope(
      await sign(makeInput({ clientTimestamp: '2026-12-04T12:00:05.000Z' }), tokens.v2)
    );

    expect(retry).toEqual(first);
  });

  it('refuses the same index with different content (CHECKPOINT_CONFLICT)', async () => {
    await sign(makeInput(), tokens.v2);

    const res = await sign(makeInput({ chainHash: 'd'.repeat(64) }), tokens.v2);

    expect(await errorOf(res)).toEqual({ status: 409, code: 'CHECKPOINT_CONFLICT' });
  });

  it('signs a second cp whose link to the first matches computeCheckpointLinkHashV2', async () => {
    const first = await signedEnvelope(await sign(makeInput(), tokens.v2));
    const link = computeCheckpointLinkHashV2(first.payload);

    const second = await signedEnvelope(
      await sign(makeInput({ checkpointIndex: 1, previousSignedCheckpointHash: link }), tokens.v2)
    );

    expect(second.payload.previousSignedCheckpointHash).toBe(link);
    expect(await verifySignedCheckpointV2(second, publicKey)).toMatchObject({ valid: true });
  });

  it('rejects a session-token@2 issued by a key of another environment before reading KV (TOKEN_INVALID)', async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const stagingEntry: CheckpointPublicKey = {
      ...registry[0]!,
      keyId: 'tcp-test-staging-v2',
      publicKeyJwk: await crypto.subtle.exportKey('jwk', pair.publicKey),
      environment: 'staging',
    };
    const stagingToken = await issueSessionTokenV2(tokenInput, tokenContext(), {
      keyId: stagingEntry.keyId,
      privateKey: pair.privateKey,
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await sign(makeInput(), stagingToken, 'omitted', [...registry, stagingEntry]);

    expect(await errorOf(res)).toEqual({ status: 401, code: 'TOKEN_INVALID' });
    expect(kv.getCount).toBe(0);
  });

  it('rejects a session-token@2 issued for a different sessionId (TOKEN_SESSION_MISMATCH)', async () => {
    const foreign = await issueSessionTokenV2({ ...tokenInput, sessionId: 'other-session' }, tokenContext(), signer);

    expect(await errorOf(await sign(makeInput(), foreign))).toEqual({ status: 401, code: 'TOKEN_SESSION_MISMATCH' });
  });

  it('rejects a session-token@2 older than SESSION_TOKEN_MAX_AGE_MS before reading KV (TOKEN_EXPIRED)', async () => {
    const issuedAtMs = NOW_MS - SESSION_TOKEN_MAX_AGE_MS - 1;
    const expired = await issueSessionTokenV2(tokenInput, tokenContext(issuedAtMs), signer);

    expect(await errorOf(await sign(makeInput(), expired))).toEqual({ status: 401, code: 'TOKEN_EXPIRED' });
    expect(kv.getCount).toBe(0);
  });
});

// ---------- 読み書きをやめた typing-proof@1 (#1403) ----------

describe('requests under the retired typing-proof@1 (#1403)', () => {
  /** この環境の鍵で正しく署名した session-token@1 (鍵でも期限でもなく、版だけが断る理由になる) */
  const retiredToken = () =>
    createRetiredEnvelope(
      {
        kind: 'session-token',
        specVersion: 1,
        proofSpec: 'typing-proof@1',
        poswIterations: 1000,
        ...tokenInput,
        ...tokenContext(),
      },
      signer
    );

  it('rejects a session-token@1 signed by a trusted key before reading KV (TOKEN_INVALID)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const res = await sign(makeInput(), await retiredToken());

    expect(await errorOf(res)).toEqual({ status: 401, code: 'TOKEN_INVALID' });
    expect(kv.getCount).toBe(0);
  });

  it('rejects a session-token@1 relabelled as @2 before reading KV (TOKEN_INVALID)', async () => {
    const token = await retiredToken();
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const relabelled = { ...token, payload: { ...token.payload, specVersion: 2, proofSpec: SPECS.v2 } };

    expect(await errorOf(await sign(makeInput(), relabelled))).toEqual({ status: 401, code: 'TOKEN_INVALID' });
    expect(kv.getCount).toBe(0);
  });

  it.each(['legacy', 'v2'] as const)(
    'refuses to sign a typing-proof@1 cp requested with a %s token (SCHEMA_INVALID)',
    async (spec) => {
      const request = new Request('https://workers.test/api/checkpoint/sign', {
        method: 'POST',
        body: JSON.stringify({ ...makeInput(), sessionStartToken: tokens[spec], proofSpec: 'typing-proof@1' }),
        headers: { 'Content-Type': 'application/json' },
      });

      const res = await handleSignCheckpoint(request, env, { cors: () => ({}) }, registry);

      expect(await errorOf(res)).toEqual({ status: 400, code: 'SCHEMA_INVALID' });
      expect(kv.store.size).toBe(0);
    }
  );
});
