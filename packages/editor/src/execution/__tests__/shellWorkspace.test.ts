// @vitest-environment happy-dom
/** ターミナルのコマンド行 (#1619) に見せる作業フォルダ */
import { describe, expect, it, vi } from 'vitest';
import type { ClassRunFiles, ClassRunInputs } from '../ClassRunFiles.js';
import type { ProgramSourceTab } from '../programSources.js';
import { RunFiles } from '../RunFiles.js';
import { ShellWorkspace } from '../shellWorkspace.js';

const bytes = (text: string) => new TextEncoder().encode(text);
const tab = (id: string, filename: string, code: string, language = 'c', root: string | null = `root-${id}`) =>
  ({
    id,
    filename,
    language,
    model: { getValue: () => code },
    typingProof: { getInitialEventChainHash: () => root },
  }) satisfies ProgramSourceTab;

const MAIN = tab('1', 'main', 'int main(){}');
const ADD = tab('2', 'add.c', 'int add(){}', 'c', null);
const written = (path: string) => ({ path, bytes: bytes(path) });

function workspace(
  active: ProgramSourceTab | null,
  options: { all?: ProgramSourceTab[]; runFiles?: RunFiles; classRunFiles?: Partial<ClassRunFiles> } = {}
) {
  const notifyUnavailable = vi.fn();
  const shell = new ShellWorkspace({
    getActiveTab: () => active,
    getAllTabs: () => options.all ?? [MAIN, ADD],
    showsAllTabs: options.runFiles !== undefined,
    runFiles: options.runFiles ?? null,
    classRunFiles: (options.classRunFiles as ClassRunFiles | undefined) ?? null,
    notifyUnavailable,
  });
  return { shell, notifyUnavailable };
}

describe('the line of the run button (#1628)', () => {
  const HEADER = tab('3', 'add.h', '');

  it('compiles the entry with the chosen sources, and passes the arguments', () => {
    const { shell } = workspace(MAIN, { runFiles: new RunFiles(), all: [MAIN, ADD, HEADER] });
    expect(shell.runLine(MAIN, [], [])).toBe(`gcc -Wall main.c -o main && ./main`);
    expect(shell.runLine(MAIN, [ADD, HEADER], ['a b'])).toBe(`gcc -Wall main.c add.c -o main && ./main 'a b'`);
  });

  it('gives no line when the same line would do something else', () => {
    const line = (all: ProgramSourceTab[], selected: ProgramSourceTab[] = [], args: string[] = []) =>
      workspace(MAIN, { runFiles: new RunFiles(), all }).shell.runLine(MAIN, selected, args);
    const hidden = tab('4', 'add', 'int other(){}');
    expect(line([MAIN, ADD, hidden], [ADD])).not.toBeNull();
    expect(line([MAIN, ADD, hidden], [hidden])).toBeNull();
    expect(line([MAIN], [], ['a\nb'])).toBeNull();
    expect(workspace(tab('5', 'a/b', '')).shell.runLine(tab('5', 'a/b', ''), [], [])).toBeNull();

    // 前の実行が main というファイルか、その名前のフォルダを作った
    for (const path of ['main', 'main/out.txt']) {
      const runFiles = new RunFiles();
      runFiles.receiveOutput({ files: [written(path)], issues: [], removedInputs: [] }, { tabId: '1', tabName: null });
      expect(workspace(MAIN, { runFiles }).shell.runLine(MAIN, [], [])).toBeNull();
    }
  });
});

it('opens the folder of the given tab, or of the shown one if that is gone', async () => {
  const { shell } = workspace(ADD);
  expect((await shell.open(MAIN.id))?.key).toBe(MAIN.id);
  expect((await shell.open('deleted'))?.key).toBe(ADD.id);
});

describe('free use', () => {
  it('shows every tab, the input files and what the last run wrote', async () => {
    const runFiles = new RunFiles();
    runFiles.receiveOutput(
      { files: [written('out.txt')], issues: [], removedInputs: [] },
      { tabId: '1', tabName: 'main.c' }
    );
    const { shell } = workspace(ADD, { runFiles });

    const folder = await shell.open();
    expect(folder).toMatchObject({
      activeTabId: '2',
      sources: [
        { path: 'add.c', filename: 'add.c', tabId: '2', code: 'int add(){}' },
        { path: 'main.c', filename: 'main', tabId: '1', code: 'int main(){}', chainRoot: 'root-1' },
      ],
    });
    expect(folder?.sources[0]).not.toHaveProperty('chainRoot');
    expect(folder?.files.map(({ path }) => path)).toEqual(['out.txt']);
    expect(folder?.inputFiles?.map(({ path }) => path)).toEqual(['out.txt']);
    expect(shell.names().names).toEqual(['add.c', 'main.c', 'out.txt']);
    expect(shell.names().key).toBe(folder?.key);

    expect(shell.remove('out.txt')).toBe(true);
    expect((await shell.open())?.files).toEqual([]);
  });

  it('uses the shown tab when two files have the same name, and never hides a tab behind an input file', async () => {
    const other = tab('3', 'main.c', 'other');
    const runFiles = new RunFiles();
    runFiles.receiveOutput({ files: [written('add.c')], issues: [], removedInputs: [] }, { tabId: '1', tabName: null });
    const { shell } = workspace(other, { all: [MAIN, ADD, other], runFiles });
    const folder = await shell.open();
    expect(folder?.sources.map(({ tabId }) => tabId)).toEqual(['3', '2']);
    expect(folder?.inputFiles).toEqual([]);
  });
});

describe('class and assignment', () => {
  const classFiles = (inputs: ClassRunInputs): Partial<ClassRunFiles> => ({
    inputsFor: async () => inputs,
    outputOf: () => ({ files: [written('input.txt'), written('out.txt')] }) as never,
    problemIdOf: () => 'p1',
    problems: () => [{ problemId: 'p1', materials: [{ path: 'input.txt', size: 1, sha256: '' }] }],
  });

  it('shows only the open tab, its materials and the files of its last run', async () => {
    const materials = [written('input.txt'), written('data.csv')];
    const { shell } = workspace(MAIN, { classRunFiles: classFiles({ kind: 'files', files: materials }) });
    const folder = await shell.open();
    expect(folder?.key).toBe('1');
    expect(folder?.sources.map(({ path }) => path)).toEqual(['main.c']);
    expect(folder?.files.map(({ path }) => path)).toEqual(['data.csv', 'input.txt', 'out.txt']);
    // 次の実行には、配布時の教材だけを渡す
    expect(folder?.inputFiles).toBe(materials);
    expect(shell.names()).toEqual({ key: '1', names: ['main.c', 'input.txt', 'input.txt', 'out.txt'] });
    expect(shell.remove('input.txt')).toBe(false);
  });

  it('gives no input files for a problem without materials', async () => {
    const { shell } = workspace(MAIN, { classRunFiles: classFiles({ kind: 'none' }) });
    expect((await shell.open())?.inputFiles).toBeUndefined();
    expect((await workspace(MAIN).shell.open())?.files).toEqual([]);
  });

  it('opens no folder and says why when a material cannot be read', async () => {
    const issues = [{ path: 'input.txt', reason: 'unreadable' as const }];
    const { shell, notifyUnavailable } = workspace(MAIN, {
      classRunFiles: classFiles({ kind: 'unavailable', issues }),
    });
    expect(await shell.open()).toBeNull();
    expect(notifyUnavailable).toHaveBeenCalledWith(issues);
  });
});

it('opens no folder without a tab', async () => {
  const { shell } = workspace(null);
  expect(await shell.open()).toBeNull();
  expect(shell.names().names).toEqual([]);
});
