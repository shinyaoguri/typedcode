/**
 * run のどの終わり方でも、結果の記録がちょうど 1 回であること (ADR-0021 / #1349)。
 *
 * 停止や失敗は、abort・catch・finally の複数の経路が同じ run の終わりを扱う。記録は証明に残るので、欠けても重なっても
 * いけない。始まりと終わりの通知の順も、受け手 (editor のマーカー・生成物・ターミナルの状態) が頼るので固定する。
 * 言語ランタイムだけを偽物に差し替える。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeExecutionEventData } from '@typedcode/shared';
import type { ExecutionResult } from '../../executors/interfaces/ILanguageExecutor.js';
import type { CTerminal } from '../../terminal/CTerminal.js';

const fake = vi.hoisted(() => ({
  initialized: true,
  corrupted: false,
  initialize: async (): Promise<void> => {},
  run: async (): Promise<unknown> => undefined,
}));

vi.mock('../../executors/c/LazyClangExecutor.js', () => ({
  getLazyCExecutor: () => ({
    config: { id: 'c', name: 'C' },
    get isInitialized() {
      return fake.initialized;
    },
    initialize: () => fake.initialize(),
    isRuntimeCorrupted: () => fake.corrupted,
    run: () => fake.run(),
    parseErrors: () => [],
    abort: () => {},
  }),
  getLazyCppExecutor: () => null,
}));
vi.mock('../../executors/javascript/JavaScriptExecutor.js', () => ({ getJavaScriptExecutor: () => null }));
vi.mock('../../executors/typescript/TypeScriptExecutor.js', () => ({ getTypeScriptExecutor: () => null }));
vi.mock('../../executors/python/PythonExecutor.js', () => ({ getPythonExecutor: () => null }));

const { CodeExecutionController } = await import('../CodeExecutionController.js');

const ok: ExecutionResult = { success: true, exitCode: 0, stdout: '', stderr: '' };
const never = (): Promise<never> => new Promise(() => {});
const flush = () => new Promise((r) => setTimeout(r, 0));

/** 通知・記録・ターミナルの操作を、起きた順の 1 本の列に残す */
function setup() {
  const trace: string[] = [];
  const results: CodeExecutionEventData[] = [];
  const log = (name: string) => () => void trace.push(name);
  const controller = new CodeExecutionController({ translate: (key) => key });
  controller.setTerminal({
    clear: log('terminal.clear'),
    write: () => {},
    writeError: (text: string) => trace.push(`error ${text.trim()}`),
    writeInfo: (text: string) => trace.push(`info ${text.trim()}`),
    writeSuccess: (text: string) => trace.push(`success ${text.trim()}`),
    connectStdin: () => {},
    disconnectStdin: log('terminal.disconnectStdin'),
    markRunStarted: log('terminal.markRunStarted'),
    markRunFinished: (outcome: string) => trace.push(`terminal.markRunFinished ${outcome}`),
  } as unknown as CTerminal);
  controller.setCallbacks({
    onRunStart: log('onRunStart'),
    onClearErrors: (tabId) => trace.push(`onClearErrors ${tabId}`),
    onRecordEvent: ({ data }) => {
      if (data?.phase === 'result') results.push(data);
      trace.push(`record ${data?.phase}`);
    },
    onOutputFiles: log('onOutputFiles'),
    onRunEnd: log('onRunEnd'),
  });
  const run = () => controller.run({ language: 'c', filename: 'main.c', code: 'x', ownerTabId: 'tab-1' });
  return { controller, trace, results, run };
}

beforeEach(() => {
  fake.initialized = true;
  fake.corrupted = false;
  fake.initialize = async () => {};
  fake.run = async () => ok;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('one result record for every way a run ends', () => {
  it.each([
    ['success', { ...ok }, 0],
    ['failure', { ...ok, success: false, exitCode: 3 }, 3],
    ['timeout', { ...ok, success: false, exitCode: 1, outcome: 'timeout' }, null],
  ])('records one %s result when the executor returns it', async (outcome, result, exitCode) => {
    const { results, run } = setup();
    fake.run = async () => result;
    await run();
    expect(results).toEqual([expect.objectContaining({ outcome, exitCode })]);
  });

  it('records one error result when the executor throws', async () => {
    const { results, run } = setup();
    fake.run = async () => {
      throw new Error('boom');
    };
    await run();
    expect(results).toEqual([expect.objectContaining({ outcome: 'error', exitCode: null })]);
  });

  it('records one error result when the initialization fails', async () => {
    const { results, run } = setup();
    fake.initialized = false;
    fake.initialize = async () => {
      throw new Error('download failed');
    };
    await run();
    expect(results).toEqual([expect.objectContaining({ outcome: 'error', exitCode: null })]);
  });

  it('records one error result when the executor returns nothing', async () => {
    const { results, run } = setup();
    fake.run = async () => undefined;
    await run();
    expect(results).toEqual([expect.objectContaining({ outcome: 'error', exitCode: null })]);
  });

  it.each([
    ['returns a result', async () => ok],
    [
      'throws',
      async () => {
        throw new Error('stopped');
      },
    ],
  ])('records one aborted result and shows nothing more when the stopped executor later %s', async (_name, settle) => {
    const { controller, trace, results, run } = setup();
    let release = (): void => {};
    fake.run = () => new Promise<void>((resolve) => (release = resolve)).then(settle);
    const running = run();
    await flush();
    controller.abort();
    const atStop = [...trace];
    release();
    await running;
    expect(trace).toEqual(atStop);
    expect(results).toEqual([expect.objectContaining({ outcome: 'aborted', exitCode: null })]);
  });

  it('records one aborted result when the run is stopped twice', async () => {
    const { controller, results, run } = setup();
    fake.run = never;
    void run();
    await flush();
    controller.abort();
    controller.abort();
    expect(results.map(({ outcome }) => outcome)).toEqual(['aborted']);
  });
});

describe('the order of the notifications of a run', () => {
  it('clears the markers and the terminal before it records the start, and ends after the output files', async () => {
    const { trace, run } = setup();
    fake.corrupted = true;
    fake.run = async () => ({ ...ok, outputFiles: [] });
    await run();
    expect(trace).toEqual([
      'onRunStart',
      'onClearErrors tab-1',
      'terminal.clear',
      'terminal.markRunStarted',
      'info $ Recovering from previous error...',
      'info $ Compiling C program (main.c)...',
      'record start',
      'success $ C exited with code 0',
      'terminal.markRunFinished success',
      'record result',
      'onOutputFiles',
      'terminal.disconnectStdin',
      'onRunEnd',
    ]);
  });
});
