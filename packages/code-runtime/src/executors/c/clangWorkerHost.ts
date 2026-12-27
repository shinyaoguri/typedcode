/**
 * C / C++ の実行系の専用 Worker (#711) の中身。Worker のエントリ (`clangWorker.ts`) が executor の作り方を渡して起こす。
 *
 * メイン側の代理 (`ClangWorkerExecutor`) からのメッセージを executor (`CExecutor` / `CppExecutor`) の呼び出しに写し、
 * executor の callbacks と結果を run の番号付きのメッセージで返す。executor の中身 (run ごとの所有・段階の境目の停止・
 * stdin の pipe・runtime の作り直し) はそのまま使う。停止はメイン側がこの Worker を `terminate()` するので、
 * ここに停止のメッセージは無い。
 *
 * 1 本の Worker は 1 回だけ初期化する (初期化に失敗した Worker は代理が捨てて作り直す)
 */

import { ClangFetchError, WasmerSdkCorruptedError } from './errors.js';
import type { ExecutionCallbacks, ILanguageExecutor, InteractiveStdin } from '../interfaces/ILanguageExecutor.js';
import {
  type ClangLanguage,
  type ClangWorkerEvent,
  type ClangWorkerRequest,
  parseClangWorkerRequest,
} from './clangWorkerProtocol.js';

/** Worker の中で動かす executor (CExecutor / CppExecutor) のうち、host が使う面 */
export interface HostedClangExecutor extends ILanguageExecutor {
  isRuntimeCorrupted(): boolean;
  readonly clangBundle: Uint8Array | null;
  useClangBundle(bytes: Uint8Array): void;
  requireSelfCheck(): void;
}

/** Worker の global (`self`) のうち、host が使う面 */
export interface ClangWorkerScope {
  postMessage(message: ClangWorkerEvent): void;
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void;
  /** SharedArrayBuffer が使えるか。Wasmer の worker pool はこれが要る */
  readonly crossOriginIsolated: boolean;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function startClangWorkerHost(
  scope: ClangWorkerScope,
  createExecutor: (language: ClangLanguage) => HostedClangExecutor
): void {
  let executor: HostedClangExecutor | null = null;
  /** run ごとの対話の stdin (`stdin-ready` を返した run だけ) */
  const stdins = new Map<number, InteractiveStdin>();
  const post = (message: ClangWorkerEvent): void => scope.postMessage(message);

  const initialize = async (request: Extract<ClangWorkerRequest, { type: 'init' }>): Promise<void> => {
    if (executor) return;
    if (!scope.crossOriginIsolated) {
      // Wasmer の worker pool は SharedArrayBuffer を使う。配信ヘッダ (COOP / COEP) が欠けたら、ここで分かる形で止める
      post({
        type: 'init-error',
        message: 'The C/C++ runtime needs cross-origin isolation (SharedArrayBuffer), which this page does not have.',
        sdkCorrupted: false,
      });
      return;
    }
    executor = createExecutor(request.language);
    // 動作確認 (#1531) は、このページで初めて取得したコンパイラにだけする (停止の後の作り直しの待ちを増やさない)
    if (request.clangBundle) executor.useClangBundle(request.clangBundle);
    else executor.requireSelfCheck();
    try {
      await executor.initialize((progress) => post({ type: 'init-progress', progress }));
    } catch (error) {
      post({
        type: 'init-error',
        message: messageOf(error),
        sdkCorrupted: error instanceof WasmerSdkCorruptedError,
        // 取得の失敗は種類を写す (#1069。メイン側が同じ型で投げ直し、画面が再試行を選ばせる)
        ...(error instanceof ClangFetchError ? { fetchFailure: { ...error.failure } } : {}),
      });
      return;
    }
    // 取得した bundle をメイン側へ写す (次の Worker が取り直さないため)。受け取った bundle は返さない
    const fetched = request.clangBundle ? null : executor.clangBundle;
    post(fetched ? { type: 'init-done', clangBundle: fetched } : { type: 'init-done' });
  };

  const run = async (request: Extract<ClangWorkerRequest, { type: 'run' }>): Promise<void> => {
    const { runId } = request;
    if (!executor) {
      post({ type: 'run-error', runId, message: 'Executor not initialized. Call initialize() first.' });
      return;
    }
    const callbacks: ExecutionCallbacks = {
      onStdout: (text) => post({ type: 'stdout', runId, text }),
      onStderr: (text) => post({ type: 'stderr', runId, text }),
      onProgress: (message) => post({ type: 'progress', runId, message }),
      onStdinReady: (stdin) => {
        stdins.set(runId, stdin);
        post({ type: 'stdin-ready', runId });
      },
      onProgramStart: () => post({ type: 'program-start', runId }),
    };
    try {
      const result = await executor.run(request.code, callbacks, request.options);
      post({ type: 'result', runId, result, runtimeCorrupted: executor.isRuntimeCorrupted() });
    } catch (error) {
      post({ type: 'run-error', runId, message: messageOf(error) });
    } finally {
      stdins.delete(runId);
    }
  };

  scope.addEventListener('message', (event) => {
    const request = parseClangWorkerRequest(event.data);
    if (!request) return;
    switch (request.type) {
      case 'init':
        void initialize(request);
        return;
      case 'run':
        void run(request);
        return;
      case 'stdin-line':
        stdins.get(request.runId)?.writeLine(request.line);
        return;
      case 'stdin-close':
        stdins.get(request.runId)?.close();
        return;
    }
  });
}
