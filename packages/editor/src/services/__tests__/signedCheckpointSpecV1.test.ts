/**
 * SignedCheckpointService の仕様別の扱い (#935)。
 *
 * typing-proof@1 のタブは、sign の body に `proofSpec` を同送し、次の cp の `previousSignedCheckpointHash` を
 * `computeCheckpointLinkHashV1` で取る。legacy のタブの body・連鎖 hash は従来のまま (`proofSpec` を足さない)。
 */

import { describe, expect, it, vi } from 'vitest';
import { typingProofV1 } from '@typedcode/shared';
import type { CheckpointData } from '@typedcode/shared';
import { SignedCheckpointService } from '../SignedCheckpointService.js';
import type { AnySessionToken } from '../sessionToken.js';

const SESSION = 'session-1';
const TAB = 'tab-1';
const INITIAL = 'a'.repeat(64);

function makeCheckpoint(eventIndex: number): CheckpointData {
  return { eventIndex, hash: 'b'.repeat(64), timestamp: eventIndex * 1000, contentHash: 'c'.repeat(64) };
}

/** 送られた body から V1 の署名済み envelope (署名は形だけ) を組んで返す Worker のスタブ */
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

function createService(spec: 'legacy' | 'typing-proof@1') {
  const bodies: Array<Record<string, unknown>> = [];
  const attached: Array<{ eventIndex: number; payload: unknown }> = [];
  const token = { payload: { sessionId: SESSION }, signature: 'sig', keyId: 'k' } as unknown as AnySessionToken;
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    bodies.push(body);
    if (spec === 'typing-proof@1') return v1Response(body);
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
    spec,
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

describe('SignedCheckpointService per proof spec (#935)', () => {
  it('sends proofSpec and chains the next cp with the typing-proof@1 link hash', async () => {
    const { service, bodies, attached } = createService('typing-proof@1');

    service.handleNewCheckpoint(makeCheckpoint(0));
    await vi.waitFor(() => expect(attached).toHaveLength(1));
    service.handleNewCheckpoint(makeCheckpoint(5));
    await vi.waitFor(() => expect(attached).toHaveLength(2), { timeout: 2000 });

    expect(bodies.map((body) => body.proofSpec)).toEqual(['typing-proof@1', 'typing-proof@1']);
    expect(bodies[1]!.previousSignedCheckpointHash).toBe(
      typingProofV1.computeCheckpointLinkHashV1(attached[0]!.payload as typingProofV1.SignedCheckpointPayloadV1)
    );
    service.dispose();
  });

  it('keeps the legacy body free of proofSpec and chains with the legacy hash', async () => {
    const { service, bodies, attached } = createService('legacy');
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
});
