/**
 * export 直後の自己検証 (#935 / 受け入れ条件 e)。
 *
 * typing-proof@1 の正直な proof は、legacy の検証器ではなく仕様別の入口 (`verifyProofBySpec`) で見る。
 * legacy の検証器に当てると版のゲートで落ちて「検証に失敗」と誤報するので、仕様で検証器を分ける。
 */

import { describe, expect, it } from 'vitest';
import { TypingProof } from '@typedcode/shared';
import type { FingerprintComponents } from '@typedcode/shared';
import { handleWorkerRequest } from '../../workers/poswWorker.js';
import { verifyExportedProof } from '../selfVerify.js';

const COMPONENTS = { userAgent: 'selfVerify-test', language: 'en' } as unknown as FingerprintComponents;
const NOW = '2026-12-01T00:00:00.000Z';

class InProcessPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  addEventListener(): void {}
  postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    void handleWorkerRequest(message).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}

async function honestV1Proof() {
  const typingProof = new TypingProof();
  await typingProof.initializeV1({
    mode: 'casual',
    fingerprintComponents: COMPONENTS,
    anchor: { type: 'none' },
    externalWorker: new InProcessPoswWorker() as unknown as Worker,
  });
  await typingProof.recordLanguageSet('c');
  await typingProof.waitForQueueDrain();
  return typingProof.exportProofV1('');
}

async function honestLegacyProof() {
  const typingProof = new TypingProof();
  await typingProof.initialize('f'.repeat(64), COMPONENTS, new InProcessPoswWorker() as unknown as Worker);
  await typingProof.waitForQueueDrain();
  return typingProof.exportProof('');
}

describe('verifyExportedProof (#935)', () => {
  it('reports no failure for an honest typing-proof@1 proof, through the spec-aware verifier', async () => {
    const result = await verifyExportedProof(await honestV1Proof(), NOW);

    expect(result.verifier).toBe('typing-proof@1');
    expect(result.valid).toBe(true);
  });

  it('reports a failure for a typing-proof@1 proof whose content was altered after export', async () => {
    const proof = { ...(await honestV1Proof()), content: 'tampered' };

    const result = await verifyExportedProof(proof, NOW);

    expect(result.verifier).toBe('typing-proof@1');
    expect(result.valid).toBe(false);
  });

  it('keeps routing a legacy proof to the legacy verifier', async () => {
    const result = await verifyExportedProof(await honestLegacyProof(), NOW);

    expect(result.verifier).toBe('legacy');
    expect(result.legacy).toBeDefined();
  });
});
