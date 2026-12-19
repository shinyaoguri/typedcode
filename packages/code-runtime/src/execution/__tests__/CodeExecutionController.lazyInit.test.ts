/**
 * C / C++ の実行系の初期化を最初の実行まで遅らせたときの、CodeExecutionController の run の扱い (#617)。
 *
 * 実物の `LazyClangExecutor` に偽の「本物の executor」を読み込ませる (Wasmer は読まない)。本物の初期化は
 * テストが手で解決する Promise で止め、「初期化を待っている間」を作る。見るのは:
 * - 初期化の失敗で、ランタイムの表示が not-ready に戻り、読み込みの表示が外れ、次の実行が初期化をやり直す
 * - 初期化を待つ間に止めた run は、初期化が終わっても実行しない。続く run は同じ初期化を待ち、初期化は 1 回
 * - 初期化が済んだ後の実行は初期化を繰り返さない
 * - コンパイラの取得の失敗 (#1069) は、受け手がいれば読み込みの表示を残してそれに渡し、ほかの失敗・停止と区別する。
 *   進み具合は届くたびに渡し、ターミナルへは文言が変わったときだけ書く
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeExecutionEventData } from '@typedcode/shared';
import type { ExecutionResult, InitializationProgress } from '../../executors/interfaces/ILanguageExecutor.js';
import { ClangFetchError, WasmerSdkCorruptedError } from '../../executors/c/errors.js';
import type { CodeExecutionCallbacks } from '../CodeExecutionController.js';
import type { ClangExecutor } from '../../executors/c/LazyClangExecutor.js';
import type { CTerminal } from '../../terminal/CTerminal.js';

vi.mock('../../executors/javascript/JavaScriptExecutor.js', () => ({ getJavaScriptExecutor: () => null }));
vi.mock('../../executors/typescript/TypeScriptExecutor.js', () => ({ getTypeScriptExecutor: () => null }));
vi.mock('../../executors/python/PythonExecutor.js', () => ({ getPythonExecutor: () => null }));

/** 本物の C executor の偽物。initialize はテストが pendingInits の resolve / reject を呼ぶまで終わらない */
const real = vi.hoisted(() => {
  const state = {
    initialized: false,
    pendingInits: [] as Array<{
      resolve: () => void;
      reject: (e: Error) => void;
      onProgress?: (progress: InitializationProgress) => void;
    }>,
    initializeCalls: 0,
    runCalls: 0,
    loads: 0,
    reset() {
      state.initialized = false;
      state.pendingInits = [];
      state.initializeCalls = 0;
      state.runCalls = 0;
      state.loads = 0;
    },
  };
  return state;
});

vi.mock('../../executors/c/LazyClangExecutor.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../executors/c/LazyClangExecutor.js')>();
  const fakeReal: ClangExecutor = {
    config: actual.C_EXECUTOR_CONFIG,
    get isInitialized() {
      return real.initialized;
    },
    isInitializing: false,
    initialize: (onProgress) => {
      real.initializeCalls++;
      return new Promise<void>((resolve, reject) => {
        real.pendingInits.push({
          resolve: () => {
            real.initialized = true;
            resolve();
          },
          reject,
          onProgress,
        });
      });
    },
    run: async (): Promise<ExecutionResult> => {
      real.runCalls++;
      return { success: true, exitCode: 0, stdout: '', stderr: '' };
    },
    abort: () => {},
    parseErrors: () => [],
    resetRuntime: async () => {},
    dispose: () => {},
  };
  let lazy: InstanceType<typeof actual.LazyClangExecutor> | null = null;
  return {
    ...actual,
    getLazyCExecutor: () => {
      lazy ??= new actual.LazyClangExecutor(actual.C_EXECUTOR_CONFIG, async () => {
        real.loads++;
        return fakeReal;
      });
      return lazy;
    },
    /** テストごとに入口を作り直す */
    resetLazyForTest: () => {
      lazy = null;
    },
  };
});

const { CodeExecutionController } = await import('../CodeExecutionController.js');
const lazyModule = (await import('../../executors/c/LazyClangExecutor.js')) as unknown as {
  resetLazyForTest: () => void;
};

function fakeTerminal() {
  const state: Record<string, string | undefined> = {};
  const info: string[] = [];
  const terminal = {
    clear: () => {},
    write: () => {},
    writeError: () => {},
    writeInfo: (text: string) => info.push(text),
    writeSuccess: () => {},
    disconnectStdin: () => {},
    connectStdin: () => {},
    markRunStarted: (id: number) => {
      state.execState = 'running';
      state.execRun = String(id);
    },
    markRunFinished: (outcome: string) => {
      state.execState = 'idle';
      state.execOutcome = outcome;
    },
  };
  return { terminal: terminal as unknown as CTerminal, state, info };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const target = { language: 'c', filename: 'main.c', code: 'int main(void){return 0;}' };

function setup(extra: CodeExecutionCallbacks = {}) {
  const controller = new CodeExecutionController({ translate: (key) => `notifications.${key}` });
  const { terminal, state, info } = fakeTerminal();
  const results: CodeExecutionEventData[] = [];
  /** 記録した codeExecution の [phase, 所有タブ] */
  const records: Array<[string | undefined, string | undefined]> = [];
  const statuses: string[] = [];
  const notifications: string[] = [];
  const overlay = { shown: 0, hidden: 0 };
  controller.setTerminal(terminal);
  controller.setCallbacks({
    onRecordEvent: (e, ownerTabId) => {
      records.push([e.data?.phase, ownerTabId]);
      if (e.data?.phase === 'result') results.push(e.data);
    },
    onRuntimeStatusChange: (_language, status) => statuses.push(status),
    onShowClangLoading: () => overlay.shown++,
    onHideClangLoading: () => overlay.hidden++,
    onNotification: (message) => notifications.push(message),
    ...extra,
  });
  /** 読み込みの表示が今出ているか (表示と非表示の回数の差) */
  const overlayVisible = () => overlay.shown > overlay.hidden;
  return { controller, state, results, records, statuses, notifications, info, overlayVisible };
}

beforeEach(() => {
  real.reset();
  lazyModule.resetLazyForTest();
});

describe('CodeExecutionController with a lazily initialized C runtime (#617)', () => {
  it('returns the runtime status to not-ready, hides the loading overlay and records an error when initialization fails', async () => {
    const { controller, state, results, statuses, overlayVisible } = setup();

    const run = controller.run(target);
    await flush();
    expect(overlayVisible()).toBe(true);
    expect(statuses).toEqual(['loading']);
    real.pendingInits[0]!.reject(new Error('Failed to fetch clang bundle: 503 Service Unavailable'));
    await run;

    expect(statuses).toEqual(['loading', 'not-ready']);
    expect(overlayVisible()).toBe(false);
    expect(results.map((r) => r.outcome)).toEqual(['error']);
    expect(state.execState).toBe('idle');
    expect(controller.running).toBe(false);
    expect(real.runCalls).toBe(0);
  });

  it('initializes again on the next run after a failed initialization and then runs the program', async () => {
    const { controller, results, statuses, overlayVisible } = setup();

    const failed = controller.run(target);
    await flush();
    real.pendingInits[0]!.reject(new Error('Failed to fetch'));
    await failed;

    const retried = controller.run(target);
    await flush();
    expect(real.initializeCalls).toBe(2);
    real.pendingInits[1]!.resolve();
    await retried;

    expect(results.map((r) => r.outcome)).toEqual(['error', 'success']);
    expect(statuses).toEqual(['loading', 'not-ready', 'loading', 'ready']);
    expect(overlayVisible()).toBe(false);
    expect(real.runCalls).toBe(1);
  });

  it('does not run a run stopped while waiting for initialization, and lets the next run wait for the same initialization', async () => {
    const { controller, results, overlayVisible } = setup();

    const stopped = controller.run(target);
    await flush();
    controller.abort();
    expect(controller.running).toBe(false);
    expect(results.map((r) => r.outcome)).toEqual(['aborted']);

    const next = controller.run(target);
    await flush();
    real.pendingInits[0]!.resolve();
    await Promise.all([stopped, next]);

    expect(real.loads).toBe(1);
    expect(real.initializeCalls).toBe(1);
    expect(real.runCalls).toBe(1);
    expect(results.map((r) => r.outcome)).toEqual(['aborted', 'success']);
    expect(overlayVisible()).toBe(false);
  });

  it('hides the loading overlay once the initialization that a stopped run was waiting for ends', async () => {
    const { controller, overlayVisible } = setup();

    const stopped = controller.run(target);
    await flush();
    controller.abort();
    expect(overlayVisible()).toBe(true);
    real.pendingInits[0]!.reject(new Error('Failed to fetch'));
    await stopped;

    expect(overlayVisible()).toBe(false);
  });

  it('does not initialize again on runs after a successful initialization', async () => {
    const { controller, results, statuses } = setup();

    const first = controller.run(target);
    await flush();
    real.pendingInits[0]!.resolve();
    await first;
    await controller.run(target);
    await controller.run(target);

    expect(real.loads).toBe(1);
    expect(real.initializeCalls).toBe(1);
    expect(real.runCalls).toBe(3);
    expect(results.map((r) => r.outcome)).toEqual(['success', 'success', 'success']);
    expect(statuses).toEqual(['loading', 'ready']);
  });
});

describe('CodeExecutionController with a failed compiler download (#1069)', () => {
  const failed = () =>
    new ClangFetchError({ kind: 'http', status: 503 }, 'Failed to download the C/C++ compiler: HTTP 503');

  it('hands a failed download of the current run to onClangFetchFailed with its owner tab, keeping the loading overlay', async () => {
    const fetchFailures: unknown[] = [];
    const { controller, state, records, notifications, statuses, overlayVisible } = setup({
      onClangFetchFailed: (failure, ownerTabId) => fetchFailures.push([failure, ownerTabId]),
    });

    const run = controller.run({ ...target, ownerTabId: 'tab-1' });
    await flush();
    real.pendingInits[0]!.reject(failed());
    await run;

    expect(fetchFailures).toEqual([[{ kind: 'http', status: 503 }, 'tab-1']]);
    expect(overlayVisible()).toBe(true);
    expect(notifications).not.toContain('notifications.executionFailed');
    // run はほかの失敗と同じく終わり、start と result (error) を所有タブに 1 回ずつ記録する
    expect(records).toEqual([
      ['start', 'tab-1'],
      ['result', 'tab-1'],
    ]);
    expect(state.execOutcome).toBe('error');
    expect(statuses).toEqual(['loading', 'not-ready']);
    expect(controller.running).toBe(false);
    expect(real.runCalls).toBe(0);
  });

  it('hides the loading overlay and notifies as before when nobody takes the failed download (/author)', async () => {
    const { controller, notifications, overlayVisible } = setup();

    const run = controller.run(target);
    await flush();
    real.pendingInits[0]!.reject(failed());
    await run;

    expect(overlayVisible()).toBe(false);
    expect(notifications).toEqual(['notifications.executionFailed']);
  });

  it('does not report other initialization failures as a failed download', async () => {
    for (const error of [
      new Error('Failed to initialize C compiler: invalid bundle'),
      new WasmerSdkCorruptedError('reload'),
    ]) {
      real.reset();
      lazyModule.resetLazyForTest();
      const fetchFailures: unknown[] = [];
      const { controller, notifications, overlayVisible } = setup({
        onClangFetchFailed: (failure) => fetchFailures.push(failure),
      });

      const run = controller.run(target);
      await flush();
      real.pendingInits[0]!.reject(error);
      await run;

      expect(fetchFailures).toEqual([]);
      expect(overlayVisible()).toBe(false);
      expect(notifications).toEqual(['notifications.executionFailed']);
    }
  });

  it('does not report the failed download of a run the user already stopped', async () => {
    const fetchFailures: unknown[] = [];
    const { controller, results, overlayVisible } = setup({
      onClangFetchFailed: (failure) => fetchFailures.push(failure),
    });

    const stopped = controller.run(target);
    await flush();
    controller.abort();
    real.pendingInits[0]!.reject(failed());
    await stopped;

    expect(fetchFailures).toEqual([]);
    expect(overlayVisible()).toBe(false);
    expect(results.map((r) => r.outcome)).toEqual(['aborted']);
  });

  it('passes every progress update to onClangProgress but writes each message to the terminal and the status once', async () => {
    const progress: InitializationProgress[] = [];
    const statusMessages: string[] = [];
    const { controller, info } = setup({
      onClangProgress: (p) => progress.push(p),
      onUpdateClangStatus: (m) => statusMessages.push(m),
    });

    const run = controller.run(target);
    await flush();
    const emit = real.pendingInits[0]!.onProgress!;
    emit({ stage: 'sdk', message: 'Initializing Wasmer SDK...' });
    for (let receivedBytes = 0; receivedBytes <= 100; receivedBytes += 10) {
      emit({ stage: 'compiler', message: 'Downloading C compiler...', download: { receivedBytes, totalBytes: 100 } });
    }
    emit({ stage: 'runtime', message: 'Loading C compiler...' });
    real.pendingInits[0]!.resolve();
    await run;

    expect(progress).toHaveLength(13);
    expect(progress.filter((p) => p.download).map((p) => p.download!.receivedBytes)).toEqual([
      0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100,
    ]);
    const messages = ['Initializing Wasmer SDK...', 'Downloading C compiler...', 'Loading C compiler...'];
    expect(statusMessages).toEqual(messages);
    expect(info.filter((line) => messages.includes(line.trim()))).toEqual(messages.map((m) => `${m}\n`));
  });
});
