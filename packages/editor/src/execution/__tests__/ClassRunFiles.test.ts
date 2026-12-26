// @vitest-environment happy-dom
/**
 * 授業・課題の教材を実行に渡し、生成物をタブごとに持つ (ADR-0715 / #1257)。
 *
 * 教材の中身は fake-indexeddb の上の本物の `ClassMaterialStore` に置き、問題と教材の対応は本物の `ClassProblemStore`
 * (localStorage) を通す。実行は本物の `CodeExecutionController` に main.ts と同じ配線でつなぎ、言語ランタイムだけを
 * 偽物 (テストが手で解決する) にする (`RunFiles.test.ts` と同じ)。
 */

import type { ExecutionOptions, ExecutionResult } from '@typedcode/code-runtime/executor-types';
import { sha256HexOfBytes } from '@typedcode/shared';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStorageNamespace } from '../../core/storageKeys.js';
import { workspaceNamespace } from '../../core/workspace.js';
import type { ClassMaterialRef } from '../../services/classMaterials.js';
import { ClassMaterialStore } from '../../services/ClassMaterialStore.js';
import { ClassProblemStore } from '../../services/ClassProblemStore.js';
import type { ClassRunTab } from '../ClassRunFiles.js';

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
// Monaco を読むので happy-dom でも import できない
vi.mock('@typedcode/code-runtime/typescript', () => ({ getTypeScriptExecutor: () => null }));

const { ClassRunFiles, prepareClassRun } = await import('../ClassRunFiles.js');
const { CodeExecutionController } = await import('@typedcode/code-runtime/execution');

const WORKSPACE = workspaceNamespace('class', 'week-5', 'take-home');
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

let factory: IDBFactory;

/** 教材を IndexedDB に置き、問題に対応させる (配布物を読み込んだ後の状態) */
async function distribute(problems: Record<string, Record<string, string>>): Promise<void> {
  const refs: ClassMaterialRef[] = [];
  const contents = [];
  for (const [problemId, files] of Object.entries(problems)) {
    for (const [path, text] of Object.entries(files)) {
      const bytes = encode(text);
      const sha256 = await sha256HexOfBytes(bytes);
      refs.push({ problemId, path, size: bytes.length, sha256 });
      contents.push({ sha256, bytes });
    }
  }
  await ClassMaterialStore.putAll(contents, { factory });
  expect(ClassProblemStore.replaceMaterials(Object.keys(problems), refs)).toBe(true);
}

function setup(tabs: ClassRunTab[]) {
  let activeId = tabs[0]?.id ?? null;
  const open = new Map(tabs.map((tab) => [tab.id, tab]));
  const files = new ClassRunFiles({
    materialsOfTab: (tab) => ClassProblemStore.materialsOfTab(tab),
    readMaterial: (sha256) => ClassMaterialStore.get(sha256, { factory }),
    getTab: (tabId) => open.get(tabId) ?? null,
    problemOfTab: (tab) => ClassProblemStore.problemOfTab(tab),
    getTabs: () => [...open.values()],
  });
  const recorded: { tabId: string | undefined; data: unknown }[] = [];
  const notified: unknown[] = [];
  /** タブの今のコード (main.ts のタブのモデルの中身)。既定は 'x' */
  const sources = new Map<string, string>();
  const sourceOf = (tabId: string | undefined) => (tabId ? (sources.get(tabId) ?? 'x') : 'x');
  const controller = new CodeExecutionController({ translate: (key) => key });
  controller.setCallbacks({
    // main.ts と同じ: run を始めたタブの今の中身を、run のソースとして控える (#1258)
    onRunStart: (ownerTabId) => files.beginRun(ownerTabId, sourceOf(ownerTabId)),
    onOutputFiles: (output, tabId) => files.receiveOutput(output, { tabId, tabName: tabId ? `${tabId}.c` : null }),
    onRecordEvent: (event, tabId) => recorded.push({ tabId, data: event.data }),
  });
  /** main.ts の runTab と同じ順: 教材を決めてから run を始める。始めなかったら false */
  const run = async (tabId: string): Promise<boolean> => {
    const tab = open.get(tabId)!;
    const prepared = await prepareClassRun(files, tab, (issues) => notified.push(issues));
    if (!prepared) return false;
    void controller.run({
      language: tab.language,
      filename: tab.filename,
      code: sourceOf(tab.id),
      ownerTabId: tab.id,
      inputFiles: prepared.inputFiles,
    });
    return true;
  };
  /** 最後の run を、ファイルを書いて終わらせる */
  const finish = async (written: Record<string, string>): Promise<void> => {
    fake.runs.at(-1)?.resolve({
      success: true,
      exitCode: 0,
      stdout: '',
      stderr: '',
      outputFiles: Object.entries(written).map(([path, text]) => ({ path, bytes: encode(text) })),
      outputIssues: [],
    });
    await flush();
  };
  const activate = (tabId: string) => {
    activeId = tabId;
    files.refresh();
  };
  const close = (tabId: string) => {
    open.delete(tabId);
    files.refresh();
  };
  const passed = (index = fake.runs.length - 1) =>
    fake.runs[index]?.options?.inputFiles?.map(({ path, bytes }) => [path, decode(bytes)]);
  const shownOutput = () =>
    (activeId ? files.outputOf(activeId) : null)?.files.map(({ path, bytes }) => [path, decode(bytes)]) ?? null;
  const edit = (tabId: string, source: string) => void sources.set(tabId, source);
  const exported = (tabId: string) => {
    const kept = files.exportedRunOf(tabId);
    return kept && { files: kept.files.map(({ path, bytes }) => [path, decode(bytes)]), source: kept.source };
  };
  return { files, run, finish, activate, close, passed, shownOutput, recorded, notified, open, edit, exported };
}

const tab = (id: string, problemId: string | null, language = 'c'): ClassRunTab => {
  if (problemId) ClassProblemStore.bindTab(id, problemId);
  return { id, filename: `${id}.c`, language };
};

beforeEach(() => {
  factory = new IDBFactory();
  localStorage.clear();
  setStorageNamespace(WORKSPACE);
  fake.runs = [];
});

afterEach(() => {
  setStorageNamespace('');
  localStorage.clear();
});

describe('the materials of a class run (ADR-0715)', () => {
  it('give each problem its own input.txt, and keep the generated files of each tab apart when tabs are switched', async () => {
    await distribute({ p1: { 'input.txt': '10\n20\n30\n' }, p2: { 'input.txt': '1\n2\n' } });
    const { run, finish, activate, passed, shownOutput } = setup([tab('t1', 'p1'), tab('t2', 'p2')]);

    expect(await run('t1')).toBe(true);
    expect(passed()).toEqual([['input.txt', '10\n20\n30\n']]);
    await finish({ 'output/result.txt': 'sum=60\n' });

    activate('t2');
    expect(shownOutput()).toBeNull();
    expect(await run('t2')).toBe(true);
    expect(passed()).toEqual([['input.txt', '1\n2\n']]);
    await finish({ 'output/result.txt': 'sum=3\n' });
    expect(shownOutput()).toEqual([['output/result.txt', 'sum=3\n']]);

    activate('t1');
    expect(shownOutput()).toEqual([['output/result.txt', 'sum=60\n']]);
  });

  it('give the next run the distributed content even when the bytes of the previous run were rewritten', async () => {
    await distribute({ p1: { 'input.txt': '10\n20\n30\n' } });
    const { files } = setup([tab('t1', 'p1')]);
    const first = await files.inputsFor(tab('t1', null));
    // 前の実行に渡した中身が書き換えられた (プログラムの書き込み・実行器の使い回し)
    if (first.kind === 'files') first.files[0]!.bytes.set(encode('99'));

    const next = await files.inputsFor(tab('t1', null));

    expect(next.kind === 'files' && next.files.map(({ path, bytes }) => [path, decode(bytes)])).toEqual([
      ['input.txt', '10\n20\n30\n'],
    ]);
  });

  it('reach a renamed tab, because the tab is bound to its problem by its id', async () => {
    await distribute({ p1: { 'input.txt': '10\n' } });
    const { run, passed, open } = setup([tab('t1', 'p1')]);
    open.set('t1', { ...open.get('t1')!, filename: 'mine.c' });

    await run('t1');

    expect(passed()).toEqual([['input.txt', '10\n']]);
  });

  it.each([
    ['cannot be read from IndexedDB', 'unreadable'],
    ['differs from the distributed content', 'sha256-mismatch'],
  ] as const)('stop the run before it starts and say why when a material %s', async (_case, reason) => {
    await distribute({ p1: { 'input.txt': '10\n' } });
    const [ref] = ClassProblemStore.materialsOf('p1');
    // 読めない: 中身の無い DB を読ませる。合わない: 同じ SHA-256 の行の中身を書き換える
    if (reason === 'unreadable') factory = new IDBFactory();
    else await ClassMaterialStore.putAll([{ sha256: ref!.sha256, bytes: encode('11\n') }], { factory });
    const { run, recorded, notified } = setup([tab('t1', 'p1')]);

    expect(await run('t1')).toBe(false);

    expect(fake.runs).toEqual([]);
    expect(recorded).toEqual([]);
    expect(notified).toEqual([[{ path: 'input.txt', reason }]]);
  });

  it('pass neither input files nor an output folder to a problem without materials, as before', async () => {
    await distribute({ p1: { 'input.txt': '10\n' } });
    const { run } = setup([tab('t1', 'p1'), tab('t2', 'p2')]);

    await run('t2');

    expect(fake.runs[0]?.options).toBeUndefined();
  });

  it('pass nothing to a tab whose language cannot read files', async () => {
    await distribute({ p1: { 'input.txt': '10\n' } });
    const python = tab('t1', 'p1', 'python');
    const { files } = setup([python]);

    expect(files.problems()[0]?.materials).toHaveLength(1);
    expect(await files.inputsFor(python)).toEqual({ kind: 'none' });
  });

  it('record the same events as a run without materials, with no name or content of the files', async () => {
    await distribute({ p1: { 'input.txt': '10\n20\n30\n' } });
    const { run, finish, recorded } = setup([tab('t1', 'p1'), tab('t2', 'p2')]);

    await run('t1');
    await finish({ 'output/result.txt': 'sum=60\n' });
    await run('t2');
    await finish({});

    const [withMaterials, without] = [
      recorded.filter((r) => r.tabId === 't1'),
      recorded.filter((r) => r.tabId === 't2'),
    ];
    const shape = (events: typeof recorded) =>
      events.map(({ data }) => {
        const { elapsedMs: _elapsed, filename: _filename, ...rest } = data as Record<string, unknown>;
        return rest;
      });
    expect(shape(withMaterials)).toEqual(shape(without));
    expect(JSON.stringify(withMaterials)).not.toMatch(/input\.txt|result\.txt|10\\n20|sum=60/);
  });
});

describe('the generated files of a class run (ADR-0715)', () => {
  it('are dropped when the next run of the same tab starts', async () => {
    await distribute({ p1: { 'input.txt': '10\n' } });
    const { run, finish, shownOutput } = setup([tab('t1', 'p1')]);
    await run('t1');
    await finish({ 'output/a': 'a' });

    await run('t1');

    expect(shownOutput()).toBeNull();
  });

  it('are not passed to the next run, which starts from the distributed materials only (#1306)', async () => {
    await distribute({ p1: { 'input.txt': '10\n' } });
    const { run, finish, passed, shownOutput } = setup([tab('t1', 'p1')]);
    await run('t1');
    await finish({ 'result.txt': '1', 'input.txt': '99', 'output/a': 'a' });
    expect(shownOutput()).toEqual([
      ['result.txt', '1'],
      ['input.txt', '99'],
      ['output/a', 'a'],
    ]);

    await run('t1');

    expect(passed()).toEqual([['input.txt', '10\n']]);
  });

  it('are dropped when the materials of the problem are replaced by a revision, and kept when they are not', async () => {
    await distribute({ p1: { 'input.txt': '10\n' }, p2: { 'input.txt': '1\n' } });
    const { files, run, finish, activate, shownOutput } = setup([tab('t1', 'p1'), tab('t2', 'p2')]);
    await run('t1');
    await finish({ 'output/a': 'a' });
    activate('t2');
    await run('t2');
    await finish({ 'output/b': 'b' });

    await distribute({ p1: { 'input.txt': '10\n20\n' } });
    files.refresh();

    expect(shownOutput()).toEqual([['output/b', 'b']]);
    activate('t1');
    expect(shownOutput()).toBeNull();
  });

  it('are dropped with the tab that is closed', async () => {
    await distribute({ p1: { 'input.txt': '10\n' } });
    const { files, run, finish, close } = setup([tab('t1', 'p1')]);
    await run('t1');
    await finish({ 'output/a': 'a' });

    close('t1');

    expect((files as unknown as { outputs: Map<string, unknown> }).outputs.size).toBe(0);
  });
});

describe('the generated files of a class run for the export (#1258)', () => {
  it('come with the source the run started with, even when the tab is edited after the run', async () => {
    await distribute({ p1: { 'input.txt': '10\n' } });
    const { run, finish, edit, exported } = setup([tab('t1', 'p1')]);
    edit('t1', 'v1');
    await run('t1');
    edit('t1', 'v2');
    await finish({ 'output/result.txt': 'sum=10\n' });

    expect(exported('t1')).toEqual({ files: [['output/result.txt', 'sum=10\n']], source: 'v1' });
  });

  it('are kept for every tab, not only the active one', async () => {
    await distribute({ p1: { 'input.txt': '10\n' }, p2: { 'input.txt': '1\n' } });
    const { run, finish, activate, exported } = setup([tab('t1', 'p1'), tab('t2', 'p2')]);
    await run('t1');
    await finish({ 'output/a': 'a' });
    activate('t2');

    expect(exported('t1')?.files).toEqual([['output/a', 'a']]);
    expect(exported('t2')).toBeNull();
  });

  it('are nothing to export once the next run of the tab starts', async () => {
    await distribute({ p1: { 'input.txt': '10\n' } });
    const { run, finish, exported } = setup([tab('t1', 'p1')]);
    await run('t1');
    await finish({ 'output/a': 'a' });

    await run('t1');

    expect(exported('t1')).toBeNull();
  });
});

describe('the files shown in the explorer (#1395)', () => {
  it('are the materials of each problem with an open tab, once per problem and in the order of the tabs', async () => {
    await distribute({ p1: { 'input.txt': '1' }, p2: { 'input.txt': '22', 'b.txt': '' }, p3: { c: '' } });
    const { files, close } = setup([tab('t2', 'p2'), tab('t1', 'p1'), tab('t2b', 'p2'), tab('memo', null)]);
    const shown = () => files.problems().map(({ problemId, materials }) => [problemId, materials.map((m) => m.path)]);

    expect(shown()).toEqual([
      ['p2', ['input.txt', 'b.txt']],
      ['p1', ['input.txt']],
    ]);
    expect(['t2b', 'memo', 'gone'].map((id) => files.problemIdOf(id))).toEqual(['p2', null, null]);
    close('t1');
    expect(shown().map(([id]) => id)).toEqual(['p2']);
  });

  it('are read from the problem that was asked for, even when another one has the same name', async () => {
    await distribute({ p1: { 'input.txt': '10\n' }, p2: { 'input.txt': '1\n' } });
    const { files } = setup([tab('t1', 'p1'), tab('t2', 'p2')]);
    const read = async (problemId: string, path: string) => {
      const result = await files.readMaterial(problemId, path);
      return 'bytes' in result ? decode(result.bytes) : result.reason;
    };

    expect(await read('p1', 'input.txt')).toBe('10\n');
    expect(await read('p2', 'input.txt')).toBe('1\n');
    expect(await read('p2', 'other.txt')).toBe('unreadable');
  });
});
