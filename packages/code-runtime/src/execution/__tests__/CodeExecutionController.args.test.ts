/**
 * CodeExecutionController がプログラムの引数 (#712) を executor へ渡す経路。
 *
 * - 引数は run() の開始時に複製して固定する (実行中に呼び出し側の配列を変えても、その run に効かない)
 * - C / C++ だけに渡す。ほかの言語には渡さず、その旨をターミナルに 1 行出す
 * - 引数が無ければ、executor の呼び出しは従来と同じ (第 3 引数を渡さない)
 *
 * 言語ランタイムだけを偽物に差し替える。偽の executor の run は、テストが手で解決する Promise を返す。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ExecutionCallbacks,
  ExecutionOptions,
  ExecutionResult,
} from '../../executors/interfaces/ILanguageExecutor.js';
import type { CTerminal } from '../../terminal/CTerminal.js';

interface PendingRun {
  language: string;
  /** executor.run が受け取った引数の数 (第 3 引数を渡したかを見る) */
  arity: number;
  options: ExecutionOptions | undefined;
  callbacks: ExecutionCallbacks;
  resolve: (r: ExecutionResult) => void;
}

const fake = vi.hoisted(() => ({ runs: [] as PendingRun[] }));

function makeExecutor(id: string, name: string) {
  return {
    config: { id, name },
    isInitialized: true,
    initialize: async () => {},
    run: (...params: [string, ExecutionCallbacks, ExecutionOptions?]) =>
      new Promise<ExecutionResult>((resolve) => {
        fake.runs.push({ language: id, arity: params.length, options: params[2], callbacks: params[1], resolve });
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

const { CodeExecutionController, supportsProgramArgs } = await import('../CodeExecutionController.js');

function fakeTerminal() {
  const written: string[] = [];
  const terminal = {
    clear: () => {
      written.length = 0;
    },
    write: (t: string) => written.push(t),
    writeError: (t: string) => written.push(t),
    writeInfo: (t: string) => written.push(t),
    writeSuccess: (t: string) => written.push(t),
    disconnectStdin: () => {},
    connectStdin: () => {},
    markRunStarted: () => {},
    markRunFinished: () => {},
  };
  return { terminal: terminal as unknown as CTerminal, written };
}

function setup() {
  const controller = new CodeExecutionController({ translate: (key) => key });
  const { terminal, written } = fakeTerminal();
  controller.setTerminal(terminal);
  return { controller, written };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const done: ExecutionResult = { success: true, exitCode: 0, stdout: '', stderr: '' };

beforeEach(() => {
  fake.runs = [];
});

describe('program arguments (#712)', () => {
  it('accepts program arguments only for C and C++', () => {
    expect(['c', 'cpp', 'javascript', 'typescript', 'python'].filter(supportsProgramArgs)).toEqual(['c', 'cpp']);
  });

  it('passes a copy of the arguments taken at the start of the run, unaffected by later changes to the caller array', async () => {
    const { controller } = setup();
    const args = ['hello world', '日本語', ''];

    const running = controller.run({ language: 'c', filename: 'a.c', code: 'x', args });
    args.push('late');
    args[0] = 'changed';
    await flush();

    expect(fake.runs[0]?.options).toEqual({ args: ['hello world', '日本語', ''] });
    fake.runs[0]?.resolve(done);
    await running;
  });

  it('gives each run the arguments it was started with', async () => {
    const { controller } = setup();

    const first = controller.run({ language: 'c', filename: 'a.c', code: 'x', args: ['A'] });
    await flush();
    fake.runs[0]?.resolve(done);
    await first;
    const second = controller.run({ language: 'cpp', filename: 'b.cpp', code: 'x', args: ['B1', 'B2'] });
    await flush();
    fake.runs[1]?.resolve(done);
    await second;

    expect(fake.runs.map((r) => r.options?.args)).toEqual([['A'], ['B1', 'B2']]);
  });

  it('writes the arguments it passes to the terminal as one JSON-quoted line', async () => {
    const { controller, written } = setup();

    const running = controller.run({ language: 'c', filename: 'a.c', code: 'x', args: ['hello world', '"q"', ''] });
    await flush();

    expect(written).toContain('$ Arguments (3): ["hello world","\\"q\\"",""]\n');
    fake.runs[0]?.resolve(done);
    await running;
  });

  it('escapes C1 control characters in the echoed arguments so that none reaches the terminal raw', async () => {
    const { controller, written } = setup();

    const running = controller.run({
      language: 'c',
      filename: 'a.c',
      code: 'x',
      args: ['\u009b31m', 'a\u0080\u009fb'],
    });
    await flush();

    expect(written).toContain('$ Arguments (2): ["\\u009b31m","a\\u0080\\u009fb"]\n');
    expect(written.some((line) => /[\u0080-\u009f]/.test(line))).toBe(false);
    // executor には元の値のまま渡す (逃がすのは表示だけ)
    expect(fake.runs[0]?.options).toEqual({ args: ['\u009b31m', 'a\u0080\u009fb'] });
    fake.runs[0]?.resolve(done);
    await running;
  });

  it('calls the executor exactly as before, without options, when there are no arguments', async () => {
    const { controller, written } = setup();

    const running = controller.run({ language: 'c', filename: 'a.c', code: 'x', args: [] });
    await flush();

    expect(fake.runs[0]?.arity).toBe(2);
    expect(written.some((line) => line.includes('Arguments'))).toBe(false);
    fake.runs[0]?.resolve(done);
    await running;
  });

  it('does not pass arguments to a language that cannot take them, and says so in the terminal', async () => {
    const { controller, written } = setup();

    const running = controller.run({ language: 'python', filename: 'a.py', code: 'x', args: ['A'] });
    await flush();

    expect(fake.runs[0]?.arity).toBe(2);
    expect(written).toContain('$ Program arguments are not supported for Python; running without them\n');
    fake.runs[0]?.resolve(done);
    await running;
  });
});
