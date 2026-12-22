/**
 * 検証 Worker の中身を同じスレッドで動かす偽の Worker (UI テスト用)。
 *
 * `vi.stubGlobal('Worker', inProcessWorkerClass(defaults))` で差し込むと、VerificationQueue は本番と同じ組み立てのまま動く。
 * メッセージは本物と同じく構造化複製 (移すバッファは移す) で渡す。
 */

import {
  createVerificationWorkerCore,
  type WorkerDefaults,
  type WorkerRequest,
  type WorkerResponse,
} from '../../workers/verificationWorkerCore.js';

export function inProcessWorkerClass(defaults: WorkerDefaults) {
  return class InProcessWorker {
    onmessage: ((event: { data: WorkerResponse }) => void) | null = null;
    onerror: ((error: { message: string }) => void) | null = null;
    terminated = false;
    readonly handle = createVerificationWorkerCore((message, transfer) => {
      const data = structuredClone(message, { transfer: (transfer ?? []) as Transferable[] });
      setTimeout(() => {
        if (!this.terminated) this.onmessage?.({ data });
      });
    }, defaults);

    postMessage(request: WorkerRequest): void {
      const data = structuredClone(request);
      setTimeout(() => {
        if (!this.terminated) void this.handle(data);
      });
    }

    terminate(): void {
      this.terminated = true;
    }
  };
}
