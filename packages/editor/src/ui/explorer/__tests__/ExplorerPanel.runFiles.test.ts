// @vitest-environment happy-dom
/** エクスプローラーに並ぶ、実行で使うファイル (#1395): 自由利用の入力と生成物 (#705)、授業の教材 (ADR-0715) */

import { OUTPUT_FILE_ISSUE_CODES } from '@typedcode/code-runtime/files';
import { sha256HexOfBytes } from '@typedcode/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClassRunFiles } from '../../../execution/ClassRunFiles.js';
import { RunFiles } from '../../../execution/RunFiles.js';
import { t } from '../../../i18n/index.js';
import type { StoredClassMaterial } from '../../../services/ClassProblemStore.js';
import { ExplorerPanel } from '../ExplorerPanel.js';
import type { SourceEntry } from '../explorerNodes.js';
import { formatBytes, visibleFileName } from '../fileDisplay.js';
import { EXPLORER_HTML, items, panel, region } from './explorerDom.js';

const encode = (text: string) => new TextEncoder().encode(text);
const file = (path: string, content = 'x') => ({ path, bytes: encode(content) });
const source = (tabId: string, active = false, language = 'c'): SourceEntry => ({
  tabId,
  filename: `${tabId}.c`,
  language,
  open: true,
  active,
});

const download = vi.fn<(blob: Blob, filename: string) => void>();
let sources: SourceEntry[];

const buttons = (action: string) => [
  ...region('tree').querySelectorAll<HTMLButtonElement>(`[data-action="${action}"]`),
];
const paths = (kind: string) => items(kind).map(({ dataset }) => dataset.path);
const reasons = (role: string) => [...region(role).querySelectorAll('li')].map((li) => li.dataset.reason);
/** 一覧を「段の深さ・種類・名前」で読む */
const outline = () =>
  items().map((el) => [
    Number(el.getAttribute('aria-level')),
    el.dataset.folder ?? el.dataset.explorerItem,
    el.querySelector('.file-tree-label')?.textContent,
  ]);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const create = () =>
  ExplorerPanel.fromDocument({
    getSources: () => sources,
    onOpenSource: () => {},
    onDeleteSource: null,
    download,
    basePath: '/',
  })!;

beforeEach(() => {
  localStorage.clear();
  download.mockReset();
  sources = [source('t', true)];
  document.body.innerHTML = EXPLORER_HTML;
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('ExplorerPanel with the files of a casual run (#705)', () => {
  async function setup(inputNames: string[] = []) {
    const files = new RunFiles();
    await files.addInputs(inputNames.map((name) => new File([name], name)));
    const explorer = create();
    explorer.setRunFiles(files);
    return { files, explorer };
  }

  /** ファイル選択の結果を input に入れて change を起こす */
  async function pick(...selected: File[]) {
    Object.defineProperty(region('picker'), 'files', { value: selected, configurable: true });
    region('picker').dispatchEvent(new Event('change'));
    await settle();
  }

  it('lists the sources, the input folder, and the files programs wrote in the folders of their paths', async () => {
    const { files } = await setup(['in.txt']);
    files.receiveOutput(
      { files: [file('output/z'), file('output/sub/b'), file('r'), file('output/a')], issues: [], removedInputs: [] },
      { tabId: 't', tabName: 't.c' }
    );
    expect(outline()).toEqual([
      [1, 'source', 't.c'],
      [1, 'inputs', t('runFiles.inputsHeading')],
      [2, 'input', 'in.txt'],
      [1, 'output', 'r'],
      [1, 'output', 'output'],
      [2, 'output', 'a'],
      [2, 'output', 'z'],
      [2, 'output', 'sub'],
      [3, 'output', 'b'],
    ]);
    expect(items('output').map(({ dataset, title }) => [dataset.ownerTabId, title.includes('t.c')])).toEqual(
      Array(4).fill(['t', true])
    );

    // 次の実行が始まっても残り、行のボタンで 1 つずつ外せる (#1306)
    files.beginRun();
    expect(paths('output')).toEqual(['r', 'output/a', 'output/z', 'output/sub/b']);
    items('output')[1]!.querySelector<HTMLElement>('[data-action="remove"]')!.click();
    expect(paths('output')).toEqual(['r', 'output/z', 'output/sub/b']);
  });

  it('says why a file is not passed to the next run, and stops saying so once it fits (#1306)', async () => {
    const { files } = await setup();
    files.receiveOutput(
      { files: [file('main.C'), file('ok')], issues: [], removedInputs: [] },
      { tabId: 't', tabName: null }
    );
    expect([region('not-carried').hidden, reasons('not-carried')]).toEqual([false, ['reserved-name']]);
    expect(region('not-carried').textContent).not.toMatch(/runFiles\.|\$\{/);
    files.remove('main.C');
    expect(region('not-carried').hidden).toBe(true);
  });

  it('links to the help page only while a note or a reason is shown (#1621)', async () => {
    const { files } = await setup();
    const help = region('help');
    expect(help.hidden).toBe(true);
    expect(help.querySelector('a')?.getAttribute('href')).toBe('/help/#files');

    await pick(new File([''], 'main.c'));
    expect([reasons('error'), help.hidden]).toEqual([['reserved-name'], false]);

    await pick(new File(['1'], 'a.txt'));
    expect([region('error').hidden, region('storage').hidden, help.hidden]).toEqual([true, false, false]);
    files.remove('a.txt');
    expect(help.hidden).toBe(true);
  });

  it('adds the picked files and removes the one whose button is pressed', async () => {
    const { files } = await setup();
    const opened = vi.spyOn(region('picker'), 'click').mockImplementation(() => {});
    buttons('add')[0]!.click();
    expect(opened).toHaveBeenCalledTimes(1);

    await pick(new File(['10\n'], 'a.txt'), new File([''], 'b.txt'));
    expect(items('input').map(({ dataset }) => [dataset.path, dataset.size])).toEqual([
      ['a.txt', '3'],
      ['b.txt', '0'],
    ]);
    buttons('remove')[0]!.click();
    expect(paths('input')).toEqual(['b.txt']);
    expect(files.inputs.map(({ path }) => path)).toEqual(['b.txt']);
  });

  it('keeps the list and shows every reason when files are refused, until the next successful selection', async () => {
    await setup(['kept.txt']);
    await pick(new File([''], 'main.c'), new File([''], 'output'));
    expect(paths('input')).toEqual(['kept.txt']);
    expect([region('error').hidden, reasons('error')]).toEqual([false, ['reserved-name', 'output-conflict']]);
    expect([...region('error').querySelectorAll('li')].map((li) => li.dataset.path)).toEqual(['main.c', 'output']);

    await pick(new File([''], 'ok.txt'));
    expect([region('error').hidden, paths('input')]).toEqual([true, ['kept.txt', 'ok.txt']]);
  });

  it('adds the files dropped on the panel, and ignores a dropped text', async () => {
    await setup();
    const drop = async (type: string, dataTransfer: Partial<DataTransfer>) => {
      const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer });
      region('tree').dispatchEvent(event);
      await settle();
      return [event.defaultPrevented, event.dataTransfer.dropEffect];
    };
    const dragged = { types: ['Files'], files: [new File(['1'], 'd.txt')] as unknown as FileList };

    expect(await drop('dragover', dragged)).toEqual([true, 'copy']);
    expect(panel().dataset.dropTarget).toBe('true');
    expect(await drop('drop', dragged)).toEqual([true, 'copy']);
    expect([paths('input'), panel().dataset.dropTarget]).toEqual([['d.txt'], undefined]);
    const text = { types: ['text/plain'], files: [] as unknown as FileList };
    expect(await drop('drop', text)).toEqual([true, 'none']);
    expect(paths('input')).toEqual(['d.txt']);
  });

  it('downloads exactly the bytes of the pressed file under the last part of its path', async () => {
    const { files } = await setup();
    const whole = new Uint8Array([9, 1, 2, 3, 9]);
    files.receiveOutput(
      {
        files: [file('output/a'), { path: 'output/結果/b.bin', bytes: whole.subarray(1, 4) }],
        issues: [],
        removedInputs: [],
      },
      { tabId: 't', tabName: null }
    );
    buttons('download')[1]!.click();
    expect(download).toHaveBeenCalledTimes(1);
    const [blob, name] = download.mock.calls[0]!;
    expect(name).toBe('b.bin');
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3]);
  });

  it('explains every reason a generated file can be missing, apart from the list of files', async () => {
    const { files } = await setup();
    const warn = vi.spyOn(console, 'warn');
    files.receiveOutput(
      {
        files: [file('output/ok')],
        issues: OUTPUT_FILE_ISSUE_CODES.map((code) => ({ code, path: 'output/x' })),
        removedInputs: [],
      },
      { tabId: 't', tabName: null }
    );
    expect(paths('output')).toEqual(['output/ok']);
    expect(region('output-issues').hidden).toBe(false);
    expect(reasons('output-issues')).toEqual([...OUTPUT_FILE_ISSUE_CODES]);
    expect(region('output-issues').textContent).not.toMatch(/runFiles\.|\$\{/);
    expect(warn).not.toHaveBeenCalled();
  });

  it('says that the language does not use the files only while there are input files', async () => {
    const { files, explorer } = await setup(['a']);
    const state = () => [panel().dataset.runFilesSupported, region('unsupported').hidden];
    expect(state()).toEqual(['true', true]);
    sources = [source('t', true, 'python')];
    explorer.refresh();
    expect(state()).toEqual(['false', false]);
    files.remove('a');
    expect(state()).toEqual(['false', true]);
  });

  it('shows a file name as text, with invisible characters spelled out', async () => {
    const { files } = await setup(['<img src=x>']);
    files.receiveOutput(
      {
        files: [file('output/a\u202etxt.exe')],
        issues: [{ code: 'unsafe-name', path: 'output/\u001b' }],
        removedInputs: [],
      },
      { tabId: 't', tabName: '<b>.c' }
    );
    expect(panel().querySelector('img[src="x"], .file-tree-row b')).toBeNull();
    expect(items('input')[0]!.textContent).toContain('<img src=x>');
    expect(items('output')[0]!.textContent).toContain('a\\u{202e}txt.exe');
    expect(region('output-issues').textContent).toContain('output/\\u{1b}');
    expect(buttons('download')[0]!.getAttribute('aria-label')).not.toContain('\u202e');
  });

  it('tells where the files are kept only while there are any', async () => {
    const { files } = await setup();
    expect(region('storage').hidden).toBe(true);
    files.receiveOutput({ files: [file('output/a')], issues: [], removedInputs: [] }, { tabId: 't', tabName: null });
    expect(region('storage').hidden).toBe(false);
  });
});

describe('ExplorerPanel with distributed materials (ADR-0715)', () => {
  /** 問題ごとの教材と、IndexedDB の代役 (SHA-256 で引く表)。タブ `<問題>-main` がその問題のソース */
  async function setup(problems: Record<string, Record<string, string>>, stored = problems) {
    const refs = new Map<string, StoredClassMaterial[]>();
    const contents = new Map<string, Uint8Array>();
    for (const [problemId, materials] of Object.entries(problems)) {
      const own: StoredClassMaterial[] = [];
      for (const [path, text] of Object.entries(materials)) {
        const sha256 = await sha256HexOfBytes(encode(text));
        own.push({ path, size: encode(text).length, sha256 });
        contents.set(sha256, encode(stored[problemId]![path]!));
      }
      refs.set(problemId, own);
    }
    const problemOf = (tabId: string) => (tabId.endsWith('-main') ? tabId.replace('-main', '') : null);
    sources = [...Object.keys(problems).map((id, i) => source(`${id}-main`, i === 0)), source('memo')];
    const tabs = sources.map(({ tabId, filename, language }) => ({ id: tabId, filename, language }));
    const files = new ClassRunFiles({
      problemOfTab: ({ id }) => problemOf(id),
      materialsOfTab: ({ id }) => refs.get(problemOf(id) ?? '') ?? [],
      readMaterial: async (sha256) => contents.get(sha256) ?? null,
      getTab: (id) => tabs.find((tab) => tab.id === id) ?? null,
      getTabs: () => tabs,
    });
    const explorer = create();
    explorer.setRunFiles(files);
    return { files, explorer };
  }

  it('puts the source, the materials and the output of each problem in its folder, without a way to change them', async () => {
    const { files } = await setup({ p1: { 'input.txt': '10\n' }, p2: { 'data/b.csv': 'x' } });
    files.beginRun('p2-main', '');
    files.receiveOutput(
      { files: [file('b.csv'), file('output/r')], issues: [], removedInputs: [] },
      { tabId: 'p2-main', tabName: 'p2.c' }
    );

    expect(outline()).toEqual([
      [1, 'problem', 'p1'],
      [2, 'source', 'p1-main.c'],
      [2, 'material', 'input.txt'],
      [1, 'problem', 'p2'],
      [2, 'source', 'p2-main.c'],
      [2, 'material', 'data/b.csv'],
      [2, 'output', 'b.csv'],
      [2, 'output', 'output'],
      [3, 'output', 'r'],
      [1, 'source', 'memo.c'],
    ]);
    // どのタブの実行かは、いちばん上の行に見える
    const top = [items('output')[0]!, panel().querySelector('[data-folder="output"]')!];
    expect(top.map(({ textContent }) => textContent?.includes('p2.c'))).toEqual([true, true]);
    expect(items('material').map(({ dataset }) => [dataset.problemId, dataset.size])).toEqual([
      ['p1', '3'],
      ['p2', '1'],
    ]);
    expect([panel().dataset.runFilesInputs, buttons('add'), buttons('remove')]).toEqual(['materials', [], []]);
  });

  it('downloads the material of the pressed problem when two problems have the same name', async () => {
    await setup({ p1: { 'input.txt': 'one' }, p2: { 'input.txt': 'two' } });
    buttons('download')[1]!.click();
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1));
    const [blob, name] = download.mock.calls[0]!;
    expect([name, await blob.text()]).toEqual(['input.txt', 'two']);
  });

  it('refuses to download a material whose content differs from the distributed one, and says why', async () => {
    await setup({ p1: { 'input.txt': '10\n' } }, { p1: { 'input.txt': '99\n' } });
    buttons('download')[0]!.click();
    await vi.waitFor(() => expect(region('error').hidden).toBe(false));
    expect(reasons('error')).toEqual(['sha256-mismatch']);
    expect(download).not.toHaveBeenCalled();
  });

  it('shows why files were not retrieved only for the active tab', async () => {
    const { files, explorer } = await setup({ p1: { a: '' }, p2: { a: '' } });
    files.beginRun('p1-main', '');
    files.receiveOutput(
      { files: [], issues: [{ code: 'too-many-files' }], removedInputs: [] },
      { tabId: 'p1-main', tabName: null }
    );
    expect(reasons('output-issues')).toEqual(['too-many-files']);
    sources = sources.map((entry) => ({ ...entry, active: entry.tabId === 'p2-main' }));
    explorer.refresh();
    expect(region('output-issues').hidden).toBe(true);
  });

  it('lists only the sources, without folders and notes, when no problem has materials', async () => {
    await setup({ p1: {}, p2: {} });
    expect(outline().map(([level, kind]) => [level, kind])).toEqual(Array(3).fill([1, 'source']));
    expect(panel().querySelector<HTMLElement>('.explorer-notes')!.hidden).toBe(true);
  });

  it('does not take a dropped file', async () => {
    await setup({ p1: { a: '' } });
    const dataTransfer = { types: ['Files'], files: [new File(['1'], 'd.txt')], dropEffect: 'copy' };
    const event = Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer });
    region('tree').dispatchEvent(event);
    await settle();
    expect([event.defaultPrevented, dataTransfer.dropEffect]).toEqual([true, 'none']);
    expect([items('input'), region('error').hidden]).toEqual([[], true]);
  });
});

describe('display helpers (#705)', () => {
  it('formats the limits as whole MiB and small files in bytes', () => {
    expect([0, 1023, 1024, 100 * 1024 + 512, 1024 * 1024, 16 * 1024 * 1024].map(formatBytes)).toEqual([
      '0 B',
      '1023 B',
      '1 KiB',
      '100.5 KiB',
      '1 MiB',
      '16 MiB',
    ]);
  });

  it('leaves ordinary names, including Japanese and spaces, as they are', () => {
    expect(visibleFileName('output/結果 1.txt')).toBe('output/結果 1.txt');
  });
});
