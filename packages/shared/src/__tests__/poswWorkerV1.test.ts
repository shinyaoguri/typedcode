/**
 * typing-proof@1 の PoSW の記録側 (#914、system-spec §4.11)。
 *
 * 記録側は種の正準文字列と nonce を主スレッドで作り、Worker (`handleComputePoSWV1`) か
 * メインスレッドのフォールバック (`PoswManager.computePoSWV1`) が `SHA-256` の反復だけをする。
 * どちらの経路も段階 A の `computePoswIntermediateHashV1` (検証側の式) と同じ値を出すことを縛る。
 */

import { describe, expect, it } from 'vitest';
import { type ComputePoSWV1Request, handleWorkerRequest } from '../poswWorker.js';
import { computePoswIntermediateHashV1, computePoswSeedInputV1 } from '../specs/typingProofV1/index.js';
import { HashChainManager } from '../typingProof/HashChainManager.js';
import { PoswManager } from '../typingProof/PoswManager.js';

const EVENT = {
  sequence: 3,
  timestamp: 1234.5,
  type: 'contentChange',
  inputType: 'insertText',
  data: 'a',
  rangeOffset: 0,
  rangeLength: 0,
  range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 },
  previousHash: 'e'.repeat(64),
};
const NONCE = '0123456789abcdef0123456789abcdef';
const SEED_INPUT = computePoswSeedInputV1(EVENT, NONCE);
const EXPECTED = computePoswIntermediateHashV1(EVENT, NONCE);

/** `handleWorkerRequest` をそのまま呼ぶ Worker (本物の Worker と同じ手順を同じプロセスで動かす) */
class InProcessPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    void handleWorkerRequest(message).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}

/**
 * 種別を解さない古い Worker の応答を真似る: nonce は返すが `seed` を返さず、別の (legacy の) 計算をした
 * 形の整った hash を返す。
 */
class SeedUnawarePoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(message: Record<string, unknown>): void {
    queueMicrotask(() =>
      this.onmessage?.({
        data: {
          type: 'posw-result',
          requestId: message.requestId,
          iterations: message.iterations,
          nonce: message.nonce,
          intermediateHash: 'a'.repeat(64),
          computeTimeMs: 1,
        },
      } as MessageEvent)
    );
  }
  terminate(): void {}
}

function v1Request(): ComputePoSWV1Request {
  return {
    type: 'compute-posw',
    requestId: 1,
    seed: 'typing-proof@1',
    seedInput: SEED_INPUT,
    nonce: NONCE,
    iterations: 1000,
  };
}

describe('poswWorker: typing-proof@1 requests', () => {
  it('computes the same intermediateHash as computePoswIntermediateHashV1', async () => {
    const response = await handleWorkerRequest(v1Request());
    expect(response.intermediateHash).toBe(EXPECTED);
  });

  it('echoes the seed kind and the nonce chosen by the main thread', async () => {
    const response = await handleWorkerRequest(v1Request());
    expect(response).toMatchObject({ type: 'posw-result', requestId: 1, seed: 'typing-proof@1', nonce: NONCE });
  });

  it('refuses an unknown seed kind instead of computing the legacy PoSW', async () => {
    const request = { ...v1Request(), seed: 'typing-proof@2' } as unknown as ComputePoSWV1Request;
    await expect(handleWorkerRequest(request)).rejects.toThrow(/Unsupported PoSW seed/);
  });
});

describe('PoswManager.computePoSWV1', () => {
  it('main-thread fallback matches computePoswIntermediateHashV1', async () => {
    const manager = new PoswManager(new HashChainManager());
    const posw = await manager.computePoSWV1(SEED_INPUT, NONCE);
    expect(posw).toMatchObject({ iterations: 1000, nonce: NONCE, intermediateHash: EXPECTED });
  });

  it('worker path matches the main-thread fallback', async () => {
    const manager = new PoswManager(new HashChainManager());
    manager.initWorker(new InProcessPoswWorker() as unknown as Worker);
    const viaWorker = await manager.computePoSWV1(SEED_INPUT, NONCE);
    expect(viaWorker.intermediateHash).toBe(EXPECTED);
  });

  it('falls back to the main thread when the worker does not understand the seed kind', async () => {
    // setup.ts の MockWorker は種別を返さず偽の hash を返す (= 種別を解さない古い Worker)
    const manager = new PoswManager(new HashChainManager());
    manager.initWorker();
    const posw = await manager.computePoSWV1(SEED_INPUT, NONCE);
    expect(posw.intermediateHash).toBe(EXPECTED);
  });

  it('ignores a well-formed worker result that does not echo the typing-proof@1 seed kind', async () => {
    const manager = new PoswManager(new HashChainManager());
    manager.initWorker(new SeedUnawarePoswWorker() as unknown as Worker);
    const posw = await manager.computePoSWV1(SEED_INPUT, NONCE);
    expect(posw.intermediateHash).toBe(EXPECTED);
  });

  it('rejects a nonce that is not 16 bytes of lowercase hex', async () => {
    const manager = new PoswManager(new HashChainManager());
    await expect(manager.computePoSWV1(SEED_INPUT, 'ABC')).rejects.toThrow(/nonce/);
  });
});
