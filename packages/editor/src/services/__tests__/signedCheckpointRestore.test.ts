/**
 * 復元の途中で届いた送り直しの依頼 (#1197)。
 *
 * `restore` は、最後の署名の連鎖 hash を計算し終えてから未署名の cp を待ち行列に入れる。復元したタブが一覧に入ると
 * `retryPendingSignatures` が呼ばれ、この計算より先に走ることがある。古い連鎖の状態のまま署名すると、サーバが持つ
 * 番号と食い違い、`previousSignedCheckpointHash` もつながらない。
 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createSignedCheckpointEnvelope,
  hashSignedCheckpointPayload,
  signCheckpointV1,
  signCheckpointV2,
  type SessionStartSigner,
} from '@typedcode/shared/checkpoint';
import { typingProofV1, typingProofV2 } from '@typedcode/shared';
import type { CheckpointData, SignedCheckpointInput } from '@typedcode/shared';
import { SignedCheckpointService, type AnySignedCheckpointEnvelope } from '../SignedCheckpointService.js';
import type { AnySessionToken } from '../sessionToken.js';

const SESSION = 'session-1197';
const TAB = 'tab-1197';
const AT = '2026-12-21T00:00:00.000Z';

let signer: SessionStartSigner;
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  signer = { keyId: 'restore-test-key', privateKey: pair.privateKey };
});

function checkpoint(eventIndex: number): CheckpointData {
  return { eventIndex, hash: 'b'.repeat(64), timestamp: eventIndex * 1000, contentHash: 'c'.repeat(64) };
}

const SPECS = [
  {
    spec: 'legacy',
    sign: createSignedCheckpointEnvelope,
    linkHashOf: ({ payload }: AnySignedCheckpointEnvelope) => hashSignedCheckpointPayload(payload as never),
  },
  {
    spec: 'typing-proof@1',
    sign: signCheckpointV1,
    linkHashOf: ({ payload }: AnySignedCheckpointEnvelope) =>
      typingProofV1.computeCheckpointLinkHashV1(payload as never),
  },
  {
    spec: 'typing-proof@2',
    sign: signCheckpointV2,
    linkHashOf: ({ payload }: AnySignedCheckpointEnvelope) =>
      typingProofV2.computeCheckpointLinkHashV2(payload as never),
  },
] as const;

describe('SignedCheckpointService while it restores the chain of a tab (#1197)', () => {
  it.each(SPECS)(
    'signs each unsigned $spec checkpoint once and after the last signature when a retry comes before the chain is read',
    async ({ spec, sign, linkHashOf }) => {
      const issue = (input: SignedCheckpointInput): Promise<AnySignedCheckpointEnvelope> =>
        sign(input, { serverTimestamp: AT, firstSeenAt: AT }, signer);
      const last = await issue({
        sessionId: SESSION,
        tabId: TAB,
        checkpointIndex: 4,
        eventIndex: 5,
        initialEventChainHash: 'a'.repeat(64),
        chainHash: 'b'.repeat(64),
        contentHash: 'c'.repeat(64),
        previousSignedCheckpointHash: 'd'.repeat(64),
        totalEventsSincePrevious: 2,
        clientTimestamp: AT,
      });
      const requests: SignedCheckpointInput[] = [];
      const signed = [last];
      const service = new SignedCheckpointService({
        apiUrl: 'http://localhost:9999',
        sessionId: SESSION,
        tabId: TAB,
        spec,
        getInitialEventChainHash: () => 'a'.repeat(64),
        getSessionStartToken: () =>
          ({ payload: { sessionId: SESSION }, signature: 'sig' }) as unknown as AnySessionToken,
        attachSignature: (_eventIndex, envelope) => signed.push(envelope) > 0,
        isOnline: () => true,
        fetchImpl: (async (_url: string, init: RequestInit) => {
          const input = JSON.parse(String(init.body)) as SignedCheckpointInput;
          requests.push(input);
          const envelope = await issue(input);
          return { ok: true, json: async () => ({ envelope }) };
        }) as unknown as typeof fetch,
      });

      const restoring = service.restore([
        { ...checkpoint(5), signature: last as CheckpointData['signature'] },
        checkpoint(9),
        checkpoint(12),
      ]);
      service.retryPendingSignatures();
      await restoring;
      service.retryPendingSignatures();
      await vi.waitFor(() => expect(service.pendingCount()).toBe(0));
      service.dispose();

      expect(
        requests.map((input) => [input.eventIndex, input.checkpointIndex, input.previousSignedCheckpointHash])
      ).toEqual([
        [9, 5, await linkHashOf(last)],
        [12, 6, await linkHashOf(signed[1]!)],
      ]);
    }
  );
});
