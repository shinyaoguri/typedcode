/**
 * 復元で記録を切り詰めたタブ (#900 / ADR-0058) の cp を署名に送らない。
 *
 * イベント列の sequence の飛び (#878) で記録を飛びの手前で切り詰めると、飛びより後の署名済み cp も proof から
 * 外れる。`restore` は残った最後の署名から `checkpointIndex` を続けるが、Workers は (sessionId, tabId) ごとに
 * 外れた cp の index を既に受け取っているので 409 で断り、cp ごとにバックオフ再試行して export の
 * `waitForFlush` を待たせる。断られると分かっている要求は送らず、未署名のまま記録を続ける。
 */

import { describe, expect, it, vi } from 'vitest';
import { SignedCheckpointService } from '../SignedCheckpointService.js';
import type { CheckpointData, SessionStartToken, SignedCheckpointEnvelope } from '@typedcode/shared';

const SESSION = 'session-900';
const TAB = 'tab-900';
const FIRST_SEEN_AT = '2026-12-01T00:00:00.000Z';

function makeToken(): SessionStartToken {
  return {
    payload: { sessionId: SESSION },
    signature: 'sig',
    keyId: 'test-key',
    algorithm: 'ECDSA-P256',
  } as unknown as SessionStartToken;
}

function makeEnvelope(checkpointIndex: number, eventIndex: number): SignedCheckpointEnvelope {
  return {
    payload: {
      version: 1,
      sessionId: SESSION,
      tabId: TAB,
      checkpointIndex,
      eventIndex,
      initialEventChainHash: 'a'.repeat(64),
      chainHash: 'b'.repeat(64),
      contentHash: 'c'.repeat(64),
      previousSignedCheckpointHash: null,
      totalEventsSincePrevious: eventIndex + 1,
      clientTimestamp: '2026-12-01T00:00:00.000Z',
      serverTimestamp: '2026-12-01T00:00:01.000Z',
      firstSeenAt: FIRST_SEEN_AT,
      poswIterations: 1,
    },
    signature: 'sig',
    keyId: 'test-key',
    algorithm: 'ECDSA-P256',
  } as unknown as SignedCheckpointEnvelope;
}

function makeCheckpoint(eventIndex: number): CheckpointData {
  return { eventIndex, hash: 'b'.repeat(64), timestamp: eventIndex * 1000, contentHash: 'c'.repeat(64) };
}

/** 切り詰めた後に残った cp: 署名済み (checkpointIndex 2) と、その後の未署名 */
function restoredCheckpoints(): CheckpointData[] {
  return [{ ...makeCheckpoint(5), signature: makeEnvelope(2, 5) }, makeCheckpoint(9)];
}

/** 送られた body を記録し、Workers が index の後退を断るのと同じ 409 を返し続ける fetch */
function createService(recordTrimmed: boolean | undefined) {
  const bodies: Array<{ checkpointIndex: number; eventIndex: number }> = [];
  const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return { ok: false, status: 409, json: async () => ({ error: 'conflict' }) } as unknown as Response;
  }) as unknown as typeof fetch;
  const service = new SignedCheckpointService({
    apiUrl: 'http://localhost:9999',
    sessionId: SESSION,
    tabId: TAB,
    getInitialEventChainHash: () => 'a'.repeat(64),
    getSessionStartToken: () => makeToken(),
    attachSignature: () => true,
    isOnline: () => true,
    fetchImpl,
    backoffSchedule: [600_000],
    maxAttemptsPerCheckpoint: 10,
    ...(recordTrimmed === undefined ? {} : { recordTrimmed }),
  });
  return { service, fetchImpl, bodies };
}

describe('SignedCheckpointService for a record trimmed on restore (#900)', () => {
  it('never sends a sign request for a trimmed record and lets export finish without waiting', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { service, fetchImpl } = createService(true);

    await service.restore(restoredCheckpoints());
    service.handleNewCheckpoint(makeCheckpoint(14));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(service.pendingCount()).toBe(0);
    const startedAt = Date.now();
    const result = await service.waitForFlush(5000);
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(result).toEqual({ outcome: 'complete', flushed: true, remaining: 0, attached: 0, abandoned: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();

    service.dispose();
    warn.mockRestore();
  });

  it('keeps signing the unsigned checkpoints of a record that was not trimmed from the last signed index', async () => {
    for (const recordTrimmed of [undefined, false]) {
      const { service, bodies } = createService(recordTrimmed);

      await service.restore(restoredCheckpoints());
      await vi.waitFor(() => expect(bodies).toHaveLength(1));

      expect(bodies[0]).toMatchObject({ checkpointIndex: 3, eventIndex: 9 });
      expect(service.pendingCount()).toBe(1);
      service.dispose();
    }
  });
});
