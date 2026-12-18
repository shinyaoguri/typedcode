/**
 * C / C++ の実行系の Worker の代理 (#711)。
 *
 * Worker を偽物に差し替え、Worker が返すはずのメッセージをテストが手で送る。見るのは、停止が Worker を terminate して
 * run を aborted で確定すること、古い run・古い Worker のメッセージを捨てること、停止の後の run が新しい Worker で
 * 初期化し直してから走ること、走っていないときの停止が何もしないこと、初期化中の停止の後に初期化をやり直せること。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionCallbacks, InteractiveStdin } from '../../interfaces/ILanguageExecutor.js';
import { type ClangBundleStore, ClangWorkerExecutor, type ClangWorkerPort } from '../ClangWorkerExecutor.js';
import type { ClangWorkerEvent, ClangWorkerRequest } from '../clangWorkerProtocol.js';
import { KILLED_EXIT_CODE, PROGRAM_STOPPED_NOTICE } from '../clangWorkerProtocol.js';
import { ClangFetchError, ClangInitializationStoppedError, WasmerSdkCorruptedError } from '../errors.js';
import { C_EXECUTOR_CONFIG, getLazyCExecutor } from '../LazyClangExecutor.js';

class FakeWorker implements ClangWorkerPort {
  readonly posted: ClangWorkerRequest[] = [];
  terminated = false;
  private readonly listeners = new Map<string, ((event: Event) => void)[]>();

  postMessage(message: ClangWorkerRequest): void {
    this.posted.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  /** Worker からのメッセージを届ける */
  emit(data: ClangWorkerEvent): void {
    for (const listener of this.listeners.get('message') ?? []) listener({ data } as MessageEvent);
  }

  /** Worker の error イベント (スクリプトの読み込みの失敗など) */
  fail(message = ''): void {
    for (const listener of this.listeners.get('error') ?? []) listener({ message } as unknown as Event);
  }

  /** 送った run の番号 (最後の run) */
  lastRunId(): number {
    const run = this.posted.filter((m) => m.type === 'run').at(-1);
    if (run?.type !== 'run') throw new Error('no run was posted to this worker');
    return run.runId;
  }
}

const BUNDLE = new Uint8Array([1, 2, 3]);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function memoryStore(): ClangBundleStore {
  let bytes: Uint8Array | null = null;
  return {
    get: () => bytes,
    set: (value) => {
      bytes = value;
    },
  };
}

function setup() {
  const workers: FakeWorker[] = [];
  const store = memoryStore();
  const executor = new ClangWorkerExecutor(
    C_EXECUTOR_CONFIG,
    'c',
    () => {
      const worker = new FakeWorker();
      workers.push(worker);
      return worker;
    },
    store
  );
  return { executor, workers, store };
}

/** 初期化を終えた executor (1 本目の Worker が bundle を取得して返した) */
async function ready() {
  const ctx = setup();
  const init = ctx.executor.initialize();
  ctx.workers[0]!.emit({ type: 'init-done', clangBundle: BUNDLE });
  await init;
  return ctx;
}

function collect() {
  const out = { stdout: '', stderr: '', progress: [] as string[], stdin: null as InteractiveStdin | null, started: 0 };
  const callbacks: ExecutionCallbacks = {
    onStdout: (text) => {
      out.stdout += text;
    },
    onStderr: (text) => {
      out.stderr += text;
    },
    onProgress: (message) => out.progress.push(message),
    onStdinReady: (stdin) => {
      out.stdin = stdin;
    },
    onProgramStart: () => {
      out.started++;
    },
  };
  return { out, callbacks };
}

const success = (runId: number): ClangWorkerEvent => ({
  type: 'result',
  runId,
  result: { success: true, exitCode: 0, stdout: '', stderr: '' },
  runtimeCorrupted: false,
});

describe('ClangWorkerExecutor (#711)', () => {
  it('does not create the worker before the first initialize, and then initializes it for its language', async () => {
    const { executor, workers } = setup();
    expect(workers).toHaveLength(0);
    expect(executor.isInitialized).toBe(false);

    const progress: string[] = [];
    const init = executor.initialize((p) => progress.push(p.message));
    expect(workers).toHaveLength(1);
    expect(workers[0]!.posted).toEqual([{ type: 'init', language: 'c' }]);
    workers[0]!.emit({ type: 'init-progress', progress: { stage: 'compiler', message: 'Downloading C compiler...' } });
    workers[0]!.emit({ type: 'init-done', clangBundle: BUNDLE });
    await init;

    expect(progress).toEqual(['Downloading C compiler...']);
    expect(executor.isInitialized).toBe(true);
  });

  it('terminates the worker and settles the run as aborted when stopped during compilation', async () => {
    const { executor, workers } = await ready();
    const { out, callbacks } = collect();
    const running = executor.run('int main(void){ return 0; }', callbacks);
    await flush();
    workers[0]!.emit({ type: 'progress', runId: workers[0]!.lastRunId(), message: 'Compiling...' });

    executor.abort();

    expect(workers[0]!.terminated).toBe(true);
    await expect(running).resolves.toEqual({ success: false, exitCode: 1, stdout: '', stderr: '', outcome: 'aborted' });
    expect(out.stderr).toBe('');
  });

  it('settles a stopped running program as aborted with exit 137 and the stop notice', async () => {
    const { executor, workers } = await ready();
    const { out, callbacks } = collect();
    const running = executor.run('int main(void){ for(;;); }', callbacks);
    await flush();
    workers[0]!.emit({ type: 'program-start', runId: workers[0]!.lastRunId() });

    executor.abort();

    expect(workers[0]!.terminated).toBe(true);
    await expect(running).resolves.toMatchObject({ outcome: 'aborted', exitCode: KILLED_EXIT_CODE });
    expect(out.stderr).toBe(PROGRAM_STOPPED_NOTICE);
  });

  it('runs the next run on a new worker initialized with the clang bundle the first worker fetched', async () => {
    const { executor, workers, store } = await ready();
    const stopped = executor.run('int main(void){ for(;;); }', collect().callbacks);
    await flush();
    executor.abort();
    await stopped;
    expect(executor.isRuntimeCorrupted()).toBe(true);

    const { out, callbacks } = collect();
    const rerun = executor.run('int main(void){ return 0; }', callbacks, { stdin: 'in' });
    expect(workers).toHaveLength(2);
    expect(workers[1]!.posted).toEqual([{ type: 'init', language: 'c', clangBundle: store.get() }]);
    workers[1]!.emit({ type: 'init-done' });
    await flush();
    const runId = workers[1]!.lastRunId();
    expect(workers[1]!.posted.at(-1)).toEqual({
      type: 'run',
      runId,
      code: 'int main(void){ return 0; }',
      options: { stdin: 'in' },
    });
    workers[1]!.emit({ type: 'stdout', runId, text: 'after-stop\n' });
    workers[1]!.emit(success(runId));

    await expect(rerun).resolves.toMatchObject({ success: true, exitCode: 0 });
    expect(out.stdout).toBe('after-stop\n');
    expect(out.progress).toContain('Resetting runtime due to previous error...');
    expect(executor.isRuntimeCorrupted()).toBe(false);
  });

  it('drops the late messages of a stopped run and of the terminated worker, even when they carry the run id of the new run', async () => {
    const { executor, workers } = await ready();
    const first = collect();
    const stopped = executor.run('int main(void){ for(;;); }', first.callbacks);
    await flush();
    const stoppedRunId = workers[0]!.lastRunId();
    executor.abort();
    await stopped;

    const second = collect();
    const rerun = executor.run('int main(void){ return 0; }', second.callbacks);
    workers[1]!.emit({ type: 'init-done' });
    await flush();
    const runId = workers[1]!.lastRunId();
    // 捨てた Worker が遅れて出したもの (古い run の番号と、新しい run と同じ番号)
    workers[0]!.emit({ type: 'stdout', runId: stoppedRunId, text: 'EXECUTED\n' });
    workers[0]!.emit({ type: 'stdout', runId, text: 'EXECUTED\n' });
    workers[0]!.emit({ type: 'program-start', runId });
    workers[0]!.emit({
      type: 'result',
      runId,
      result: { success: false, exitCode: 9, stdout: '', stderr: '' },
      runtimeCorrupted: true,
    });
    // 今の Worker の、古い run の番号のもの
    workers[1]!.emit({ type: 'stdout', runId: stoppedRunId, text: 'EXECUTED\n' });
    workers[1]!.emit(success(runId));

    await expect(rerun).resolves.toMatchObject({ success: true, exitCode: 0 });
    expect(first.out.stdout).toBe('');
    expect(second.out.stdout).toBe('');
    expect(second.out.started).toBe(0);
  });

  it('does nothing when stopped with no run and no initialization in progress', async () => {
    const fresh = setup();
    fresh.executor.abort();
    expect(fresh.workers).toHaveLength(0);

    const { executor, workers } = await ready();
    const run = executor.run('int main(void){ return 0; }', collect().callbacks);
    await flush();
    workers[0]!.emit(success(workers[0]!.lastRunId()));
    await run;
    executor.abort();

    expect(workers[0]!.terminated).toBe(false);
    expect(executor.isRuntimeCorrupted()).toBe(false);
  });

  it('stops an initialization in progress and starts over on a new worker at the next initialize', async () => {
    const { executor, workers } = setup();
    const stopped = executor.initialize();
    executor.abort();

    expect(workers[0]!.terminated).toBe(true);
    await expect(stopped).rejects.toBeInstanceOf(ClangInitializationStoppedError);
    expect(executor.isInitialized).toBe(false);
    expect(executor.isInitializing).toBe(false);

    const retry = executor.initialize();
    expect(workers).toHaveLength(2);
    // 止めた Worker の遅れた完了は、次の初期化を終わらせない
    workers[0]!.emit({ type: 'init-done', clangBundle: BUNDLE });
    expect(executor.isInitialized).toBe(false);
    workers[1]!.emit({ type: 'init-done', clangBundle: BUNDLE });
    await retry;
    expect(executor.isInitialized).toBe(true);
  });

  it('stops a run whose new worker is still initializing without sending the run to any worker', async () => {
    const { executor, workers } = await ready();
    const stopped = executor.run('int main(void){ for(;;); }', collect().callbacks);
    await flush();
    executor.abort();
    await stopped;

    const restarting = executor.run('int main(void){ return 0; }', collect().callbacks);
    executor.abort();
    await expect(restarting).resolves.toMatchObject({ outcome: 'aborted' });
    expect(workers[1]!.terminated).toBe(true);
    workers[1]!.emit({ type: 'init-done' });
    await flush();
    expect(workers[1]!.posted.filter((m) => m.type === 'run')).toEqual([]);
  });

  it('sends the committed stdin lines and EOF of the current run to its worker, and no line after the EOF', async () => {
    const { executor, workers } = await ready();
    const { out, callbacks } = collect();
    const running = executor.run('int main(void){ return 0; }', callbacks);
    await flush();
    const runId = workers[0]!.lastRunId();
    workers[0]!.emit({ type: 'stdin-ready', runId });
    out.stdin!.writeLine('a\n');
    out.stdin!.close();
    out.stdin!.writeLine('b\n');
    out.stdin!.close();
    workers[0]!.emit(success(runId));
    await running;

    expect(workers[0]!.posted.slice(-2)).toEqual([
      { type: 'stdin-line', runId, line: 'a\n' },
      { type: 'stdin-close', runId },
    ]);
  });

  it('fails the initialization when the worker script fails to load, and retries on a new worker', async () => {
    const { executor, workers } = setup();
    const init = executor.initialize();
    workers[0]!.fail();

    await expect(init).rejects.toThrow('The C/C++ runtime worker failed');
    expect(workers[0]!.terminated).toBe(true);
    void executor.initialize();
    expect(workers).toHaveLength(2);
  });

  it('rejects with WasmerSdkCorruptedError when the worker reports an unrecoverable SDK', async () => {
    const { executor, workers } = setup();
    const init = executor.initialize();
    workers[0]!.emit({ type: 'init-error', message: 'reload the page', sdkCorrupted: true });

    await expect(init).rejects.toBeInstanceOf(WasmerSdkCorruptedError);
    expect(workers[0]!.terminated).toBe(true);
  });

  it('rejects with ClangFetchError of the same kind when the worker reports a failed download, and fetches again on a new worker (#1069)', async () => {
    const { executor, workers } = setup();
    const init = executor.initialize();
    workers[0]!.emit({
      type: 'init-error',
      message: 'HTTP 503',
      sdkCorrupted: false,
      fetchFailure: { kind: 'http', status: 503 },
    });

    const error = await init.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClangFetchError);
    expect((error as ClangFetchError).failure).toEqual({ kind: 'http', status: 503 });
    expect(workers[0]!.terminated).toBe(true);
    void executor.initialize();
    expect(workers).toHaveLength(2);
    expect(workers[1]!.posted).toEqual([{ type: 'init', language: 'c' }]);
  });

  it('passes the download progress of the initialization through unchanged (#1069)', async () => {
    const { executor, workers } = setup();
    const seen: unknown[] = [];
    const init = executor.initialize((p) => seen.push(p.download));
    workers[0]!.emit({
      type: 'init-progress',
      progress: {
        stage: 'compiler',
        message: 'Downloading C compiler...',
        download: { receivedBytes: 7, totalBytes: 10 },
      },
    });
    workers[0]!.emit({ type: 'init-done', clangBundle: BUNDLE });
    await init;

    expect(seen).toEqual([{ receivedBytes: 7, totalBytes: 10 }]);
  });

  it('passes each message of a run-time re-initialization to the run once, however often the download progresses (#1069)', async () => {
    const { executor, workers } = await ready();
    const first = executor.run('int main(){}', collect().callbacks);
    await flush();
    executor.abort();
    await first;

    const { out, callbacks } = collect();
    const run = executor.run('int main(){}', callbacks);
    for (const receivedBytes of [0, 1, 2, 3]) {
      workers[1]!.emit({
        type: 'init-progress',
        progress: {
          stage: 'compiler',
          message: 'Downloading C compiler...',
          download: { receivedBytes, totalBytes: 3 },
        },
      });
    }
    workers[1]!.emit({ type: 'init-progress', progress: { stage: 'runtime', message: 'Loading C compiler...' } });
    workers[1]!.emit({ type: 'init-done' });
    await flush();
    workers[1]!.emit(success(workers[1]!.lastRunId()));
    await run;

    expect(out.progress).toEqual([
      'Resetting runtime due to previous error...',
      'Downloading C compiler...',
      'Loading C compiler...',
    ]);
  });

  it('reads clang diagnostics on the main thread without asking the worker', () => {
    const { executor, workers } = setup();
    expect(executor.parseErrors("main.c:2:5: error: use of undeclared identifier 'x'")).toEqual([
      { line: 2, column: 5, severity: 'error', message: "use of undeclared identifier 'x'", file: 'main.c' },
    ]);
    expect(workers).toHaveLength(0);
  });
});

describe('the lazy C / C++ entry on the worker (#617 / #711)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('starts the dedicated module worker only on the first initialize', async () => {
    const created: { url: string; options: WorkerOptions | undefined }[] = [];
    vi.stubGlobal(
      'Worker',
      class extends FakeWorker {
        constructor(url: URL, options?: WorkerOptions) {
          super();
          created.push({ url: String(url), options });
        }
      }
    );
    const lazy = getLazyCExecutor();
    expect(lazy.isLoaded).toBe(false);

    void lazy.initialize();
    await vi.waitFor(() => expect(created).toHaveLength(1));
    expect(created[0]!.url).toMatch(/\/executors\/c\/clangWorker\.ts$/);
    expect(created[0]!.options).toMatchObject({ type: 'module' });
  });
});
