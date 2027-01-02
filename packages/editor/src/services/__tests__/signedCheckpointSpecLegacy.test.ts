/**
 * SignedCheckpointService の legacy のタブの扱い (#935)。body と連鎖 hash は従来のまま (`proofSpec` を足さない)。
 * typing-proof@2 のタブは `signedCheckpointSpecV2.test.ts`。
 */

import { describe, expect, it, vi } from 'vitest';
import type { CheckpointData } from '@typedcode/shared';
import { SignedCheckpointService } from '../SignedCheckpointService.js';
import type { AnySessionToken } from '../sessionToken.js';

const SESSION = 'session-1';
const TAB = 'tab-1';
const INITIAL = 'a'.repeat(64);

function makeCheckpoint(eventIndex: number): CheckpointData {
  return { eventIndex, hash: 'b'.repeat(64), timestamp: eventIndex * 1000, contentHash: 'c'.repeat(64) };
}

function createService() {
  const bodies: Array<Record<string, unknown>> = [];
  const attached: Array<{ eventIndex: number; payload: unknown }> = [];
  const token = { payload: { sessionId: SESSION }, signature: 'sig', keyId: 'k' } as unknown as AnySessionToken;
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    bodies.push(body);
    return {
      ok: true,
      json: async () => ({
        envelope: {
          payload: {
            version: 1,
            ...body,
            serverTimestamp: '2026-12-01T00:00:01.000Z',
            firstSeenAt: '2026-12-01T00:00:00.000Z',
            poswIterations: 1000,
          },
          signature: 'sig',
          keyId: 'test-key',
          algorithm: 'ECDSA-P256',
        },
      }),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  const service = new SignedCheckpointService({
    apiUrl: 'http://localhost:9999',
    sessionId: SESSION,
    tabId: TAB,
    spec: 'legacy',
    getInitialEventChainHash: () => INITIAL,
    getSessionStartToken: () => token,
    attachSignature: (eventIndex, envelope) => {
      attached.push({ eventIndex, payload: envelope.payload });
      return true;
    },
    isOnline: () => true,
    fetchImpl,
    backoffSchedule: [10],
    maxAttemptsPerCheckpoint: 3,
  });
  return { service, bodies, attached };
}

describe('SignedCheckpointService for a legacy tab (#935)', () => {
  it('keeps the legacy body free of proofSpec and chains with the legacy hash', async () => {
    const { service, bodies, attached } = createService();
    const { hashSignedCheckpointPayload } = await import('@typedcode/shared/checkpoint');

    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.waitFor(() => expect(attached).toHaveLength(1));
    service.handleNewCheckpoint(makeCheckpoint(5));
    await vi.waitFor(() => expect(attached).toHaveLength(2), { timeout: 2000 });

    expect('proofSpec' in bodies[0]!).toBe(false);
    expect(bodies[1]!.previousSignedCheckpointHash).toBe(
      await hashSignedCheckpointPayload(attached[0]!.payload as never)
    );
    service.dispose();
  });

  // #1669: タブを開いたまま新しい版が配信されると、まだ読んでいない chunk は取れない。署名の途中で chunk を読みに行かない
  it('keeps signing when a chunk of the running build can no longer be loaded', async () => {
    vi.doMock('@typedcode/shared/checkpoint', () => {
      throw new TypeError('Failed to fetch dynamically imported module');
    });
    const { service, bodies, attached } = createService();
    try {
      service.handleNewCheckpoint(makeCheckpoint(0));
      await vi.waitFor(() => expect(attached).toHaveLength(1));
      service.handleNewCheckpoint(makeCheckpoint(5));
      await vi.waitFor(() => expect(attached.map((a) => a.eventIndex)).toEqual([0, 5]), { timeout: 2000 });
      expect(bodies).toHaveLength(2);
    } finally {
      service.dispose();
      vi.doUnmock('@typedcode/shared/checkpoint');
    }
  });
});
