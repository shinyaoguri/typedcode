/**
 * CodeExecutionController が複数のソースからなる C のプログラム (#713) を executor へ渡し、診断をファイルのタブへ
 * 振り分ける経路。
 *
 * - program は run() の開始時に要素ごとに複製して固定する (実行中の編集・改名・削除はその run に効かない)
 * - C だけに渡す。ほかの言語には渡さず、その旨をターミナルに 1 行出す
 * - 使ったファイルの名前とそのタブの proof のチェーンの根を start の記録の `sources` に載せる (result には載せない)。
 *   記録先は所有タブだけ (#698)。根は実行系には渡さない
 * - 診断は、run の開始時に固定した「名前 → タブ」の表でマーカーを付けるタブを決める
 *
 * 言語ランタイムだけを偽物に差し替える。偽の executor の run は、テストが手で解決する Promise を返す。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeExecutionEventData } from '@typedcode/shared';
import type {
  ExecutionCallbacks,
  ExecutionOptions,
  ExecutionResult,
  ParsedError,
} from '../../executors/interfaces/ILanguageExecutor.js';
import type { CTerminal } from '../../terminal/CTerminal.js';

interface PendingRun {
  options: ExecutionOptions | undefined;
  callbacks: ExecutionCallbacks;
  resolve: (r: ExecutionResult) => void;
}

const fake = vi.hoisted(() => ({
  runs: [] as PendingRun[],
  initialized: true,
  initialize: async () => {},
  /** executor.parseErrors が返す診断 (stderr の文字列は見ない) */
  diagnostics: [] as ParsedError[],
}));

function makeExecutor(id: string, name: string) {
  return {
    config: { id, name },
    get isInitialized() {
      return fake.initialized;
    },
    initialize: () => fake.initialize(),
    run: (...params: [string, ExecutionCallbacks, ExecutionOptions?]) =>
      new Promise<ExecutionResult>((resolve) => {
        fake.runs.push({ options: params[2], callbacks: params[1], resolve });
      }),
    parseErrors: () => fake.diagnostics,
    abort: () => {},
  };
}

vi.mock('../../executors/c/LazyClangExecutor.js', () => ({
  getLazyCExecutor: () => makeExecutor('c', 'C'),
  getLazyCppExecutor: () => makeExecutor('cpp', 'C++'),
}));
vi.mock('../../executors/javascript/JavaScriptExecutor.js', () => ({ getJavaScriptExecutor: () => null }));
vi.mock('../../executors/typescript/TypeScriptExecutor.js', () => ({ getTypeScriptExecutor: () => null }));
vi.mock('../../executors/python/PythonExecutor.js', () => ({ getPythonExecutor: () => null }));

const { CodeExecutionController, supportsProgramSources } = await import('../CodeExecutionController.js');

const flush = () => new Promise((r) => setTimeout(r, 0));
const done: ExecutionResult = { success: true, exitCode: 0, stdout: '', stderr: '' };
const diagnostic = (file: string | undefined, line: number): ParsedError => ({
  line,
  column: 1,
  severity: 'error',
  message: `at ${file ?? '-'}:${line}`,
  ...(file !== undefined ? { file } : {}),
});

/** 呼び出し側が持つ program (テストが run の後に書き換える) */
interface MutableProgram {
  entryPath: string;
  entryChainRoot?: string;
  files: { path: string; code: string; tabId?: string; chainRoot?: string }[];
}

/** 各タブの proof のチェーンの根 (不透明な文字列として扱われる) */
const ROOT = { owner: 'root-of-owner', addC: 'root-of-add-c', addH: 'root-of-add-h' };

/** 入口 main.c (所有タブ owner) と、選んだ add.c (tab-add-c)・add.h (tab-add-h)。どれもチェーンの根を持つ */
function target(language = 'c') {
  const program: MutableProgram = {
    entryPath: language === 'c' ? 'main.c' : 'main.cpp',
    entryChainRoot: ROOT.owner,
    files: [
      { path: 'add.c', code: 'int add(int a, int b) { return a + b; }', tabId: 'tab-add-c', chainRoot: ROOT.addC },
      { path: 'add.h', code: 'int add(int a, int b);', tabId: 'tab-add-h', chainRoot: ROOT.addH },
    ],
  };
  return {
    language,
    filename: language === 'c' ? 'main.c' : 'main.cpp',
    code: 'int main(void) { return add(2, 3); }',
    ownerTabId: 'owner',
    program,
  };
}

function setup() {
  const controller = new CodeExecutionController({ translate: (key) => key });
  const written: string[] = [];
  const write = (t: string) => written.push(t);
  controller.setTerminal({
    clear: () => {
      written.length = 0;
    },
    write,
    writeError: write,
    writeInfo: write,
    writeSuccess: write,
    disconnectStdin: () => {},
    connectStdin: () => {},
    markRunStarted: () => {},
    markRunFinished: () => {},
  } as unknown as CTerminal);
  const records: { data: CodeExecutionEventData | undefined; ownerTabId: string | undefined }[] = [];
  /** onShowErrors / onClearErrors を呼ばれた順に並べたもの */
  const markerCalls: (['show', string | undefined, ParsedError[]] | ['clear', string | undefined])[] = [];
  controller.setCallbacks({
    onRecordEvent: (event, ownerTabId) => records.push({ data: event.data, ownerTabId }),
    onShowErrors: (errors, tabId) => markerCalls.push(['show', tabId, errors]),
    onClearErrors: (tabId) => markerCalls.push(['clear', tabId]),
  });
  return { controller, written, records, markerCalls };
}

/** run を始め、executor の run が呼ばれるまで進め、stderr を 1 回渡してから終わらせる */
async function runWithStderr(controller: InstanceType<typeof CodeExecutionController>, t: ReturnType<typeof target>) {
  const running = controller.run(t);
  await flush();
  fake.runs.at(-1)?.callbacks.onStderr('diagnostics');
  fake.runs.at(-1)?.resolve(done);
  await running;
}

beforeEach(() => {
  fake.runs = [];
  fake.initialized = true;
  fake.initialize = async () => {};
  fake.diagnostics = [];
});

describe('a C program of several sources (#713)', () => {
  it('accepts a program of several sources only for C', () => {
    expect(['c', 'cpp', 'javascript', 'typescript', 'python'].filter(supportsProgramSources)).toEqual(['c']);
  });

  it('passes the names and contents taken at the start of the run, without the tabs and chain roots, even if they change while it initializes', async () => {
    const { controller } = setup();
    fake.initialized = false;
    let initialized = () => {};
    fake.initialize = () =>
      new Promise<void>((resolve) => {
        initialized = resolve;
      });
    const t = target();

    const running = controller.run(t);
    t.program.entryPath = 'renamed.c';
    t.program.files.push({ path: 'late.c', code: 'late', tabId: 'tab-late' });
    t.program.files[0] = { path: 'renamed.c', code: 'renamed', tabId: 'tab-renamed' };
    const header = t.program.files[1];
    if (header) header.code = 'edited';
    initialized();
    await flush();

    expect(fake.runs[0]?.options).toEqual({
      program: {
        entryPath: 'main.c',
        files: [
          { path: 'add.c', code: 'int add(int a, int b) { return a + b; }' },
          { path: 'add.h', code: 'int add(int a, int b);' },
        ],
      },
    });
    fake.runs[0]?.resolve(done);
    await running;
  });

  it('writes the files it compiles together right after the compile line, entry first', async () => {
    const { controller, written } = setup();

    const running = controller.run(target());
    await flush();

    expect(written.slice(0, 2)).toEqual([
      '$ Compiling C program (main.c)...\n',
      '$ Sources (3): ["main.c","add.c","add.h"]\n',
    ]);
    fake.runs[0]?.resolve(done);
    await running;
  });

  it('records the names of the files with the chain roots of their tabs, entry first, in the start event of the owner tab', async () => {
    const { controller, records } = setup();

    await runWithStderr(controller, target());

    expect(records[0]).toEqual({
      data: {
        phase: 'start',
        filename: 'main.c',
        language: 'c',
        sources: [
          { path: 'main.c', chainRoot: ROOT.owner },
          { path: 'add.c', chainRoot: ROOT.addC },
          { path: 'add.h', chainRoot: ROOT.addH },
        ],
      },
      ownerTabId: 'owner',
    });
  });

  it('records a file without a chain root by its name alone, with no chainRoot key', async () => {
    const { controller, records } = setup();
    const t = target();
    delete t.program.entryChainRoot;
    t.program.files.push({ path: 'null-root.c', code: '', tabId: 'tab-null', chainRoot: null as unknown as string });
    delete t.program.files[1]!.chainRoot;

    await runWithStderr(controller, t);

    const sources = records[0]?.data?.sources ?? [];
    expect([sources, sources.map((source) => 'chainRoot' in source)]).toEqual([
      [{ path: 'main.c' }, { path: 'add.c', chainRoot: ROOT.addC }, { path: 'add.h' }, { path: 'null-root.c' }],
      [false, true, false, false],
    ]);
  });

  it('does not record the names of the files in the result event', async () => {
    const { controller, records } = setup();

    await runWithStderr(controller, target());

    expect(records.map(({ data }) => data?.phase === 'result' && 'sources' in data)).toEqual([false, false]);
  });

  it('clears the markers of the owner tab and of each chosen tab once, at the start of the run', async () => {
    const { controller, markerCalls } = setup();
    const t = target();
    t.program.files.push(
      { path: 'more.c', code: '', tabId: 'tab-add-c' },
      { path: 'self.c', code: '', tabId: 'owner' },
      { path: 'untabbed.h', code: '' }
    );

    await runWithStderr(controller, t);

    expect(markerCalls.filter(([kind]) => kind === 'clear')).toEqual([
      ['clear', 'owner'],
      ['clear', 'tab-add-c'],
      ['clear', 'tab-add-h'],
    ]);
  });

  it('shows each diagnostic on the tab of its file, once per tab in the order the tabs first appear', async () => {
    const { controller, markerCalls } = setup();
    fake.diagnostics = [
      diagnostic('add.c', 2),
      diagnostic('main.c', 3),
      diagnostic('add.h', 1),
      diagnostic('add.c', 5),
      diagnostic(undefined, 7),
    ];

    await runWithStderr(controller, target());

    expect(markerCalls.filter(([kind]) => kind === 'show')).toEqual([
      ['show', 'tab-add-c', [diagnostic('add.c', 2), diagnostic('add.c', 5)]],
      ['show', 'owner', [diagnostic('main.c', 3), diagnostic(undefined, 7)]],
      ['show', 'tab-add-h', [diagnostic('add.h', 1)]],
    ]);
  });

  it('drops the diagnostics of files that have no tab in the run, such as an input header or a file without a tab', async () => {
    const { controller, markerCalls } = setup();
    const t = target();
    t.program.files.push({ path: 'untabbed.c', code: '' });
    fake.diagnostics = [diagnostic('lines.h', 1), diagnostic('untabbed.c', 2), diagnostic('stdio.h', 3)];

    await runWithStderr(controller, t);

    expect(markerCalls.filter(([kind]) => kind === 'show')).toEqual([]);
  });

  it('tells the terminal that C++ does not take a program of several sources and runs the file alone', async () => {
    const { controller, written } = setup();

    const running = controller.run(target('cpp'));
    await flush();

    expect(written).toContain('$ Program sources are not supported for C++; running main.cpp alone\n');
    fake.runs[0]?.resolve(done);
    await running;
  });

  it('neither passes the program to C++ nor records its sources', async () => {
    const { controller, records } = setup();

    await runWithStderr(controller, target('cpp'));

    expect([fake.runs[0]?.options, records[0]?.data]).toEqual([
      undefined,
      { phase: 'start', filename: 'main.cpp', language: 'cpp' },
    ]);
  });

  it('clears only the owner tab of a C++ run that was handed a program it does not take', async () => {
    const { controller, markerCalls } = setup();

    await runWithStderr(controller, target('cpp'));

    expect(markerCalls).toEqual([['clear', 'owner']]);
  });
});

describe('diagnostics of a run without a program (#713)', () => {
  const single = { language: 'c', filename: 'calc.c', code: 'x', ownerTabId: 'owner' };

  it('shows on the owner tab only the diagnostics of main.c, main.cpp and those without a file', async () => {
    const { controller, markerCalls } = setup();
    fake.diagnostics = [
      diagnostic('main.c', 1),
      diagnostic('lines.h', 2),
      diagnostic(undefined, 3),
      diagnostic('main.cpp', 4),
      diagnostic('calc.c', 5),
    ];

    const running = controller.run(single);
    await flush();
    fake.runs[0]?.callbacks.onStderr('diagnostics');
    fake.runs[0]?.resolve(done);
    await running;

    expect(markerCalls).toEqual([
      ['clear', 'owner'],
      ['show', 'owner', [diagnostic('main.c', 1), diagnostic(undefined, 3), diagnostic('main.cpp', 4)]],
    ]);
  });

  it('writes no sources line and records no sources', async () => {
    const { controller, written, records } = setup();

    const running = controller.run(single);
    await flush();
    const lines = [...written];
    fake.runs[0]?.resolve(done);
    await running;

    expect([lines.some((line) => line.includes('ources')), records[0]?.data]).toEqual([
      false,
      { phase: 'start', filename: 'calc.c', language: 'c' },
    ]);
  });
});
