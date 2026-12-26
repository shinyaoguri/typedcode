/**
 * 入力ファイルと生成物の置き場 (#705)。
 *
 * 名前・大きさの規則そのものは shared の `inputFiles.test.ts` が見る。ここでは、断ったときに一覧が変わらない
 * こと、読む前に断ること、実行が書いたファイルが次の実行に渡ること (#1306) を見る。最後の節は、本物の `CodeExecutionController` に
 * main.ts と同じ配線でつなぎ、言語ランタイムだけを偽物 (テストが手で解決する) にする。
 */

import type { ExecutionOptions, ExecutionResult } from '@typedcode/code-runtime/executor-types';
import { MAX_EXECUTION_FILE_BYTES, MAX_EXECUTION_TOTAL_BYTES, MAX_INPUT_FILES } from '@typedcode/code-runtime/files';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InputFileSource } from '../RunFiles.js';

interface PendingRun {
  options: ExecutionOptions | undefined;
  resolve: (result: ExecutionResult) => void;
}
const fake = vi.hoisted(() => ({ runs: [] as PendingRun[] }));

vi.mock('@typedcode/code-runtime/c/lazy', () => ({
  getLazyCExecutor: () => ({
    config: { id: 'c', name: 'C' },
    isInitialized: true,
    run: (_code: string, _callbacks: unknown, options?: ExecutionOptions) =>
      new Promise<ExecutionResult>((resolve) => fake.runs.push({ options, resolve })),
    parseErrors: () => [],
    abort: () => {},
  }),
  getLazyCppExecutor: () => null,
}));
// Monaco を読むので node 環境では import できない
vi.mock('@typedcode/code-runtime/typescript', () => ({ getTypeScriptExecutor: () => null }));

const { RunFiles, runOutputMessage } = await import('../RunFiles.js');
const { CodeExecutionController, EXECUTABLE_LANGUAGES } = await import('@typedcode/code-runtime/execution');

const source = (name: string, content = 'x'): InputFileSource => new File([content], name);

/** 大きさだけを名乗るファイル。中身を読んだら呼び出しが残る */
function claimed(name: string, size: number) {
  return { name, size, arrayBuffer: vi.fn(async () => new ArrayBuffer(size)) };
}

const textOf = (files: readonly { path: string; bytes: Uint8Array }[]) =>
  files.map(({ path, bytes }) => [path, new TextDecoder().decode(bytes)]);

async function withInputs(...names: string[]) {
  const files = new RunFiles();
  expect(await files.addInputs(names.map((name) => source(name, name)))).toEqual([]);
  return files;
}

describe('adding and removing input files (#705)', () => {
  it('keeps the selected files with their bytes in the order they were added', async () => {
    const files = await withInputs('b.txt');

    expect(await files.addInputs([source('a.txt', '10\r\n'), source('empty', '')])).toEqual([]);

    expect(textOf(files.inputs)).toEqual([
      ['b.txt', 'b.txt'],
      ['a.txt', '10\r\n'],
      ['empty', ''],
    ]);
  });

  it('shows and passes the name in the composed form even when the file system hands over the decomposed one', async () => {
    const files = await withInputs('データ.txt'.normalize('NFD'));

    expect(files.inputs[0]?.path).toBe('データ.txt'.normalize('NFC'));
  });

  it('removes only the named file', async () => {
    const files = await withInputs('a', 'b', 'c');

    files.remove('b');

    expect(files.inputs.map(({ path }) => path)).toEqual(['a', 'c']);
  });

  it('adds none of the selected files and keeps the list when one of them is refused', async () => {
    const files = await withInputs('kept.txt');

    const issues = await files.addInputs([source('fine.txt'), source('main.c'), source('KEPT.txt')]);

    expect(issues).toEqual([
      { code: 'reserved-name', path: 'main.c' },
      { code: 'duplicate-path', path: 'KEPT.txt' },
    ]);
    expect(textOf(files.inputs)).toEqual([['kept.txt', 'kept.txt']]);
  });

  it('refuses a file over the size limit without reading it', async () => {
    const files = new RunFiles();
    const big = claimed('big.bin', MAX_EXECUTION_FILE_BYTES + 1);

    expect(await files.addInputs([big])).toEqual([{ code: 'file-too-large', path: 'big.bin' }]);
    expect(big.arrayBuffer).not.toHaveBeenCalled();
  });

  it('counts the files already in the list against the total size and the number of files', async () => {
    const files = new RunFiles();
    const half = MAX_EXECUTION_TOTAL_BYTES / 2;
    expect(await files.addInputs([claimed('a', half), claimed('b', half)])).toEqual([]);

    expect(await files.addInputs([source('one-byte')])).toEqual([{ code: 'total-too-large' }]);

    const many = await withInputs(...Array.from({ length: MAX_INPUT_FILES }, (_, i) => `f${i}`));
    expect(await many.addInputs([source('one-more', '')])).toEqual([{ code: 'too-many-files' }]);
    expect(many.inputs).toHaveLength(MAX_INPUT_FILES);
  });

  it('reports a file the browser could not read and adds nothing', async () => {
    const files = await withInputs('kept.txt');
    const gone: InputFileSource = {
      name: 'gone.txt',
      size: 3,
      arrayBuffer: () => Promise.reject(new DOMException('moved', 'NotReadableError')),
    };

    expect(await files.addInputs([source('fine.txt'), gone])).toEqual([{ code: 'read-failed', path: 'gone.txt' }]);
    expect(files.inputs.map(({ path }) => path)).toEqual(['kept.txt']);
  });

  it('refuses a name that another selection added while the file was being read', async () => {
    const files = new RunFiles();

    const [first, second] = await Promise.all([
      files.addInputs([source('same.txt', 'first')]),
      files.addInputs([source('same.txt', 'second')]),
    ]);

    expect([first, second]).toEqual([[], [{ code: 'duplicate-path', path: 'same.txt' }]]);
    expect(textOf(files.inputs)).toEqual([['same.txt', 'first']]);
  });

  it('notifies a listener of every change until it unsubscribes', async () => {
    const files = new RunFiles();
    const listener = vi.fn();
    const unsubscribe = files.subscribe(listener);

    await files.addInputs([source('a')]);
    files.beginRun();
    files.receiveOutput({ files: [], issues: [], removedInputs: [] }, { tabId: undefined, tabName: null });
    files.remove('a');
    expect(listener).toHaveBeenCalledTimes(4);

    unsubscribe();
    files.beginRun();
    expect(listener).toHaveBeenCalledTimes(4);
  });
});

describe('the input files of a run (#705)', () => {
  it('are given only to C, C++ and p5.js sketches', async () => {
    const files = await withInputs('input.txt');

    expect(EXECUTABLE_LANGUAGES.filter((language) => files.inputFilesFor(language) !== undefined)).toEqual([
      'c',
      'cpp',
      'p5js',
    ]);
  });

  it('are an empty list, not nothing, when there are none, because it asks for the generated files', () => {
    expect(new RunFiles().inputFilesFor('c')).toEqual([]);
  });
});

describe('the files written by a run (#705 / #1306)', () => {
  const file = (path: string, content = path) => ({ path, bytes: new TextEncoder().encode(content) });
  const ran = (outputFiles: ReturnType<typeof file>[], more: Partial<ExecutionResult> = {}): ExecutionResult => ({
    success: true,
    exitCode: 0,
    stdout: '',
    stderr: '',
    outputFiles,
    outputIssues: [],
    removedInputs: [],
    ...more,
  });
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

  function connect() {
    const files = new RunFiles();
    const controller = new CodeExecutionController({ translate: (key) => key });
    controller.setCallbacks({
      onRunStart: () => files.beginRun(),
      onOutputFiles: (output, tabId) => files.receiveOutput(output, { tabId, tabName: `${tabId}.c` }),
    });
    const start = (ownerTabId: string) =>
      controller.run({
        language: 'c',
        filename: 'a',
        code: 'x',
        ownerTabId,
        inputFiles: files.inputFilesFor('c'),
      });
    /** 実行を始めて終わらせ、その実行が受け取ったファイルを返す */
    const run = async (result: ExecutionResult, ownerTabId = 'tab-1') => {
      const running = start(ownerTabId);
      const { options, resolve } = fake.runs.at(-1)!;
      resolve(result);
      await running;
      return textOf(options!.inputFiles!);
    };
    const written = () => textOf(files.written);
    return { files, controller, start, run, written };
  }

  beforeEach(() => {
    fake.runs = [];
  });

  it('come with the tab that started the run', async () => {
    const { files, run } = connect();

    await run(ran([file('result.txt')]));
    await run(ran([file('other.txt')]), 'tab-2');

    expect(files.written.map(({ path, ownerTabName }) => [path, ownerTabName])).toEqual([
      ['result.txt', 'tab-1.c'],
      ['other.txt', 'tab-2.c'],
    ]);
  });

  it('stay in the list and are passed to the next run, whichever tab starts it', async () => {
    const { files, run } = connect();
    await files.addInputs([source('input.txt', '10')]);
    await run(ran([file('result.txt', '1'), file('output/r.txt', '2')]));

    expect(await run(ran([]), 'tab-2')).toEqual([
      ['input.txt', '10'],
      ['result.txt', '1'],
      ['output/r.txt', '2'],
    ]);
    expect(files.written.map(({ path }) => path)).toEqual(['result.txt', 'output/r.txt']);
  });

  it('take the place of an input or an earlier file that the program wrote over', async () => {
    const { files, run } = connect();
    await files.addInputs([source('input.txt', 'before'), source('kept.txt', 'k')]);
    await run(ran([file('result.txt', '1')]));
    await run(ran([file('input.txt', 'after'), file('result.txt', '2')]));

    expect(await run(ran([]))).toEqual([
      ['kept.txt', 'k'],
      ['input.txt', 'after'],
      ['result.txt', '2'],
    ]);
    expect(files.inputs.map(({ path }) => path)).toEqual(['kept.txt']);
  });

  it('are gone for the next run when the program or the user removed them', async () => {
    const { files, run } = connect();
    await files.addInputs([source('input.txt')]);
    await run(ran([file('a'), file('b'), file('c')]));
    await run(ran([], { removedInputs: ['a', 'input.txt'] }));
    files.remove('b');

    expect(await run(ran([]))).toEqual([['c', 'c']]);
  });

  it('of a stopped run are not kept, even if it finishes late, and the earlier ones stay as they were', async () => {
    const { controller, start, run, written } = connect();
    await run(ran([file('r', 'first')]));
    const stopped = start('tab-1');
    controller.abort();
    await run(ran([file('new')]));

    fake.runs[1]?.resolve(ran([file('r', 'stopped'), file('late')]));
    await stopped;
    await flush();

    expect(written()).toEqual([
      ['r', 'first'],
      ['new', 'new'],
    ]);
  });

  it('that do not fit the limits stay in the list with the reason, and are not passed until there is room', async () => {
    const { files, run } = connect();
    await files.addInputs(Array.from({ length: MAX_INPUT_FILES - 1 }, (_, i) => source(`f${i}`)));
    await run(ran([file('fits'), file('over')]));

    expect(files.written.map(({ path }) => path)).toEqual(['fits', 'over']);
    expect(files.notCarried).toEqual([{ code: 'too-many-files', path: 'over' }]);
    expect((await run(ran([]))).map(([path]) => path)).not.toContain('over');

    files.remove('f0');
    expect(files.notCarried).toEqual([]);
    expect((await run(ran([]))).map(([path]) => path)).toContain('over');
  });

  it('are not passed when their total size or their name is refused, so that the next run still starts', async () => {
    const { files, run } = connect();
    const half = { path: 'half', bytes: new Uint8Array(MAX_EXECUTION_TOTAL_BYTES / 2) };
    await run(ran([half, { ...half, path: 'other-half' }, file('one-byte', '1'), file('empty', ''), file('MAIN.c')]));

    expect(files.notCarried).toEqual([
      { code: 'total-too-large', path: 'one-byte' },
      { code: 'reserved-name', path: 'MAIN.c' },
    ]);
    expect(files.inputFilesFor('c')?.map(({ path }) => path)).toEqual(['half', 'other-half', 'empty']);
  });

  it('refuse a new input of the same name, and leave the reasons of the last run until the next one starts', async () => {
    const { files, run, start } = connect();
    await run(ran([file('result.txt')], { outputIssues: [{ code: 'too-many-files' }] }));

    expect(await files.addInputs([source('result.txt')])).toEqual([{ code: 'duplicate-path', path: 'result.txt' }]);
    expect(files.outputIssues).toEqual([{ code: 'too-many-files' }]);
    void start('tab-1');
    expect(files.outputIssues).toEqual([]);
  });
});

describe('the terminal line about generated files (#705)', () => {
  it('appears for files or for failures to retrieve them, and for nothing else', () => {
    const file = { path: 'output/a\u001b[31m', bytes: new Uint8Array() };
    const issue = { code: 'unreadable', path: 'output/link' } as const;

    expect(runOutputMessage({ files: [], issues: [], removedInputs: [] })).toBeNull();
    expect(runOutputMessage({ files: [file, file, file], issues: [], removedInputs: [] })).toContain('3');
    expect(runOutputMessage({ files: [], issues: [issue, issue], removedInputs: [] })).toContain('2');
    expect(runOutputMessage({ files: [file], issues: [issue], removedInputs: [] })).not.toContain('\u001b');
  });
});
