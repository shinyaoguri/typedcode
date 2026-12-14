/**
 * 提出時の署名待ち `waitForFlush` の期限と結果 (#1009) のテスト。
 *
 * - 内部の送信が未完でも、指定の待機時間が過ぎたら提出処理に制御を返す (応答待ちの fetch や連続送信を待ち続けない)。
 *   後から届いた応答で同じ cp を二重に送らず、返した結果も変わらない
 * - 結果は「全件署名 (complete) / 期限超過 (timeout) / 試行断念 (abandoned) / 署名できない (unavailable)」を分け、
 *   キューが空いたこと (`flushed`) と実際に添付できた署名 (`attached`) を区別する。試行上限で外した cp は
 *   `abandoned` に数え、未署名のまま queue が空になっても全件署名とは言わない
 *
 * typing-proof@1 のタブで回す (連鎖 hash が同期の計算なので、fake timers の時計だけで進み方が決まる)。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckpointData } from '@typedcode/shared';
import {
  SignedCheckpointService,
  describeSigningShortfall,
  type SignedCheckpointServiceOptions,
  type SigningFlushResult,
} from '../SignedCheckpointService.js';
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
const TOKEN_INVALID = {
  ok: false,
  status: 401,
  json: async () => ({ code: 'TOKEN_INVALID', error: 'Session start token is invalid' }),
} as unknown as Response;

type Reply = 'ok' | '503' | 'token-invalid' | 'hang';

/**
 * 応答を台本で決める Worker のスタブ。`script(n)` が n 回目 (0 始まり) の応答を決め、各応答は `delayMs` かかる。
 * 'hang' の要求は `release()` で後から成功を返す。
 */
function createSigningApi(script: (n: number) => Reply, delayMs = 0) {
  const bodies: Array<Record<string, unknown>> = [];
  const hanging: Array<() => void> = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const n = bodies.length;
    bodies.push(body);
    const reply = script(n);
    if (reply === 'hang') {
      await new Promise<void>((resolve) => hanging.push(resolve));
      return v1Response(body);
    }
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (reply === '503') return UNAVAILABLE;
    if (reply === 'token-invalid') return TOKEN_INVALID;
    return v1Response(body);
  }) as unknown as typeof fetch;
  return {
    fetchImpl,
    bodies,
    requests: () => bodies.length,
    release: () => {
      for (const resolve of hanging.splice(0)) resolve();
    },
  };
}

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
    backoffSchedule: [1000],
    maxAttemptsPerCheckpoint: 3,
    random: () => 0.5,
    ...overrides,
  });
  return { service, attached };
}

/** `promise` が決着していれば値、まだなら 'pending' */
async function peek<T>(promise: Promise<T>): Promise<T | 'pending'> {
  return Promise.race([promise, Promise.resolve('pending' as const)]);
}

describe('SignedCheckpointService.waitForFlush deadline (#1009)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('returns at the deadline while back-to-back sign requests are still being sent', async () => {
    // オフラインの間に 12 件を積み、オンラインに戻ってから提出する。それぞれ 500ms で成功するので、
    // 提出時の待機が起こした送信は全部を送り切るのに 6 秒かかる
    let online = false;
    const api = createSigningApi(() => 'ok', 500);
    const { service } = createService({ fetchImpl: api.fetchImpl, isOnline: () => online });
    for (let i = 0; i < 12; i++) service.handleNewCheckpoint(makeCheckpoint(i * 10));
    online = true;

    const wait = service.waitForFlush(5000);
    await vi.advanceTimersByTimeAsync(5000);

    expect(await peek(wait)).toMatchObject({ outcome: 'timeout' });
    service.dispose();
  });

  it('returns at the deadline while a single sign request has not been answered', async () => {
    // 提出時の待機が起こした送信 (オフラインの間に積んだ cp) が応答を返さない
    let online = false;
    const api = createSigningApi(() => 'hang');
    const { service } = createService({ fetchImpl: api.fetchImpl, isOnline: () => online });
    service.handleNewCheckpoint(makeCheckpoint(0));
    online = true;

    const wait = service.waitForFlush(5000);
    await vi.advanceTimersByTimeAsync(5000);

    expect(await peek(wait)).toEqual({ outcome: 'timeout', flushed: false, remaining: 1, attached: 0, abandoned: 0 });
    service.dispose();
  });

  it('neither resends the checkpoint nor changes the returned result when the late response arrives after the deadline', async () => {
    let online = false;
    const api = createSigningApi(() => 'hang');
    const { service, attached } = createService({ fetchImpl: api.fetchImpl, isOnline: () => online });
    service.handleNewCheckpoint(makeCheckpoint(0));
    online = true;
    const wait = service.waitForFlush(5000);
    await vi.advanceTimersByTimeAsync(5000);
    const result = await wait;
    const returned = JSON.stringify(result);

    api.release();
    await vi.advanceTimersByTimeAsync(10_000);

    expect({ requests: api.requests(), attached, result: JSON.stringify(result) }).toEqual({
      requests: 1,
      attached: [0],
      result: returned,
    });
    service.dispose();
  });
});

describe('SignedCheckpointService.waitForFlush result (#1009)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function waitFor(service: SignedCheckpointService, timeoutMs = 5000): Promise<SigningFlushResult> {
    const wait = service.waitForFlush(timeoutMs);
    await vi.advanceTimersByTimeAsync(timeoutMs);
    return wait;
  }

  it('reports complete with the attached count when every queued checkpoint is signed', async () => {
    const api = createSigningApi(() => 'ok');
    const { service } = createService({ fetchImpl: api.fetchImpl });
    for (const i of [0, 10, 20]) service.handleNewCheckpoint(makeCheckpoint(i));

    expect(await waitFor(service)).toEqual({
      outcome: 'complete',
      flushed: true,
      remaining: 0,
      attached: 3,
      abandoned: 0,
    });
    service.dispose();
  });

  it('reports abandoned, not complete, when the queue empties because the attempt limit dropped an unsigned checkpoint', async () => {
    const api = createSigningApi(() => '503');
    const { service } = createService({ fetchImpl: api.fetchImpl, maxAttemptsPerCheckpoint: 3 });
    service.handleNewCheckpoint(makeCheckpoint(0));

    expect(await waitFor(service, 10_000)).toEqual({
      outcome: 'abandoned',
      flushed: true,
      remaining: 0,
      attached: 0,
      abandoned: 1,
    });
    service.dispose();
  });

  it('still reports abandoned at export when an earlier checkpoint was given up before the wait and the final one is signed', async () => {
    const api = createSigningApi((n) => (n < 3 ? '503' : 'ok'));
    const { service } = createService({ fetchImpl: api.fetchImpl, maxAttemptsPerCheckpoint: 3 });
    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.advanceTimersByTimeAsync(10_000); // 記録中に 3 回失敗して cp 0 を断念した
    service.handleNewCheckpoint(makeCheckpoint(10)); // 提出時の最終 cp

    expect(await waitFor(service)).toEqual({
      outcome: 'abandoned',
      flushed: true,
      remaining: 0,
      attached: 1,
      abandoned: 1,
    });
    service.dispose();
  });

  it('counts the checkpoints cleared by a permanent token rejection as abandoned', async () => {
    const api = createSigningApi(() => 'token-invalid');
    const { service } = createService({ fetchImpl: api.fetchImpl });
    for (const i of [0, 10]) service.handleNewCheckpoint(makeCheckpoint(i));

    expect(await waitFor(service)).toMatchObject({ outcome: 'abandoned', remaining: 0, abandoned: 2 });
    service.dispose();
  });

  it('reports unavailable without waiting out the timeout when there is no signing token', async () => {
    const api = createSigningApi(() => 'ok');
    const { service } = createService({ fetchImpl: api.fetchImpl, getSessionStartToken: () => null });
    service.handleNewCheckpoint(makeCheckpoint(0));

    const wait = service.waitForFlush(5000);
    await vi.advanceTimersByTimeAsync(0);

    expect(await peek(wait)).toEqual({
      outcome: 'unavailable',
      flushed: false,
      remaining: 1,
      attached: 0,
      abandoned: 0,
    });
    service.dispose();
  });
});

describe('describeSigningShortfall (#1009)', () => {
  const base = { flushed: true, remaining: 0, attached: 2, abandoned: 0 };

  it('returns null when every queued checkpoint was signed', () => {
    expect(describeSigningShortfall({ ...base, outcome: 'complete' })).toBeNull();
  });

  it('describes a shortfall when a checkpoint was given up even though the queue is empty', () => {
    expect(describeSigningShortfall({ ...base, outcome: 'abandoned', abandoned: 1 })).toContain(
      '1 checkpoint(s) gave up'
    );
  });

  it('describes a shortfall when the wait ended with checkpoints still pending', () => {
    expect(describeSigningShortfall({ ...base, outcome: 'timeout', flushed: false, remaining: 3 })).toContain(
      '3 checkpoint(s) still unsigned'
    );
  });
});
