/**
 * 通信が戻った直後の提出 (#1058) のテスト。
 *
 * - サーバの応答が無かった cp は、`waitForFlush` を呼ぶと再送の予約時刻を待たずに 1 回だけ送る (短いばらつき付き)。
 *   サーバが応答した失敗は、提出のときも予約時刻を守る (#1008。503 の回帰テストは `signedCheckpointBackoff.test.ts`)
 * - 署名が付き続けている間は待ちを延ばし、延ばしても全体の上限を超えない。付かなければ延ばさない
 * - 断の長さと、ブラウザが断に気付いたかの組み合わせを 100 セッション分再現し、末尾に署名が付く割合を固定する
 *
 * typing-proof@1 のタブで回す (連鎖 hash が同期の計算なので、fake timers の時計だけで進み方が決まる)。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckpointData } from '@typedcode/shared';
import {
  SIGNING_FLUSH_MAX_MS,
  SIGNING_FLUSH_RESEND_JITTER_MS,
  SIGNING_FLUSH_TIMEOUT_MS,
} from '../../config/timeouts.js';
import { SignedCheckpointService, type SignedCheckpointServiceOptions } from '../SignedCheckpointService.js';
import type { AnySessionToken } from '../sessionToken.js';

const SESSION = 'session-1';
const TAB = 'tab-1';

function makeCheckpoint(eventIndex: number): CheckpointData {
  return { eventIndex, hash: 'b'.repeat(64), timestamp: eventIndex * 1000, contentHash: 'c'.repeat(64) };
}

/** 送られた body から V1 の署名済み envelope (署名は形だけ) を組んだ応答 */
function v1Response(body: Record<string, unknown>): Response {
  const payload = {
    kind: 'signed-checkpoint',
    specVersion: 1,
    proofSpec: 'typing-proof@1',
    sessionId: body.sessionId,
    tabId: body.tabId,
    checkpointIndex: body.checkpointIndex,
    eventIndex: body.eventIndex,
    initialEventChainHash: body.initialEventChainHash,
    chainHash: body.chainHash,
    contentHash: body.contentHash,
    previousSignedCheckpointHash: body.previousSignedCheckpointHash,
    totalEventsSincePrevious: body.totalEventsSincePrevious,
    poswIterations: 1000,
    clientTimestamp: body.clientTimestamp,
    serverTimestamp: '2026-12-01T00:00:01.000Z',
    firstSeenAt: '2026-12-01T00:00:00.000Z',
  };
  const envelope = { payload, signature: 'sig', keyId: 'test-key', algorithm: 'ECDSA-P256' };
  return { ok: true, json: async () => ({ envelope }) } as unknown as Response;
}

const UNAVAILABLE = { ok: false, status: 503, json: async () => ({ error: 'KV unavailable' }) } as unknown as Response;
/** 応答の頭は届いたが、本文の途中で切れた */
const BROKEN_BODY = {
  ok: true,
  status: 200,
  json: async () => {
    throw new TypeError('network error while reading the body');
  },
} as unknown as Response;

/** `unreachable` は応答の無い失敗 (fetch が reject する)、`hang` は応答が返らないまま */
type Reply = 'ok' | 'unreachable' | '503' | 'broken-body' | 'hang';

/** 応答を台本で決める Worker のスタブ。`script(n)` が n 回目 (0 始まり) の応答を決め、'ok' は `roundTripMs` かかる */
function createSigningApi(script: (n: number) => Reply, roundTripMs = 0) {
  const bodies: Array<Record<string, unknown>> = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const reply = script(bodies.length);
    bodies.push(body);
    maxInFlight = Math.max(maxInFlight, ++inFlight);
    try {
      if (reply === 'unreachable') throw new TypeError('Failed to fetch');
      if (reply === 'hang') await new Promise(() => {});
      if (roundTripMs > 0) await new Promise((resolve) => setTimeout(resolve, roundTripMs));
      if (reply === '503') return UNAVAILABLE;
      if (reply === 'broken-body') return BROKEN_BODY;
      return v1Response(body);
    } finally {
      inFlight--;
    }
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies, requests: () => bodies.length, maxInFlight: () => maxInFlight };
}

/** 再送の予約は 30 秒後 (`[30, 60)` 秒の下端)。5 秒の待ちの中では、繰り上げない限り送られない */
const RETRY_DELAY_MS = 30_000;

function createService(
  overrides: Partial<SignedCheckpointServiceOptions> & Pick<SignedCheckpointServiceOptions, 'fetchImpl'>
) {
  const attached: number[] = [];
  const token = { payload: { sessionId: SESSION }, signature: 'sig', keyId: 'k' } as unknown as AnySessionToken;
  const service = new SignedCheckpointService({
    apiUrl: 'http://localhost:9999',
    sessionId: SESSION,
    tabId: TAB,
    spec: 'typing-proof@1',
    getInitialEventChainHash: () => 'a'.repeat(64),
    getSessionStartToken: () => token,
    attachSignature: (eventIndex) => {
      attached.push(eventIndex);
      return true;
    },
    isOnline: () => true,
    backoffSchedule: [RETRY_DELAY_MS * 2],
    random: () => 0,
    ...overrides,
  });
  return { service, attached };
}

/** `promise` が決着した時刻 (今からの ms)。`limitMs` までに決着しなければ null */
async function settledAfter(promise: Promise<unknown>, limitMs: number): Promise<number | null> {
  const startedAt = Date.now();
  let at: number | null = null;
  void promise.then(() => {
    at = Date.now() - startedAt;
  });
  await vi.advanceTimersByTimeAsync(limitMs);
  return at;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('SignedCheckpointService.waitForFlush after an unanswered request (#1058)', () => {
  it('resends a checkpoint whose request got no response after the injected jitter instead of its scheduled retry time', async () => {
    const api = createSigningApi((n) => (n === 0 ? 'unreachable' : 'ok'));
    let random = 0;
    const { service, attached } = createService({ fetchImpl: api.fetchImpl, random: () => random });
    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(0);

    random = 0.5;
    void service.waitForFlush(5000);
    await vi.advanceTimersByTimeAsync(SIGNING_FLUSH_RESEND_JITTER_MS / 2 - 1);
    const beforeJitter = api.requests();
    await vi.advanceTimersByTimeAsync(1);

    expect({ beforeJitter, afterJitter: api.requests(), attached }).toEqual({
      beforeJitter: 1,
      afterJitter: 2,
      attached: [0],
    });
    service.dispose();
  });

  it('sends only one early request per wait and returns at the timeout when the network is still down', async () => {
    const api = createSigningApi(() => 'unreachable');
    const { service } = createService({ fetchImpl: api.fetchImpl });
    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(0);

    const wait = service.waitForFlush(SIGNING_FLUSH_TIMEOUT_MS, SIGNING_FLUSH_MAX_MS);
    const returnedAt = await settledAfter(wait, SIGNING_FLUSH_MAX_MS);

    expect({ returnedAt, early: api.requests() - 1, result: await wait }).toEqual({
      returnedAt: SIGNING_FLUSH_TIMEOUT_MS,
      early: 1,
      result: { outcome: 'timeout', flushed: false, remaining: 1, attached: 0, abandoned: 0 },
    });
    service.dispose();
  });

  it('goes back to the regular backoff after the early request fails', async () => {
    const api = createSigningApi(() => 'unreachable');
    const { service } = createService({ fetchImpl: api.fetchImpl });
    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(0);

    void service.waitForFlush(5000); // 乱数 0 なので、早めた送信はすぐ出て失敗する
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS - 1);
    const beforeSchedule = api.requests();
    await vi.advanceTimersByTimeAsync(1);

    expect({ beforeSchedule, atSchedule: api.requests() }).toEqual({ beforeSchedule: 2, atSchedule: 3 });
    service.dispose();
  });

  it('keeps the scheduled retry time when it comes before the jittered time', async () => {
    const api = createSigningApi((n) => (n === 0 ? 'unreachable' : 'ok'));
    let random = 0;
    const { service } = createService({ fetchImpl: api.fetchImpl, random: () => random });
    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS - 100);

    random = 0.9;
    void service.waitForFlush(5000);
    await vi.advanceTimersByTimeAsync(100);

    expect(api.requests()).toBe(2);
    service.dispose();
  });

  it.each<[string, Reply[]]>([
    ['a response whose body could not be read', ['broken-body']],
    ['a 503 that follows an unanswered request', ['unreachable', '503']],
  ])('does not resend early after %s', async (_name, replies) => {
    const api = createSigningApi((n) => replies[n] ?? 'ok');
    const { service } = createService({ fetchImpl: api.fetchImpl });
    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(RETRY_DELAY_MS * (replies.length - 1));
    expect(api.requests()).toBe(replies.length);

    void service.waitForFlush(5000);
    await vi.advanceTimersByTimeAsync(5000);

    expect(api.requests()).toBe(replies.length);
    service.dispose();
  });

  it('saves the early resend while the browser is offline and spreads it with the jitter once the browser is back online', async () => {
    const api = createSigningApi((n) => (n === 0 ? 'unreachable' : 'ok'));
    let online = true;
    let random = 0;
    const { service, attached } = createService({
      fetchImpl: api.fetchImpl,
      isOnline: () => online,
      random: () => random,
    });
    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(0);

    online = false;
    random = 0.8;
    void service.waitForFlush(5000);
    await vi.advanceTimersByTimeAsync(2000);
    online = true;
    // 次の見直し (100 ms 後まで) で繰り上げ、そこから 400 ms 後に送る
    await vi.advanceTimersByTimeAsync(SIGNING_FLUSH_RESEND_JITTER_MS * 0.8 - 1);
    const beforeJitter = api.requests();
    await vi.advanceTimersByTimeAsync(101);

    expect({ beforeJitter, afterJitter: api.requests(), attached }).toEqual({
      beforeJitter: 1,
      afterJitter: 2,
      attached: [0],
    });
    service.dispose();
  });

  it('sends the early resend and the checkpoints behind it in ascending order, one at a time, with the same client timestamp', async () => {
    const api = createSigningApi((n) => (n === 0 ? 'unreachable' : 'ok'), 200);
    const { service, attached } = createService({ fetchImpl: api.fetchImpl });
    for (const i of [0, 10, 20]) {
      service.handleNewCheckpoint(makeCheckpoint(i));
      await vi.advanceTimersByTimeAsync(1000);
    }

    void service.waitForFlush(5000);
    await vi.advanceTimersByTimeAsync(5000);

    expect({
      order: api.bodies.map((b) => b.eventIndex),
      maxInFlight: api.maxInFlight(),
      attached,
      sameClientTimestamp: api.bodies[1]!.clientTimestamp === api.bodies[0]!.clientTimestamp,
    }).toEqual({ order: [0, 0, 10, 20], maxInFlight: 1, attached: [0, 10, 20], sameClientTimestamp: true });
    service.dispose();
  });
});

describe('SignedCheckpointService.waitForFlush extension while signatures arrive (#1058)', () => {
  /** オフラインの間に `count` 件を積み、オンラインに戻った瞬間に提出の待ちを始める */
  function submitBacklog(count: number, script: (n: number) => Reply, roundTripMs: number) {
    let online = false;
    const api = createSigningApi(script, roundTripMs);
    const { service } = createService({ fetchImpl: api.fetchImpl, isOnline: () => online });
    for (let i = 0; i < count; i++) service.handleNewCheckpoint(makeCheckpoint(i * 10));
    online = true;
    return { service, wait: service.waitForFlush(SIGNING_FLUSH_TIMEOUT_MS, SIGNING_FLUSH_MAX_MS) };
  }

  it('keeps waiting past the timeout until every checkpoint is signed while signatures keep arriving', async () => {
    const { service, wait } = submitBacklog(12, () => 'ok', 500);

    await vi.advanceTimersByTimeAsync(7000);

    expect(await wait).toMatchObject({ outcome: 'complete', attached: 12 });
    service.dispose();
  });

  it('returns at the overall limit even though signatures are still arriving', async () => {
    const { service, wait } = submitBacklog(100, () => 'ok', 450);

    expect(await settledAfter(wait, 60_000)).toBe(SIGNING_FLUSH_MAX_MS);
    expect(await wait).toMatchObject({ outcome: 'timeout' });
    service.dispose();
  });

  it('returns one timeout after the last signature when no more signatures arrive', async () => {
    const { service, wait } = submitBacklog(3, (n) => (n === 0 ? 'ok' : 'hang'), 1000);

    expect(await settledAfter(wait, 60_000)).toBe(1000 + SIGNING_FLUSH_TIMEOUT_MS);
    service.dispose();
  });
});

/** seed から決まる `[0, 1)` の乱数列 (mulberry32) */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/**
 * Issue #1058 の表の 1 行を仮想の時計で再現する。断の間は 10 秒ごとに cp を作り (届かない要求は即座に失敗する)、
 * 復旧と同時に最終 cp を作って、export と同じ引数で `waitForFlush` を呼ぶ。往復は 450 ms (KV の遅延の既定値)。
 * 再送の間隔・試行上限は製品の既定のまま使う
 */
async function submitRightAfterOutage({ noticed, outageMs }: { noticed: boolean; outageMs: number }) {
  const sessions = 100;
  let connected = false;
  const members = Array.from({ length: sessions }, (_, i) => {
    const api = createSigningApi(() => (connected ? 'ok' : 'unreachable'), 450);
    return createService({
      fetchImpl: api.fetchImpl,
      isOnline: () => connected || !noticed,
      backoffSchedule: undefined,
      random: seededRandom(i + 1),
    });
  });
  const createAll = (eventIndex: number) => {
    for (const { service } of members) service.handleNewCheckpoint(makeCheckpoint(eventIndex));
  };
  for (let at = 0; at < outageMs; at += 10_000) {
    createAll(at / 1000);
    await vi.advanceTimersByTimeAsync(10_000);
  }

  connected = true;
  const tail = outageMs / 1000;
  createAll(tail);
  const waits = members.map(({ service }) => service.waitForFlush(SIGNING_FLUSH_TIMEOUT_MS, SIGNING_FLUSH_MAX_MS));
  const tailSignedRate = () => members.filter(({ attached }) => attached.includes(tail)).length / sessions;
  await vi.advanceTimersByTimeAsync(5000);
  const within5s = tailSignedRate();
  const maxPendingAt5s = Math.max(...members.map(({ service }) => service.pendingCount()));
  await vi.advanceTimersByTimeAsync(SIGNING_FLUSH_MAX_MS);
  const results = await Promise.all(waits);
  for (const { service } of members) service.dispose();
  return { within5s, maxPendingAt5s, complete: results.filter((r) => r.outcome === 'complete').length / sessions };
}

describe('submitting right after an outage (#1058)', () => {
  it('signs the final checkpoint within 5 seconds in at least 95% of sessions after a 60 s outage the browser did not notice', async () => {
    const { within5s } = await submitRightAfterOutage({ noticed: false, outageMs: 60_000 });

    expect(within5s).toBeGreaterThanOrEqual(0.95);
  });
});
