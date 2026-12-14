/**
 * export 直後の自己検証 (#935 / #1034)。
 *
 * どの proof も仕様別の入口 (`verifyProofBySpec`) で見る (仕様で検証器を分けない)。typing-proof@1 も
 * legacy 1.2.0 も、正直な proof は valid、export の後に content を書き換えた proof は invalid になる。
 */

import { describe, expect, it } from 'vitest';
import { TypingProof, computeHash } from '@typedcode/shared';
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
  // root はフィンガープリントの hash から作るので、components の hash を渡す (でないと root-mismatch になる)
  const fingerprintHash = await computeHash(JSON.stringify(COMPONENTS, null, 0));
  await typingProof.initialize(fingerprintHash, COMPONENTS, new InProcessPoswWorker() as unknown as Worker);
  await typingProof.waitForQueueDrain();
  // ProofExporter と同じく、legacy の proof には export 時の content と言語を載せる
  return { ...(await typingProof.exportProof('')), filename: 'main.c', content: '', language: 'c' };
}

describe('verifyExportedProof (#935)', () => {
  it('reports no failure for an honest typing-proof@1 proof, through the spec-aware verifier', async () => {
    const result = await verifyExportedProof(await honestV1Proof(), NOW);

    expect(result.spec.support.spec).toBe('typing-proof@1');
    expect(result.valid).toBe(true);
  });

  it('reports a failure for a typing-proof@1 proof whose content was altered after export', async () => {
    const proof = { ...(await honestV1Proof()), content: 'tampered' };

    const result = await verifyExportedProof(proof, NOW);

    expect(result.spec.support.spec).toBe('typing-proof@1');
    expect(result.valid).toBe(false);
  });

  it('reports no failure for an honest legacy 1.2.0 proof, through the same spec-aware verifier', async () => {
    const result = await verifyExportedProof(await honestLegacyProof(), NOW);

    expect(result.spec.support.spec).toBe('legacy-typing-proof@1.2.0');
    expect(result.valid).toBe(true);
  });

  it('reports a failure for a legacy 1.2.0 proof whose content was altered after export', async () => {
    const proof = { ...(await honestLegacyProof()), content: 'tampered' };

    const result = await verifyExportedProof(proof, NOW);

    expect(result.spec.support.spec).toBe('legacy-typing-proof@1.2.0');
    expect(result.valid).toBe(false);
  });
});
