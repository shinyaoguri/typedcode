/**
 * ターミナルのコマンド (`gcc` と `./main`。#1619) の実行。実行ボタンと同じ排他・停止・記録に載り、ターミナルには
 * コマンドの出力だけを書く。偽の executor の run は、テストが手で解決する Promise を返す
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ExecutionCallbacks,
  ExecutionOptions,
  ExecutionResult,
} from '../../executors/interfaces/ILanguageExecutor.js';
import type { CTerminal } from '../../terminal/CTerminal.js';

interface PendingRun {
  options: ExecutionOptions;
  callbacks: ExecutionCallbacks;
  resolve: (r: ExecutionResult) => void;
}
const fake = vi.hoisted(() => ({ runs: [] as PendingRun[] }));

vi.mock('../../executors/c/LazyClangExecutor.js', () => ({
  getLazyCExecutor: () => ({
    config: { id: 'c', name: 'C' },
    isInitialized: true,
    initialize: async () => {},
    run: (_code: string, callbacks: ExecutionCallbacks, options: ExecutionOptions) =>
      new Promise<ExecutionResult>((resolve) => fake.runs.push({ options, callbacks, resolve })),
    parseErrors: (text: string) =>
      [...text.matchAll(/^([^:\s]+):(\d+)/gm)].map(([, file, line]) => ({
        file,
        line: Number(line),
        column: 1,
        severity: 'error',
        message: 'x',
      })),
    abort: () => {},
  }),
  getLazyCppExecutor: () => null,
}));
vi.mock('../../executors/javascript/JavaScriptExecutor.js', () => ({ getJavaScriptExecutor: () => null }));
vi.mock('../../executors/typescript/TypeScriptExecutor.js', () => ({ getTypeScriptExecutor: () => null }));
vi.mock('../../executors/python/PythonExecutor.js', () => ({ getPythonExecutor: () => null }));

const { CodeExecutionController } = await import('../CodeExecutionController.js');
type Controller = InstanceType<typeof CodeExecutionController>;
type Build = Extract<Parameters<Controller['runCommand']>[0], { kind: 'build' }>;
type Program = Extract<Parameters<Controller['runCommand']>[0], { kind: 'program' }>;

const bytes = new Uint8Array([1, 2]);
const build = (extra: Partial<Build> = {}): Build => ({
  kind: 'build',
  filename: 'main',
  ownerTabId: 'tab-main',
  args: ['main.c'],
  files: [{ path: 'main.c', bytes }],
  tabs: new Map([
    ['main.c', 'tab-main'],
    ['add.c', 'tab-add'],
  ]),
  ...extra,
});
const program = (extra: Partial<Program> = {}): Program => ({
  kind: 'program',
  filename: 'main',
  ownerTabId: 'tab-main',
  name: 'a.out',
  bytes,
  sources: [],
  args: [],
  code: 'int main(){}',
  ...extra,
});
const result = (exitCode: number, extra: Partial<ExecutionResult> = {}): ExecutionResult => ({
  success: exitCode === 0,
  exitCode,
  stdout: '',
  stderr: '',
  ...extra,
});

function setup() {
  const written: string[] = [];
  const cleared = vi.fn();
  const write = (text: string) => written.push(text);
  const controller = new CodeExecutionController({ translate: (key) => key });
  controller.setTerminal({
    clear: cleared,
    write,
    writeError: (text: string) => write(`red:${text}`),
    writeInfo: (text: string) => write(`info:${text}`),
    writeSuccess: (text: string) => write(`green:${text}`),
    disconnectStdin: () => {},
    connectStdin: () => {},
    markRunStarted: () => {},
    markRunFinished: () => {},
  } as unknown as CTerminal);
  const calls = {
    events: [] as unknown[],
    started: [] as unknown[],
    errors: [] as unknown[],
    outputs: [] as unknown[],
    notices: [] as string[],
  };
  controller.setCallbacks({
    onRunStart: (tabId, start) => calls.started.push([tabId, start]),
    onRecordEvent: (event, tabId) => calls.events.push([tabId, event.data]),
    onShowErrors: (errors, tabId) => calls.errors.push([tabId, errors.length]),
    onOutputFiles: (output, tabId) => calls.outputs.push([tabId, output]),
    onNotification: (message) => calls.notices.push(message),
  });
  return { controller, written, cleared, ...calls };
}

const next = async (index = 0) => {
  await vi.waitFor(() => expect(fake.runs.length).toBeGreaterThan(index));
  return fake.runs[index]!;
};

beforeEach(() => {
  fake.runs = [];
});

describe('gcc', () => {
  it('compiles without clearing the terminal, and returns the created files', async () => {
    const { controller, written, cleared, events, started } = setup();
    const running = controller.runCommand(build());
    const run = await next();
    expect(run.options).toEqual({ build: { args: ['main.c'], files: [{ path: 'main.c', bytes }] } });
    run.callbacks.onProgress?.('Compiling...');
    run.callbacks.onStderr('main.c:3: warning\n');
    const files = [{ path: 'a.out', bytes, executable: true }];
    run.resolve(result(0, { builtFiles: files }));

    expect(await running).toEqual({ exitCode: 0, builtFiles: files, aborted: false });
    expect(written).toEqual(['main.c:3: warning\n']);
    expect(cleared).not.toHaveBeenCalled();
    expect(started).toEqual([['tab-main', { kind: 'build', code: '' }]]);
    // 通っただけのコンパイルを「成功した実行」に数えない
    expect(events).toEqual([]);
  });

  it('records a failed compile as a failed run, and marks each error in its own tab', async () => {
    const { controller, events, errors } = setup();
    const running = controller.runCommand(build());
    const run = await next();
    run.callbacks.onStderr('main.c:3: error\nadd.c:1: error\nstdio.h:9: error\n');
    run.resolve(result(1));

    expect(await running).toMatchObject({ exitCode: 1, aborted: false });
    expect(errors).toEqual([
      ['tab-main', 1],
      ['tab-add', 1],
    ]);
    expect(events).toEqual([
      ['tab-main', { phase: 'start', filename: 'main', language: 'c' }],
      ['tab-main', expect.objectContaining({ phase: 'result', outcome: 'failure', exitCode: 1 })],
    ]);
  });
});

describe('a program', () => {
  it('records its start and result, and writes only its output', async () => {
    const { controller, written, events, started } = setup();
    const programSources = [{ path: 'main.c', chainRoot: 'r' }, { path: 'add.c' }];
    const running = controller.runCommand(program({ args: ['x'], inputFiles: [], programSources }));
    const run = await next();
    expect(run.options).toEqual({
      binary: { name: 'a.out', bytes, sources: [] },
      args: ['x'],
      inputFiles: [],
    });
    run.callbacks.onStdout('hi');
    run.resolve(result(3));

    expect(await running).toMatchObject({ exitCode: 3 });
    expect(written).toEqual(['hi']);
    expect(started).toEqual([['tab-main', { kind: 'program', code: 'int main(){}' }]]);
    expect(events).toEqual([
      ['tab-main', { phase: 'start', filename: 'main', language: 'c', sources: programSources }],
      ['tab-main', expect.objectContaining({ phase: 'result', outcome: 'failure', exitCode: 3 })],
    ]);
  });

  it('sends redirected output to the file instead of the terminal, next to the files it wrote', async () => {
    const { controller, written, outputs } = setup();
    const onStdout = vi.fn();
    const running = controller.runCommand(
      program({ stdin: '1', onStdout, redirectedOutput: () => ({ path: 'out.txt', bytes }) })
    );
    const run = await next();
    expect(run.options.stdin).toBe('1');
    run.callbacks.onStdout('text');
    run.resolve(result(0, { outputFiles: [{ path: 'log.txt', bytes }] }));
    await running;

    expect(onStdout).toHaveBeenCalledWith('text');
    expect(written).toEqual([]);
    expect(outputs).toEqual([
      [
        'tab-main',
        {
          files: [
            { path: 'log.txt', bytes },
            { path: 'out.txt', bytes },
          ],
          issues: [],
          removedInputs: [],
        },
      ],
    ]);
  });

  it('returns at once when it is stopped, and records that', async () => {
    const { controller, events, written } = setup();
    const running = controller.runCommand(program());
    const run = await next();
    controller.abort();

    expect(await running).toEqual({ exitCode: 130, builtFiles: [], aborted: true });
    run.callbacks.onStdout('late');
    run.resolve(result(0));
    expect(written).toEqual([]);
    expect(events.at(-1)).toEqual(['tab-main', expect.objectContaining({ phase: 'result', outcome: 'aborted' })]);
  });

  it('does not start while the run button is running', async () => {
    const { controller, notices } = setup();
    const button = controller.run({ language: 'c', filename: 'main', code: 'x' });
    const run = await next();
    expect(await controller.runCommand(program())).toBeNull();
    expect(notices).toEqual(['alreadyRunning']);
    run.resolve(result(0));
    await button;
  });
});
