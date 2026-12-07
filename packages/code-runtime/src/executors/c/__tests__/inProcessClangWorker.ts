/**
 * テスト用: C / C++ の実行系の Worker (#711) を同じプロセスの中で動かす `Worker` の代わり。
 *
 * `ClangWorkerExecutor` (メイン側の代理) が `new Worker(...)` で起こす Worker を、node の `MessageChannel` の両端で
 * つないだ本物の host (`startClangWorkerHost`) と executor (`CExecutor` / `CppExecutor`) に差し替える。メッセージは
 * 本物の Worker と同じく structured clone され、非同期に届く。`@wasmer/sdk` を偽物にしたテストで、controller から
 * Worker の中の executor までの経路を通すのに使う。`vi.stubGlobal('Worker', InProcessClangWorker)` で入れる
 */

import { MessageChannel, type MessagePort } from 'node:worker_threads';
import type { ClangWorkerRequest } from '../clangWorkerProtocol.js';
import type { ClangWorkerPort } from '../ClangWorkerExecutor.js';
import { type ClangWorkerScope, startClangWorkerHost } from '../clangWorkerHost.js';

export class InProcessClangWorker implements ClangWorkerPort {
  /** 起こした Worker (テストが数と terminate を見る) */
  static readonly created: InProcessClangWorker[] = [];

  terminated = false;
  private readonly main: MessagePort;
  private readonly inner: MessagePort;

  constructor() {
    const { port1, port2 } = new MessageChannel();
    this.main = port1;
    this.inner = port2;
    // 開いたままの port でテストのプロセスを止めない
    port1.unref();
    port2.unref();
    const inner = port2;
    const scope: ClangWorkerScope = {
      crossOriginIsolated: true,
      postMessage: (message) => inner.postMessage(message),
      addEventListener: (_type, listener) => {
        inner.on('message', (data: unknown) => listener({ data } as MessageEvent));
      },
    };
    void (async () => {
      const [{ CExecutor }, { CppExecutor }] = await Promise.all([
        import('../CExecutor.js'),
        import('../../cpp/CppExecutor.js'),
      ]);
      startClangWorkerHost(scope, (language) => (language === 'cpp' ? new CppExecutor() : new CExecutor()));
    })();
    InProcessClangWorker.created.push(this);
  }

  postMessage(message: ClangWorkerRequest): void {
    if (!this.terminated) this.main.postMessage(message);
  }

  terminate(): void {
    this.terminated = true;
    this.main.close();
    this.inner.close();
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    if (type !== 'message') return;
    this.main.on('message', (data: unknown) => listener({ data } as MessageEvent));
  }
}
