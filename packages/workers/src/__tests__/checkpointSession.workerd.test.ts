/**
 * Durable Object `CheckpointSession` (ADR-1416) を、本物の実行環境 (workerd) で動かすテスト。
 *
 * 模擬の保存先では確かめられないこと — 同時の要求の割り込み、メモリからの追い出し、オブジェクトの再起動、アラームの起動、
 * 書き込んだ行の数 — だけをここで見る。判定の場合分けは `sessionSigning.test.ts`。
 *
 * wrangler の `createTestHarness` が workerd を 1 つ起こす。外部へは何も送らず (KV も模擬)、作業ファイルは一時ディレクトリに置く。
 * 時計は `Date.now()` からのずれで動かす (`/test/clock`)。
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestHarness } from 'wrangler';
import { SESSION_TOKEN_MAX_AGE_MS } from '@typedcode/shared/checkpoint';
import type { SignedCheckpointInput } from '@typedcode/shared/checkpoint';
import type { IssuedCheckpointEnvelope, SessionRecord } from '../signingDecisions.js';
import { checkpointInput, createSigningFixture, type IssuedToken, type SigningFixture } from './signingFixtures.js';
import type { ObjectState } from './workerd/entry.js';

const CLASS_NAME = 'CheckpointSession';

interface SignResult {
  status: number;
  envelope?: IssuedCheckpointEnvelope;
  code?: string;
}

describe('CheckpointSession in workerd', () => {
  let fixture: SigningFixture;
  let root: string;
  let harness: ReturnType<typeof createTestHarness>;
  let sessionId: string;
  let token: IssuedToken;
  let sessions = 0;

  beforeAll(async () => {
    fixture = await createSigningFixture('tcp-test-workerd');
    // 設定ファイルの場所を一時ディレクトリにする。`.wrangler/` はその下にでき、手元の `.dev.vars` は読まれない
    root = mkdtempSync(join(tmpdir(), 'typedcode-workerd-'));
    harness = createTestHarness({
      root,
      workers: [
        {
          config: {
            name: 'typedcode-api-workerd-test',
            main: fileURLToPath(new URL('./workerd/entry.ts', import.meta.url)),
            compatibility_date: '2025-12-26', // wrangler.<環境>.toml と同じ (deleteAll() の振る舞いがこの日付で決まる)
            vars: {
              TEST_REGISTRY: JSON.stringify(fixture.registry),
              CHECKPOINT_STORE: 'durable-object',
              CHECKPOINT_SIGNING_KEY_ID: fixture.keyId,
              CHECKPOINT_SIGNING_KEY_JWK: fixture.privateJwk,
            },
            kv_namespaces: [{ binding: 'CHECKPOINT_SESSIONS', id: 'test' }],
            durable_objects: { bindings: [{ name: 'CHECKPOINT_SESSION_OBJECTS', class_name: CLASS_NAME }] },
            exports: { [CLASS_NAME]: { type: 'durable-object', storage: 'sqlite' } },
          },
        },
      ],
    });
    await harness.listen();
  }, 60_000);

  afterAll(async () => {
    await harness?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    sessionId = `session-${++sessions}`;
    token = await fixture.tokenFor(sessionId);
    await setClockOffset(0);
  });

  const call = (path: string) => harness.getWorker().fetch(`https://workers.test${path}`);
  const setClockOffset = (offsetMs: number) => call(`/test/clock?offsetMs=${offsetMs}`);

  async function inspect(): Promise<ObjectState> {
    return (await (await call(`/test/inspect?sessionId=${sessionId}`)).json()) as ObjectState;
  }

  async function sign(overrides: Partial<SignedCheckpointInput> = {}): Promise<SignResult> {
    const response = await harness.getWorker().fetch('https://workers.test/api/checkpoint/sign', {
      method: 'POST',
      body: JSON.stringify({ ...checkpointInput({ sessionId, ...overrides }), sessionStartToken: token }),
    });
    return { status: response.status, ...((await response.json()) as Omit<SignResult, 'status'>) };
  }

  /**
   * 要求を同時に送り、全部がオブジェクトに届くまで 1 件目を KV の読み取りで待たせる。こうしないと、手元では 1 件目が
   * 2 件目の到着より先に終わり、直列化が無くても通ってしまう
   */
  async function signTogether(requests: Partial<SignedCheckpointInput>[]): Promise<SignResult[]> {
    await call(`/test/hold-kv?untilCalls=${requests.length}`);
    const results = await Promise.all(requests.map((overrides) => sign(overrides)));
    await call('/test/hold-kv?untilCalls=0');
    return results;
  }

  const count = (results: SignResult[], outcome: number | string) =>
    results.filter(({ status, code }) => status === outcome || code === outcome).length;

  it('returns one and the same envelope for identical checkpoints sent at the same time', async () => {
    const results = await signTogether(Array.from({ length: 8 }, () => ({})));
    expect(count(results, 200)).toBe(8);
    expect(new Set(results.map(({ envelope }) => JSON.stringify(envelope))).size).toBe(1);
  });

  it('signs only one of several different checkpoints that claim the same index at the same time', async () => {
    const results = await signTogether(['1', '2', '3', '4'].map((digit) => ({ chainHash: digit.repeat(64) })));
    expect(count(results, 200)).toBe(1);
    expect(count(results, 'CHECKPOINT_CONFLICT')).toBe(3);
  });

  it('admits exactly 64 tabs when more start at the same time', async () => {
    const results = await signTogether(Array.from({ length: 70 }, (_, i) => ({ tabId: `tab-${i}` })));
    expect(count(results, 200)).toBe(64);
    expect(count(results, 'TAB_LIMIT_EXCEEDED')).toBe(6);
    expect((await inspect()).rows).toHaveLength(64);
  });

  it('continues from storage after the object was evicted from memory', async () => {
    const first = await sign();
    const second = await sign({ checkpointIndex: 1 });
    expect((await inspect()).callsSinceStart).toBe(2);
    await harness.getWorker().evictDurableObject(CLASS_NAME, { name: sessionId });
    expect((await inspect()).callsSinceStart).toBe(0);
    // 別の機械で起き直して、時計が戻っていた場合
    await setClockOffset(-60_000);

    expect((await sign({ checkpointIndex: 1 })).envelope).toEqual(second.envelope);
    expect((await sign({ checkpointIndex: 0 })).code).toBe('NON_MONOTONIC');
    const third = await sign({ checkpointIndex: 2 });
    expect(third.envelope?.payload.firstSeenAt).toBe(first.envelope?.payload.firstSeenAt);
    expect(Date.parse(third.envelope!.payload.serverTimestamp)).toBeGreaterThan(
      Date.parse(second.envelope!.payload.serverTimestamp)
    );
  });

  it('answers 503 when the object is reset during a call, and the same request then succeeds', async () => {
    const first = await sign();
    await call('/test/abort-next');
    expect(await sign({ checkpointIndex: 1 })).toMatchObject({ status: 503, code: 'SESSION_STATE_UNAVAILABLE' });

    const resent = await sign({ checkpointIndex: 1 });
    expect(resent.status).toBe(200);
    expect(resent.envelope?.payload.firstSeenAt).toBe(first.envelope?.payload.firstSeenAt);
    expect((await sign({ checkpointIndex: 1 })).envelope).toEqual(resent.envelope);
  });

  it('takes over a record from KV and copies the first signature of a new tab to KV', async () => {
    const env = await harness.getWorker<{ CHECKPOINT_SESSIONS: KVNamespace }>().getEnv();
    const inKv: SessionRecord = {
      proofSpec: 'typing-proof@2',
      firstSeenAt: '2026-01-02T03:04:05.678Z',
      lastCheckpointIndex: 6,
      lastServerTimestamp: new Date().toISOString(),
      signedCount: 7,
    };
    await env.CHECKPOINT_SESSIONS.put(`session:${sessionId}:from-kv`, JSON.stringify(inKv));

    const continued = await sign({ tabId: 'from-kv', checkpointIndex: 7 });
    expect(continued.envelope?.payload.firstSeenAt).toBe(inKv.firstSeenAt);

    const started = await sign({ tabId: 'new' });
    expect(await env.CHECKPOINT_SESSIONS.get(`session:${sessionId}:new`, 'json')).toMatchObject({
      firstSeenAt: started.envelope?.payload.firstSeenAt,
      lastEnvelope: started.envelope,
    });
  });

  // ADR-1416 の費用の試算の前提。索引や 2 つ目の行を足すと、ここが赤くなる
  it('writes one row for each signature after the first', async () => {
    await sign();
    const { totalChanges } = await inspect();
    await sign({ checkpointIndex: 1 });
    await sign({ checkpointIndex: 2 });
    expect((await inspect()).totalChanges - totalChanges).toBe(2);
  });

  describe('when the alarm fires', () => {
    /** オブジェクトの時計で 30 日前の少し後に署名し、本物のアラームが `delayMs` 後に鳴るようにする */
    async function signAlmostThirtyDaysAgo(overrides: Partial<SignedCheckpointInput>, delayMs: number): Promise<void> {
      await setClockOffset(delayMs - SESSION_TOKEN_MAX_AGE_MS);
      expect((await sign(overrides)).status).toBe(200);
      await setClockOffset(0);
    }

    it('leaves nothing in an object whose last signature is 30 days old', async () => {
      await signAlmostThirtyDaysAgo({}, 1500);
      expect(await inspect()).toMatchObject({ rows: [expect.anything()], alarm: expect.any(Number) });
      await vi.waitFor(async () => expect(await inspect()).toMatchObject({ rows: [], alarm: null }), 5000);
    });

    it('keeps the tab signed within 30 days and waits for its expiry', async () => {
      await signAlmostThirtyDaysAgo({ tabId: 'old' }, 1500);
      const recent = await sign({ tabId: 'recent' });
      await vi.waitFor(async () => expect((await inspect()).rows.map(([key]) => key)).toEqual(['tab:recent']), 5000);
      expect((await inspect()).alarm).toBe(
        Date.parse(recent.envelope!.payload.serverTimestamp) + SESSION_TOKEN_MAX_AGE_MS
      );
    });
  });
});
