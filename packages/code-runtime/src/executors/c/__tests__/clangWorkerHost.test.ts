/**
 * C / C++ の実行系の専用 Worker の中身 (#711)。Worker の global と executor を偽物にし、メインから送るメッセージを
 * テストが手で届ける。見るのは、executor の呼び出しと callbacks が run の番号付きのメッセージに写ること、
 * clang の bundle の持ち越し、cross-origin isolation が無いときに初期化しないこと。
 */

import { describe, expect, it, vi } from 'vitest';
import type {
  ExecutionCallbacks,
  ExecutionResult,
  InitializationProgress,
} from '../../interfaces/ILanguageExecutor.js';
import { type ClangWorkerScope, type HostedClangExecutor, startClangWorkerHost } from '../clangWorkerHost.js';
import type { ClangWorkerEvent, ClangWorkerRequest } from '../clangWorkerProtocol.js';
import { ClangFetchError, WasmerSdkCorruptedError } from '../errors.js';
import { C_EXECUTOR_CONFIG } from '../LazyClangExecutor.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function fakeExecutor() {
  let bundle: Uint8Array | null = null;
  const stdin = { writeLine: vi.fn(), close: vi.fn() };
  const executor = {
    config: C_EXECUTOR_CONFIG,
    isInitialized: false,
    isInitializing: false,
    initialize: vi.fn(async (onProgress?: (progress: InitializationProgress) => void) => {
      onProgress?.({ stage: 'compiler', message: 'Downloading C compiler...' });
      bundle ??= new Uint8Array([7]);
    }),
    run: vi.fn(async (_code: string, callbacks: ExecutionCallbacks): Promise<ExecutionResult> => {
      callbacks.onProgress?.('Compiling...');
      callbacks.onStdinReady?.(stdin);
      callbacks.onProgramStart?.();
      callbacks.onStdout('out');
      callbacks.onStderr('err');
      return { success: true, exitCode: 0, stdout: '', stderr: '' };
    }),
    abort: vi.fn(),
    parseErrors: vi.fn(() => []),
    isRuntimeCorrupted: vi.fn(() => false),
    dispose: vi.fn(),
    get clangBundle() {
      return bundle;
    },
    requireSelfCheck: vi.fn(),
    useClangBundle: vi.fn((bytes: Uint8Array) => {
      bundle = bytes;
    }),
  } satisfies HostedClangExecutor;
  return { executor, stdin };
}

function setup(crossOriginIsolated = true) {
  const posted: ClangWorkerEvent[] = [];
  let listener: ((event: MessageEvent) => void) | null = null;
  const scope: ClangWorkerScope = {
    crossOriginIsolated,
    postMessage: (message) => posted.push(message),
    addEventListener: (_type, l) => {
      listener = l;
    },
  };
  const { executor, stdin } = fakeExecutor();
  const create = vi.fn(() => executor);
  startClangWorkerHost(scope, create);
  const send = (data: ClangWorkerRequest) => listener?.({ data } as MessageEvent);
  return { posted, send, executor, stdin, create };
}

describe('clangWorkerHost (#711)', () => {
  it('initializes the executor of the requested language and sends the downloaded clang bundle back once', async () => {
    const { posted, send, create } = setup();
    send({ type: 'init', language: 'cpp' });
    await flush();

    expect(create).toHaveBeenCalledWith('cpp');
    expect(posted).toEqual([
      { type: 'init-progress', progress: { stage: 'compiler', message: 'Downloading C compiler...' } },
      { type: 'init-done', clangBundle: new Uint8Array([7]) },
    ]);
  });

  it('asks for a check of the compiler it downloads, but not of a handed-over one (#1531)', async () => {
    const first = setup();
    first.executor.initialize.mockImplementationOnce(async () => {
      // 初期化より前に求めておく
      expect(first.executor.requireSelfCheck).toHaveBeenCalledTimes(1);
    });
    first.send({ type: 'init', language: 'c' });
    await flush();
    expect(first.posted.at(-1)?.type).toBe('init-done');

    const next = setup();
    next.send({ type: 'init', language: 'c', clangBundle: new Uint8Array([9]) });
    await flush();
    expect(next.posted.at(-1)?.type).toBe('init-done');
    expect(next.executor.requireSelfCheck).not.toHaveBeenCalled();
  });

  it('initializes from a handed-over clang bundle and does not send it back', async () => {
    const { posted, send, executor } = setup();
    send({ type: 'init', language: 'c', clangBundle: new Uint8Array([9]) });
    await flush();

    expect(executor.useClangBundle).toHaveBeenCalledWith(new Uint8Array([9]));
    expect(posted.at(-1)).toEqual({ type: 'init-done' });
  });

  it('refuses to initialize without cross-origin isolation, where Wasmer cannot share memory with its workers', async () => {
    const { posted, send, create } = setup(false);
    send({ type: 'init', language: 'c' });
    await flush();

    expect(create).not.toHaveBeenCalled();
    expect(posted).toEqual([expect.objectContaining({ type: 'init-error', sdkCorrupted: false })]);
  });

  it('reports an unrecoverable SDK as sdkCorrupted so that the main side rethrows the same error type', async () => {
    const { posted, send, executor } = setup();
    executor.initialize.mockRejectedValueOnce(new WasmerSdkCorruptedError('reload'));
    send({ type: 'init', language: 'c' });
    await flush();

    expect(posted.at(-1)).toEqual({ type: 'init-error', message: 'reload', sdkCorrupted: true });
  });

  it('reports a failed download with its kind and status so that the main side can offer a retry (#1069)', async () => {
    const { posted, send, executor } = setup();
    executor.initialize.mockRejectedValueOnce(new ClangFetchError({ kind: 'http', status: 503 }, 'HTTP 503'));
    send({ type: 'init', language: 'c' });
    await flush();

    expect(posted.at(-1)).toEqual({
      type: 'init-error',
      message: 'HTTP 503',
      sdkCorrupted: false,
      fetchFailure: { kind: 'http', status: 503 },
    });
  });

  it('reports other initialization failures without a fetch failure (#1069)', async () => {
    const { posted, send, executor } = setup();
    executor.initialize.mockRejectedValueOnce(new Error('Failed to initialize C compiler: invalid bundle'));
    send({ type: 'init', language: 'c' });
    await flush();

    expect(posted.at(-1)).toEqual({
      type: 'init-error',
      message: 'Failed to initialize C compiler: invalid bundle',
      sdkCorrupted: false,
    });
  });

  it('forwards the callbacks and the result of a run tagged with its run id, with the corruption flag of the executor', async () => {
    const { posted, send, executor } = setup();
    send({ type: 'init', language: 'c' });
    await flush();
    posted.length = 0;
    executor.isRuntimeCorrupted.mockReturnValue(true);
    send({ type: 'run', runId: 4, code: 'int main(){}', options: { stdin: 'x' } });
    await flush();

    expect(executor.run).toHaveBeenCalledWith('int main(){}', expect.anything(), { stdin: 'x' });
    expect(posted).toEqual([
      { type: 'progress', runId: 4, message: 'Compiling...' },
      { type: 'stdin-ready', runId: 4 },
      { type: 'program-start', runId: 4 },
      { type: 'stdout', runId: 4, text: 'out' },
      { type: 'stderr', runId: 4, text: 'err' },
      {
        type: 'result',
        runId: 4,
        result: { success: true, exitCode: 0, stdout: '', stderr: '' },
        runtimeCorrupted: true,
      },
    ]);
  });

  it('delivers stdin lines and EOF only to the stdin of the run they belong to', async () => {
    const { send, executor, stdin } = setup();
    send({ type: 'init', language: 'c' });
    await flush();
    let finish!: () => void;
    executor.run.mockImplementationOnce(async (_code, callbacks) => {
      callbacks.onStdinReady?.(stdin);
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return { success: true, exitCode: 0, stdout: '', stderr: '' };
    });
    send({ type: 'run', runId: 1, code: '', options: {} });
    await flush();

    send({ type: 'stdin-line', runId: 2, line: 'other\n' });
    send({ type: 'stdin-line', runId: 1, line: 'a\n' });
    send({ type: 'stdin-close', runId: 1 });
    expect(stdin.writeLine.mock.calls).toEqual([['a\n']]);
    expect(stdin.close).toHaveBeenCalledTimes(1);

    finish();
    await flush();
    send({ type: 'stdin-line', runId: 1, line: 'late\n' });
    expect(stdin.writeLine).toHaveBeenCalledTimes(1);
  });

  it('reports a run that throws as run-error, and a run before initialization the same way', async () => {
    const { posted, send, executor } = setup();
    send({ type: 'run', runId: 1, code: '', options: {} });
    await flush();
    expect(posted.at(-1)).toMatchObject({ type: 'run-error', runId: 1 });

    send({ type: 'init', language: 'c' });
    await flush();
    executor.run.mockRejectedValueOnce(new Error('boom'));
    send({ type: 'run', runId: 2, code: '', options: {} });
    await flush();
    expect(posted.at(-1)).toEqual({ type: 'run-error', runId: 2, message: 'boom' });
  });
});
