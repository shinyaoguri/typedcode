/**
 * プログラムの引数 (#712) と入力ファイル・生成物 (#992) が、メイン側の代理 (`ClangWorkerExecutor`) から Worker のプロトコルを通って、Worker の中の
 * host (`startClangWorkerHost`) が呼ぶ executor の `run` まで届くこと (生成物はその逆向き)。
 *
 * 代理と host を node の `MessageChannel` の両端でつなぐ (本物の Worker と同じく structured clone され、非同期に届く)。
 * executor だけを偽物にし、`run` が受け取った options を見る。代理が options を落とすと host は run の要求を
 * 形の検査で捨てる (run が呼ばれない) か、args の無い options を渡す。host が options を落としても args は届かない。
 */

import { MessageChannel } from 'node:worker_threads';
import { describe, expect, it, vi } from 'vitest';
import type { ExecutionCallbacks, ExecutionOptions, ExecutionResult } from '../../interfaces/ILanguageExecutor.js';
import { type ClangBundleStore, ClangWorkerExecutor, type ClangWorkerPort } from '../ClangWorkerExecutor.js';
import { type ClangWorkerScope, type HostedClangExecutor, startClangWorkerHost } from '../clangWorkerHost.js';
import type { ClangWorkerRequest } from '../clangWorkerProtocol.js';
import { C_EXECUTOR_CONFIG } from '../LazyClangExecutor.js';

const done: ExecutionResult = { success: true, exitCode: 0, stdout: '', stderr: '' };

/** Worker の中の executor の偽物。run が受け取った options を残し、決めた結果を返す */
function fakeHostedExecutor(result: ExecutionResult = done) {
  const received: (ExecutionOptions | undefined)[] = [];
  const executor: HostedClangExecutor = {
    config: C_EXECUTOR_CONFIG,
    isInitialized: true,
    isInitializing: false,
    initialize: async () => {},
    run: async (
      _code: string,
      _callbacks: ExecutionCallbacks,
      options?: ExecutionOptions
    ): Promise<ExecutionResult> => {
      received.push(options);
      return result;
    },
    abort: () => {},
    parseErrors: () => [],
    isRuntimeCorrupted: () => false,
    dispose: () => {},
    clangBundle: new Uint8Array([1]),
    useClangBundle: () => {},
    requireSelfCheck: () => {},
  };
  return { executor, received };
}

/** 同じプロセスの中の Worker: 片端を代理に、もう片端を本物の host に渡す */
function connectedWorker(executor: HostedClangExecutor): ClangWorkerPort {
  const { port1: main, port2: inner } = new MessageChannel();
  main.unref();
  inner.unref();
  const scope: ClangWorkerScope = {
    crossOriginIsolated: true,
    postMessage: (message) => inner.postMessage(message),
    addEventListener: (_type, listener) => {
      inner.on('message', (data: unknown) => listener({ data } as MessageEvent));
    },
  };
  startClangWorkerHost(scope, () => executor);
  return {
    postMessage: (message: ClangWorkerRequest) => main.postMessage(message),
    terminate: () => {
      main.close();
      inner.close();
    },
    addEventListener: (type: string, listener: (event: Event) => void) => {
      if (type === 'message') main.on('message', (data: unknown) => listener({ data } as MessageEvent));
    },
  };
}

const memoryStore = (): ClangBundleStore => {
  let bytes: Uint8Array | null = null;
  return {
    get: () => bytes,
    set: (value) => {
      bytes = value;
    },
  };
};

describe('program arguments through the C/C++ worker (#712)', () => {
  it('delivers the arguments given to the main-side executor verbatim to the run of the executor inside the worker', async () => {
    const { executor: hosted, received } = fakeHostedExecutor();
    const worker = connectedWorker(hosted);
    const executor = new ClangWorkerExecutor(C_EXECUTOR_CONFIG, 'c', () => worker, memoryStore());
    await executor.initialize();
    const args = ['hello world', '日本語', '', '"q"'];

    const result = executor.run('int main(){}', { onStdout: () => {}, onStderr: () => {} }, { args });
    // 代理が options を落とすと host は要求を捨てて run が呼ばれないので、待つのは呼ばれるまで
    await vi.waitFor(() => expect(received).toHaveLength(1));
    await result;

    expect(received[0]?.args).toEqual(['hello world', '日本語', '', '"q"']);
    worker.terminate();
  });
});

describe('input and output files through the C/C++ worker (#992)', () => {
  const ioCallbacks: ExecutionCallbacks = { onStdout: () => {}, onStderr: () => {} };

  it('delivers the input files byte for byte, leaving the arrays of the caller usable', async () => {
    const { executor: hosted, received } = fakeHostedExecutor();
    const worker = connectedWorker(hosted);
    const executor = new ClangWorkerExecutor(C_EXECUTOR_CONFIG, 'c', () => worker, memoryStore());
    await executor.initialize();
    const bytes = new Uint8Array([0, 255, 13, 10]);

    const result = executor.run('x', ioCallbacks, { inputFiles: [{ path: 'データ.bin', bytes }] });
    await vi.waitFor(() => expect(received).toHaveLength(1));
    await result;

    expect(received[0]?.inputFiles).toEqual([{ path: 'データ.bin', bytes: new Uint8Array([0, 255, 13, 10]) }]);
    expect(bytes).toEqual(new Uint8Array([0, 255, 13, 10]));
    worker.terminate();
  });

  it('returns the output files and the issues of the executor inside the worker to the caller', async () => {
    const reported: ExecutionResult = {
      ...done,
      outputFiles: [{ path: 'output/r.bin', bytes: new Uint8Array([0, 255]) }],
      outputIssues: [{ code: 'unreadable', path: 'output/link' }, { code: 'too-many-files' }],
    };
    const worker = connectedWorker(fakeHostedExecutor(reported).executor);
    const executor = new ClangWorkerExecutor(C_EXECUTOR_CONFIG, 'c', () => worker, memoryStore());
    await executor.initialize();

    await expect(executor.run('x', ioCallbacks, { inputFiles: [] })).resolves.toStrictEqual(reported);
    worker.terminate();
  });
});

describe('a C program of several sources through the C/C++ worker (#713)', () => {
  const ioCallbacks: ExecutionCallbacks = { onStdout: () => {}, onStderr: () => {} };

  it('delivers the entry name and the chosen files to the run of the executor inside the worker', async () => {
    const { executor: hosted, received } = fakeHostedExecutor();
    const worker = connectedWorker(hosted);
    const executor = new ClangWorkerExecutor(C_EXECUTOR_CONFIG, 'c', () => worker, memoryStore());
    await executor.initialize();
    const program = { entryPath: 'main.c', files: [{ path: '足し 算.h', code: 'int add(int, int);\n' }] };

    const result = executor.run('x', ioCallbacks, { program });
    await vi.waitFor(() => expect(received).toHaveLength(1));
    await result;

    expect(received[0]?.program).toEqual({
      entryPath: 'main.c',
      files: [{ path: '足し 算.h', code: 'int add(int, int);\n' }],
    });
    worker.terminate();
  });

  it('returns the reasons the executor inside the worker rejected the source names to the caller', async () => {
    const reported: ExecutionResult = {
      success: false,
      exitCode: 1,
      stdout: '',
      stderr: '',
      error: 'Program sources were rejected (bad-extension)',
      outcome: 'error',
      programIssues: [{ code: 'bad-extension', path: 'notes.txt' }],
    };
    const worker = connectedWorker(fakeHostedExecutor(reported).executor);
    const executor = new ClangWorkerExecutor(C_EXECUTOR_CONFIG, 'c', () => worker, memoryStore());
    await executor.initialize();

    await expect(
      executor.run('x', ioCallbacks, { program: { entryPath: 'main.c', files: [{ path: 'notes.txt', code: '' }] } })
    ).resolves.toStrictEqual(reported);
    worker.terminate();
  });
});
