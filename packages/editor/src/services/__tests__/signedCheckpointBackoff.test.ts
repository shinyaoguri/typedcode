/**
 * SignedCheckpointService の再送予約 (#1008) のテスト。
 *
 * 503 などで再送を予約した cp は、予約時刻まで送らない。提出時の `waitForFlush` のポーリングや、後続の
 * checkpoint の追加 (`handleNewCheckpoint`) が予約より先に同じ要求を出すと、障害時に要求が集中し、
 * 試行上限 (`maxAttemptsPerCheckpoint`) も復旧前に使い切る。再送時刻は注入した乱数で散らし
 * (複数端末の同時復帰で同じ時刻に揃えない)、タブを破棄した後は再送しない。
 * 時計は fake timers、乱数は `random` の注入で決める (実時間に依存しない)。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SignedCheckpointService, type SignedCheckpointServiceOptions } from '../SignedCheckpointService.js';
import type { CheckpointData, SessionStartToken, SignedCheckpointEnvelope } from '@typedcode/shared';

const SESSION = 'session-1';
const TAB = 'tab-1';

function makeToken(): SessionStartToken {
  return {
    payload: { sessionId: SESSION },
    signature: 'sig',
    keyId: 'test-key',
    algorithm: 'ECDSA-P256',
  } as unknown as SessionStartToken;
}

function makeCheckpoint(eventIndex: number): CheckpointData {
  return { eventIndex, hash: 'b'.repeat(64), timestamp: eventIndex * 1000, contentHash: 'c'.repeat(64) };
}

/** 送られた body をそのまま署名した形の envelope (署名は形だけ) */
function envelopeFor(body: Record<string, unknown>): SignedCheckpointEnvelope {
  return {
    payload: {
      version: 1,
      ...body,
      serverTimestamp: '2026-12-01T00:00:01.000Z',
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      poswIterations: 1,
    },
    signature: 'sig',
    keyId: 'test-key',
    algorithm: 'ECDSA-P256',
  } as unknown as SignedCheckpointEnvelope;
}

const UNAVAILABLE = { ok: false, status: 503, json: async () => ({ error: 'KV unavailable' }) } as unknown as Response;

/**
 * 応答を台本で決める Worker のスタブ。`script(n)` が n 回目 (0 始まり) の応答を返す ('ok' は送られた body の署名)。
 * 送った body と、同時に応答待ちの要求の数の最大値を記録する。
 */
function createSigningApi(script: (n: number) => 'ok' | '503' | 'rate-limited', responseDelayMs = 0) {
  const bodies: Array<Record<string, unknown>> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const n = bodies.length;
    bodies.push(body);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    try {
      if (responseDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, responseDelayMs));
      const reply = script(n);
      if (reply === '503') return UNAVAILABLE;
      if (reply === 'rate-limited') return RATE_LIMITED;
      return { ok: true, json: async () => ({ envelope: envelopeFor(body) }) } as unknown as Response;
    } finally {
      inFlight--;
    }
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies, requests: () => bodies.length, maxInFlight: () => maxInFlight };
}

function createService(
  overrides: Partial<SignedCheckpointServiceOptions> & Pick<SignedCheckpointServiceOptions, 'fetchImpl'>
) {
  const attached: number[] = [];
  const service = new SignedCheckpointService({
    apiUrl: 'http://localhost:9999',
    sessionId: SESSION,
    tabId: TAB,
    getInitialEventChainHash: () => 'a'.repeat(64),
    getSessionStartToken: () => makeToken(),
    attachSignature: (eventIndex) => {
      attached.push(eventIndex);
      return true;
    },
    isOnline: () => true,
    backoffSchedule: [1000],
    maxAttemptsPerCheckpoint: 5,
    // 乱数 0.5 → 再送は [500, 1000) の真ん中の 750ms 後
    random: () => 0.5,
    ...overrides,
  });
  return { service, attached };
}

/** attach → queue 削除の間の連鎖 hash (動的 import と crypto.subtle) は実時間の非同期なので、fake timers を進めつつ待つ */
async function settle(service: SignedCheckpointService): Promise<void> {
  await vi.waitFor(async () => {
    await vi.advanceTimersByTimeAsync(0);
    expect(service.pendingCount()).toBe(0);
  });
}

/**
 * `promise` が決着するまで fake timers を少しずつ進める。attach の後の連鎖 hash は実時間の非同期なので、
 * 一度に大きく進めると fake の時計だけが先に行き、後続の cp が進まないまま待機の期限を過ぎる
 */
async function drive<T>(promise: Promise<T>, stepMs = 50): Promise<T> {
  let settled = false;
  void promise.finally(() => {
    settled = true;
  });
  await vi.waitFor(
    async () => {
      await vi.advanceTimersByTimeAsync(stepMs);
      expect(settled).toBe(true);
    },
    { timeout: 10_000, interval: 1 }
  );
  return promise;
}

const RATE_LIMITED = {
  ok: false,
  status: 429,
  json: async () => ({ error: 'Too many signing requests for this session; retry later', code: 'RATE_LIMITED' }),
} as unknown as Response;

describe('SignedCheckpointService retry scheduling (#1008)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps a rate-limited checkpoint queued and signs it at the scheduled retry (#1328)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const api = createSigningApi((n) => (n === 0 ? 'rate-limited' : 'ok'));
    const { service, attached } = createService({ fetchImpl: api.fetchImpl });

    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(749);
    expect({ requests: api.requests(), pending: service.pendingCount(), attached }).toEqual({
      requests: 1,
      pending: 1,
      attached: [],
    });

    await vi.advanceTimersByTimeAsync(1);
    await settle(service);
    expect({ requests: api.requests(), attached }).toEqual({ requests: 2, attached: [0] });
    service.dispose();
  });

  it('does not resend a checkpoint before its scheduled retry time while waitForFlush polls', async () => {
    const api = createSigningApi((n) => (n === 0 ? '503' : 'ok'));
    const { service } = createService({ fetchImpl: api.fetchImpl });

    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(0);
    expect(api.fetchImpl).toHaveBeenCalledTimes(1);

    const wait = service.waitForFlush(5000);
    await vi.advanceTimersByTimeAsync(749);

    expect(api.fetchImpl).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    await wait;
    service.dispose();
  });

  it('does not resend a checkpoint before its scheduled retry time when a later checkpoint is added', async () => {
    const api = createSigningApi((n) => (n === 0 ? '503' : 'ok'));
    const { service } = createService({ fetchImpl: api.fetchImpl });

    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(0);
    service.handleNewCheckpoint(makeCheckpoint(10));
    await vi.advanceTimersByTimeAsync(100);
    service.handleNewCheckpoint(makeCheckpoint(20));
    await vi.advanceTimersByTimeAsync(649);

    expect(api.fetchImpl).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it('resends the failed checkpoint at its scheduled retry time', async () => {
    const api = createSigningApi((n) => (n === 0 ? '503' : 'ok'));
    const { service, attached } = createService({ fetchImpl: api.fetchImpl });

    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(750);

    expect(api.fetchImpl).toHaveBeenCalledTimes(2);
    await settle(service);
    expect(attached).toEqual([0]);
    service.dispose();
  });

  it('after recovery signs queued checkpoints in ascending order, one request at a time, each attached once with an idempotent resend', async () => {
    let online = false;
    // 1 回目 (cp 0) だけ 503、各応答は 200ms かかる
    const api = createSigningApi((n) => (n === 0 ? '503' : 'ok'), 200);
    const { service, attached } = createService({ fetchImpl: api.fetchImpl, isOnline: () => online });

    // オフラインの間に積んだ cp (積んだ順は昇順でなくてもよい: restore の再投入など)
    for (const eventIndex of [10, 0, 20]) service.handleNewCheckpoint(makeCheckpoint(eventIndex));
    online = true;
    const wait = service.waitForFlush(10_000);
    // 応答待ちの間に後続の cp を足しても、同時に 2 本目を出さない
    await vi.advanceTimersByTimeAsync(100);
    service.handleNewCheckpoint(makeCheckpoint(30));
    await drive(wait);

    expect({
      order: api.bodies.map((b) => b.eventIndex),
      maxInFlight: api.maxInFlight(),
      attached,
      resendKeepsClientTimestamp: api.bodies[1]!.clientTimestamp === api.bodies[0]!.clientTimestamp,
    }).toEqual({
      order: [0, 0, 10, 20, 30],
      maxInFlight: 1,
      attached: [0, 10, 20, 30],
      resendKeepsClientTimestamp: true,
    });
    service.dispose();
  });

  it('gives up on a checkpoint after exactly maxAttemptsPerCheckpoint requests even while waitForFlush polls', async () => {
    const api = createSigningApi(() => '503');
    const { service } = createService({ fetchImpl: api.fetchImpl, maxAttemptsPerCheckpoint: 3 });

    service.handleNewCheckpoint(makeCheckpoint(0));
    const wait = service.waitForFlush(60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    await wait;

    expect({ requests: api.requests(), pending: service.pendingCount() }).toEqual({
      requests: 3,
      pending: 0,
    });
    service.dispose();
  });

  it('spreads the retry time with the injected random so devices recovering together do not resend at the same instant', async () => {
    const early = createSigningApi((n) => (n === 0 ? '503' : 'ok'));
    const late = createSigningApi((n) => (n === 0 ? '503' : 'ok'));
    const a = createService({ fetchImpl: early.fetchImpl, random: () => 0 });
    const b = createService({ fetchImpl: late.fetchImpl, random: () => 0.99 });

    a.service.handleNewCheckpoint(makeCheckpoint(0));
    b.service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(500);
    const atHalf = [early.requests(), late.requests()];
    await vi.advanceTimersByTimeAsync(495);
    const atCeiling = [early.requests(), late.requests()];

    expect({ atHalf, atCeiling }).toEqual({ atHalf: [2, 1], atCeiling: [2, 2] });
    a.service.dispose();
    b.service.dispose();
  });

  it('does not schedule a resend when a request that was in flight at dispose fails afterwards', async () => {
    let failInFlight: (reason: Error) => void = () => {};
    let requests = 0;
    const fetchImpl = (() => {
      requests++;
      return new Promise<Response>((_resolve, reject) => {
        failInFlight = reject;
      });
    }) as unknown as typeof fetch;
    const { service } = createService({ fetchImpl });

    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(0);
    service.dispose();
    failInFlight(new Error('network down'));
    await vi.advanceTimersByTimeAsync(0);

    expect({ timers: vi.getTimerCount(), requests }).toEqual({
      timers: 0,
      requests: 1,
    });
  });
});
