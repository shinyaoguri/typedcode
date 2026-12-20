/**
 * SignedCheckpointService の typing-proof@2 の扱い (#1175)。
 *
 * sign の body に `proofSpec: 'typing-proof@2'` を同送し、次の cp の `previousSignedCheckpointHash` を @2 の式で取る。
 * typing-proof@1 と legacy は `signedCheckpointSpecV1.test.ts` が見る。
 */

import { describe, expect, it, vi } from 'vitest';
import { typingProofV2 } from '@typedcode/shared';
import type { CheckpointData } from '@typedcode/shared';
import { SignedCheckpointService } from '../SignedCheckpointService.js';
import type { AnySessionToken } from '../sessionToken.js';

function checkpoint(eventIndex: number): CheckpointData {
  return { eventIndex, hash: 'b'.repeat(64), timestamp: eventIndex * 1000, contentHash: 'c'.repeat(64) };
}

/** 送られた body から signed-checkpoint@2 の envelope (署名は形だけ) を組んで返す */
function envelopeOf(body: Record<string, unknown>): { payload: typingProofV2.SignedCheckpointPayloadV2 } {
  const { sessionStartToken: _token, ...input } = body;
  const payload = {
    ...input,
    kind: 'signed-checkpoint',
    specVersion: 2,
    proofSpec: 'typing-proof@2',
    serverTimestamp: '2026-12-20T00:00:01.000Z',
    firstSeenAt: '2026-12-20T00:00:01.000Z',
  } as unknown as typingProofV2.SignedCheckpointPayloadV2;
  return { payload };
}

describe('SignedCheckpointService for a typing-proof@2 tab (#1175)', () => {
  it('sends proofSpec and chains the next cp with the typing-proof@2 link hash', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const payloads: typingProofV2.SignedCheckpointPayloadV2[] = [];
    const service = new SignedCheckpointService({
      apiUrl: 'http://localhost:9999',
      sessionId: 'session-1',
      tabId: 'tab-1',
      spec: 'typing-proof@2',
      getInitialEventChainHash: () => 'a'.repeat(64),
      getSessionStartToken: () =>
        ({ payload: { sessionId: 'session-1' }, signature: 'sig' }) as unknown as AnySessionToken,
      attachSignature: (_eventIndex, envelope) => {
        payloads.push(envelope.payload as typingProofV2.SignedCheckpointPayloadV2);
        return true;
      },
      isOnline: () => true,
      fetchImpl: (async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        bodies.push(body);
        return { ok: true, json: async () => ({ envelope: envelopeOf(body) }) };
      }) as unknown as typeof fetch,
    });

    service.handleNewCheckpoint(checkpoint(0));
    service.handleNewCheckpoint(checkpoint(100));
    await vi.waitFor(() => expect(payloads).toHaveLength(2));
    service.dispose();

    expect(bodies.map((body) => body.proofSpec)).toEqual(['typing-proof@2', 'typing-proof@2']);
    expect(bodies[1]!.previousSignedCheckpointHash).toBe(typingProofV2.computeCheckpointLinkHashV2(payloads[0]!));
  });
});
