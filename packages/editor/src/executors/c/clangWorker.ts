/**
 * C / C++ の実行系の専用 Worker のエントリ (#711)。
 *
 * `ClangWorkerExecutor` (メイン側の代理) が最初の初期化で `new Worker(new URL('./clangWorker.ts', import.meta.url))`
 * で起こし、停止で `terminate()` する。Wasmer の SDK とその worker pool (SDK が中から起こす nested worker)・
 * clang の wasm は、すべてこの Worker の内側にあり、terminate で一緒に止まる (`Process.kill()` は走っている wasm を
 * 止めない。docs/pitfalls/code-execution.md)。
 *
 * `CExecutor` / `CppExecutor` (= `@wasmer/sdk`) を静的に import するのはこの Worker だけ (#617)
 */

import { CExecutor } from './CExecutor.js';
import { CppExecutor } from '../cpp/CppExecutor.js';
import { type ClangWorkerScope, startClangWorkerHost } from './clangWorkerHost.js';

startClangWorkerHost(self as unknown as ClangWorkerScope, (language) =>
  language === 'cpp' ? new CppExecutor() : new CExecutor()
);
