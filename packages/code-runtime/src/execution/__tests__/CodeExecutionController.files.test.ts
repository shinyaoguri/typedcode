/**
 * CodeExecutionController が入力ファイルを executor へ渡し、生成物を受け取り手へ渡す経路 (#992)。
 *
 * - 入力は run() の開始時に中身ごと複製して固定する
 * - C / C++ と p5.js (#1296) だけに渡す。ほかの言語には渡さず、その旨をターミナルに 1 行出す
 * - 入力を渡さなければ、executor の呼び出しは従来と同じ
 * - 生成物は今の run のときだけ渡す (停止した run・古い run の分は捨てる)。proof の記録には載せない
 *
 * 言語ランタイムだけを偽物に差し替える。偽の executor の run は、テストが手で解決する Promise を返す。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionFile } from '../../executors/files/executionFiles.js';
import type {
  ExecutionCallbacks,
  ExecutionOptions,
  ExecutionResult,
} from '../../executors/interfaces/ILanguageExecutor.js';
import type { CTerminal } from '../../terminal/CTerminal.js';

interface PendingRun {
  arity: number;
  options: ExecutionOptions | undefined;
  resolve: (r: ExecutionResult) => void;
}

const fake = vi.hoisted(() => ({ runs: [] as PendingRun[], initialize: async () => {} }));

function makeExecutor(id: string, name: string) {
  return {
    config: { id, name },
    isInitialized: false,
    initialize: () => fake.initialize(),
    run: (...params: [string, ExecutionCallbacks, ExecutionOptions?]) =>
      new Promise<ExecutionResult>((resolve) => {
        fake.runs.push({ arity: params.length, options: params[2], resolve });
      }),
    parseErrors: () => [],
    abort: () => {},
  };
}

vi.mock('../../executors/c/LazyClangExecutor.js', () => ({
  getLazyCExecutor: () => makeExecutor('c', 'C'),
  getLazyCppExecutor: () => makeExecutor('cpp', 'C++'),
}));
vi.mock('../../executors/javascript/JavaScriptExecutor.js', () => ({
  getJavaScriptExecutor: () => makeExecutor('javascript', 'JavaScript'),
}));
vi.mock('../../executors/typescript/TypeScriptExecutor.js', () => ({ getTypeScriptExecutor: () => null }));
vi.mock('../../executors/python/PythonExecutor.js', () => ({
  getPythonExecutor: () => makeExecutor('python', 'Python'),
}));

const { CodeExecutionController, EXECUTABLE_LANGUAGES, supportsInputFiles } = await import(
  '../CodeExecutionController.js'
);

const flush = () => new Promise((r) => setTimeout(r, 0));
const file = (path: string, text = 'x'): ExecutionFile => ({ path, bytes: new TextEncoder().encode(text) });
const done: ExecutionResult = { success: true, exitCode: 0, stdout: '', stderr: '' };
const wrote = (path: string): ExecutionResult => ({ ...done, outputFiles: [file(path)], outputIssues: [] });
const target = (inputFiles?: ExecutionFile[], language = 'c') => ({
  language,
  filename: 'a.c',
  code: 'x',
  ownerTabId: 'tab-1',
  ...(inputFiles ? { inputFiles } : {}),
});

function setup() {
  const controller = new CodeExecutionController({ translate: (key) => key });
  const written: string[] = [];
  const write = (t: string) => written.push(t);
  controller.setTerminal({
    clear: () => {},
    write,
    writeError: write,
    writeInfo: write,
    writeSuccess: write,
    disconnectStdin: () => {},
    connectStdin: () => {},
    markRunStarted: () => {},
    markRunFinished: () => {},
  } as unknown as CTerminal);
  const onOutputFiles = vi.fn();
  const onRecordEvent = vi.fn();
  controller.setCallbacks({ onOutputFiles, onRecordEvent });
  return { controller, written, onOutputFiles, onRecordEvent };
}

beforeEach(() => {
  fake.runs = [];
  fake.initialize = async () => {};
});

describe('input files (#992)', () => {
  it('accepts input files only for C, C++ and p5.js sketches', () => {
    expect(EXECUTABLE_LANGUAGES.filter(supportsInputFiles)).toEqual(['c', 'cpp', 'p5js']);
  });

  it('passes the list and the bytes as they were at the start of the run, even if both change while it initializes', async () => {
    const { controller } = setup();
    let initialized = () => {};
    fake.initialize = () =>
      new Promise<void>((resolve) => {
        initialized = resolve;
      });
    const inputFiles = [file('input.txt', 'before')];

    const running = controller.run(target(inputFiles));
    inputFiles[0]?.bytes.fill(0);
    inputFiles.push(file('late.txt'));
    initialized();
    await flush();

    expect(fake.runs[0]?.options).toEqual({ inputFiles: [file('input.txt', 'before')] });
    fake.runs[0]?.resolve(done);
    await running;
  });

  it('copies only the bytes of the file when the caller passes a view into a larger buffer', async () => {
    const { controller } = setup();
    const whole = new TextEncoder().encode('xxinputxx');

    const running = controller.run(target([{ path: 'a', bytes: whole.subarray(2, 7) }]));
    await flush();

    const passed = fake.runs[0]?.options?.inputFiles?.[0]?.bytes;
    expect([new TextDecoder().decode(passed), passed?.buffer.byteLength]).toEqual(['input', 5]);
    fake.runs[0]?.resolve(done);
    await running;
  });

  it('passes an empty list on, because it asks for the output files of a run without input', async () => {
    const { controller, written } = setup();

    const running = controller.run(target([], 'cpp'));
    await flush();

    expect(fake.runs[0]?.options).toEqual({ inputFiles: [] });
    expect(written.some((line) => line.includes('Input files'))).toBe(false);
    fake.runs[0]?.resolve(done);
    await running;
  });

  it('calls the executor exactly as before, without options, when no input files are given', async () => {
    const { controller, onOutputFiles } = setup();

    const running = controller.run(target());
    await flush();

    expect(fake.runs[0]?.arity).toBe(2);
    fake.runs[0]?.resolve(done);
    await running;
    expect(onOutputFiles).not.toHaveBeenCalled();
  });

  it('lists the input files in the terminal with control characters escaped', async () => {
    const { controller, written } = setup();

    const running = controller.run(target([file('データ.txt'), file('a\u001b\u009b31m')]));
    await flush();

    expect(written).toContain('$ Input files (2): ["データ.txt","a\\u001b\\u009b31m"]\n');
    fake.runs[0]?.resolve(done);
    await running;
  });

  it('does not pass input files to a language that cannot take them, and says so in the terminal', async () => {
    const { controller, written } = setup();

    const running = controller.run(target([file('input.txt')], 'python'));
    await flush();

    expect(fake.runs[0]?.arity).toBe(2);
    expect(written).toContain('$ Input files are not supported for Python; running without them\n');
    fake.runs[0]?.resolve(done);
    await running;
  });
});

describe('output files (#992)', () => {
  it('hands over the files and the issues once with the tab that started the run, whatever the exit code', async () => {
    const { controller, onOutputFiles } = setup();

    const running = controller.run(target([]));
    await flush();
    fake.runs[0]?.resolve({
      ...wrote('output/partial.txt'),
      success: false,
      exitCode: 7,
      outputIssues: [{ code: 'unreadable', path: 'output/link' }],
    });
    await running;

    expect(onOutputFiles.mock.calls).toEqual([
      [
        {
          files: [file('output/partial.txt')],
          issues: [{ code: 'unreadable', path: 'output/link' }],
          removedInputs: [],
        },
        'tab-1',
      ],
    ]);
  });

  it('drops the files of a stopped run that finishes late, also after a new run has started', async () => {
    const { controller, onOutputFiles } = setup();

    const first = controller.run(target([]));
    await flush();
    controller.abort();
    const second = controller.run(target([]));
    await flush();
    fake.runs[0]?.resolve(wrote('output/old.txt'));
    await first;
    expect(onOutputFiles).not.toHaveBeenCalled();

    fake.runs[1]?.resolve(wrote('output/new.txt'));
    await second;

    expect(onOutputFiles.mock.calls.map(([output]) => output.files)).toEqual([[file('output/new.txt')]]);
  });

  it('records neither the input files nor the output files', async () => {
    const { controller, onRecordEvent } = setup();

    const running = controller.run(target([file('input-name.txt', 'input-content')]));
    await flush();
    fake.runs[0]?.resolve(wrote('output/output-name.txt'));
    await running;

    const [start, result] = onRecordEvent.mock.calls.map(([event]) => Object.keys(event.data).sort());
    expect(start).toEqual(['filename', 'language', 'phase']);
    expect(result).toEqual(['elapsedMs', 'exitCode', 'filename', 'language', 'outcome', 'phase']);
  });
});
