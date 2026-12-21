// @vitest-environment happy-dom
import { OUTPUT_FILE_ISSUE_CODES } from '@typedcode/code-runtime/files';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256HexOfBytes } from '@typedcode/shared';
import { ClassRunFiles, type ClassRunTab } from '../../../execution/ClassRunFiles.js';
import { RunFiles } from '../../../execution/RunFiles.js';
import type { StoredClassMaterial } from '../../../services/ClassProblemStore.js';
import { RunFilesButton } from '../RunFilesButton.js';
import { formatBytes, visibleFileName } from '../RunFilesDialog.js';

const file = (path: string, content = 'x') => ({ path, bytes: new TextEncoder().encode(content) });

async function setup(inputNames: string[] = [], language: string | null = 'c') {
  document.body.innerHTML = `<button id="run-files-btn" hidden>
    <span data-role="input-count" hidden><span data-role="number">0</span></span>
    <span data-role="output-count" hidden><span data-role="number">0</span></span>
  </button>`;
  const button = document.getElementById('run-files-btn') as HTMLButtonElement;
  const files = new RunFiles();
  await files.addInputs(inputNames.map((name) => new File([name], name)));
  const download = vi.fn<(blob: Blob, filename: string) => void>();
  const control = new RunFilesButton(button, { files, getActiveLanguage: () => language, download });
  return { button, files, download, control };
}

const overlay = () => document.querySelector<HTMLElement>('[data-dialog="run-files"]')!;
const region = (role: string) => overlay().querySelector<HTMLElement>(`[data-role="${role}"]`)!;
const buttons = (action: string) => [...overlay().querySelectorAll<HTMLButtonElement>(`[data-action="${action}"]`)];
const paths = (role: string) => [...region(role).querySelectorAll('li')].map((li) => li.dataset.path);
const reasons = (role: string) => [...region(role).querySelectorAll('li')].map((li) => li.dataset.reason);

/** ファイル選択の結果を input に入れて change を起こす */
async function pick(...selected: File[]) {
  const picker = region('picker') as HTMLInputElement;
  Object.defineProperty(picker, 'files', { value: selected, configurable: true });
  picker.dispatchEvent(new Event('change'));
  await new Promise((resolve) => setTimeout(resolve, 0));
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('RunFilesButton (#705)', () => {
  it('becomes visible and counts the input and the generated files as they change', async () => {
    const { button, files } = await setup(['a', 'b']);
    const counts = () => [button.dataset.runFilesInputCount, button.dataset.runFilesOutputCount];
    expect(button.hidden).toBe(false);
    expect(counts()).toEqual(['2', '0']);

    files.receiveOutput({ files: [file('output/x')], issues: [] }, { tabId: 't', tabName: 'a.c' });
    files.removeInput('a');
    expect(counts()).toEqual(['1', '1']);
    expect(button.querySelector('[data-role="output-count"] [data-role="number"]')?.textContent).toBe('1');

    files.beginRun();
    expect(counts()).toEqual(['1', '0']);
    expect(button.querySelector<HTMLElement>('[data-role="output-count"]')?.hidden).toBe(true);
  });
});

describe('RunFilesDialog (#705)', () => {
  it('opens for any language and says when the language does not use the files', async () => {
    for (const [language, supported] of [
      ['cpp', true],
      ['python', false],
      [null, false],
    ] as const) {
      const { control } = await setup([], language);
      void control.open();
      expect([language, overlay().dataset.runFilesSupported]).toEqual([language, String(supported)]);
      expect(region('unsupported').hidden).toBe(supported);
    }
  });

  it('adds the picked files to the list and removes the one whose button is pressed', async () => {
    const { control, files } = await setup();
    void control.open();

    await pick(new File(['10\n'], 'a.txt'), new File([''], 'b.txt'));
    expect(paths('inputs')).toEqual(['a.txt', 'b.txt']);
    expect(region('inputs').querySelector('li')?.dataset.size).toBe('3');

    buttons('remove')[0]?.click();
    expect(paths('inputs')).toEqual(['b.txt']);
    expect(files.inputs.map(({ path }) => path)).toEqual(['b.txt']);
  });

  it('keeps the list and shows every reason when files are refused, until the next successful selection', async () => {
    const { control } = await setup(['kept.txt']);
    void control.open();

    await pick(new File([''], 'main.c'), new File([''], 'output'));
    expect(paths('inputs')).toEqual(['kept.txt']);
    expect([region('error').hidden, reasons('error'), paths('error')]).toEqual([
      false,
      ['reserved-name', 'output-conflict'],
      ['main.c', 'output'],
    ]);

    await pick(new File([''], 'ok.txt'));
    expect([region('error').hidden, reasons('error')]).toEqual([true, []]);
    expect(paths('inputs')).toEqual(['kept.txt', 'ok.txt']);
  });

  it('updates the generated files while it is open, with the tab of the run', async () => {
    const { control, files } = await setup();
    void control.open();
    expect(region('outputs-empty').hidden).toBe(false);

    files.receiveOutput(
      { files: [file('output/a'), file('output/sub/b')], issues: [] },
      { tabId: 'tab-1', tabName: 'Untitled-1.c' }
    );
    expect(paths('outputs')).toEqual(['output/a', 'output/sub/b']);
    expect(region('outputs').dataset.ownerTabId).toBe('tab-1');
    expect(region('outputs-owner').textContent).toContain('Untitled-1.c');

    files.beginRun();
    expect(paths('outputs')).toEqual([]);
    expect([region('outputs').dataset.ownerTabId, region('outputs-owner').hidden]).toEqual([undefined, true]);
  });

  it('downloads exactly the bytes of the pressed file under the last part of its path', async () => {
    const { control, files, download } = await setup();
    const whole = new Uint8Array([9, 1, 2, 3, 9]);
    files.receiveOutput(
      { files: [file('output/a'), { path: 'output/結果/b.bin', bytes: whole.subarray(1, 4) }], issues: [] },
      { tabId: 't', tabName: null }
    );
    void control.open();

    buttons('download')[1]?.click();

    expect(download).toHaveBeenCalledTimes(1);
    const [blob, name] = download.mock.calls[0]!;
    expect(name).toBe('b.bin');
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([1, 2, 3]);
  });

  it('explains every reason a generated file can be missing, apart from the list of files', async () => {
    const { control, files } = await setup();
    const warn = vi.spyOn(console, 'warn');
    files.receiveOutput(
      { files: [file('output/ok')], issues: OUTPUT_FILE_ISSUE_CODES.map((code) => ({ code, path: 'output/x' })) },
      { tabId: 't', tabName: null }
    );
    void control.open();

    expect(paths('outputs')).toEqual(['output/ok']);
    expect(region('output-issues').hidden).toBe(false);
    expect(reasons('output-issues')).toEqual([...OUTPUT_FILE_ISSUE_CODES]);
    expect(region('output-issues').textContent).not.toMatch(/runFiles\.|\$\{/);
    expect(warn).not.toHaveBeenCalled();
  });

  it('shows a file name as text, with invisible characters spelled out', async () => {
    const { control, files } = await setup(['<img src=x>']);
    files.receiveOutput(
      { files: [file('output/a‮txt.exe')], issues: [{ code: 'unsafe-name', path: 'output/\u001b' }] },
      { tabId: 't', tabName: '<b>.c' }
    );
    void control.open();

    expect(overlay().querySelector('li img, [data-role="outputs-owner"] b')).toBeNull();
    expect(region('inputs').textContent).toContain('<img src=x>');
    expect(region('outputs').textContent).toContain('output/a\\u{202e}txt.exe');
    expect(region('output-issues').textContent).toContain('output/\\u{1b}');
    expect(buttons('download')[0]?.getAttribute('aria-label')).not.toContain('‮');
  });

  it('moves the focus to the neighbouring button after a removal, and to the add button after the last one', async () => {
    const { control } = await setup(['a', 'b']);
    void control.open();
    expect(document.activeElement).toBe(buttons('add')[0]);

    buttons('remove')[1]?.focus();
    buttons('remove')[1]?.click();
    expect(document.activeElement).toBe(buttons('remove')[0]);

    buttons('remove')[0]?.click();
    expect(document.activeElement).toBe(buttons('add')[0]);
  });

  it('keeps the browser from opening a file dropped on the dialog', async () => {
    const { control, files } = await setup();
    void control.open();

    const prevented = ['dragover', 'drop'].map((type) => {
      const event = new Event(type, { bubbles: true, cancelable: true });
      region('inputs').dispatchEvent(event);
      return event.defaultPrevented;
    });

    expect(prevented).toEqual([true, true]);
    expect(files.inputs).toEqual([]);
  });

  it('stops following the files once it is closed', async () => {
    const { control, files } = await setup();
    const opened = control.open();
    const closedInputs = region('inputs');
    buttons('close')[0]?.click();
    await opened;

    await files.addInputs([new File([''], 'later.txt')]);

    expect(closedInputs.querySelectorAll('li')).toHaveLength(0);
    expect(document.querySelector('[data-dialog="run-files"]')).toBeNull();
  });
});

/** 授業の作業スペースの「ファイル」(ADR-0715)。教材は SHA-256 で引く表から読む (IndexedDB の代役) */
async function setupMaterials(materials: Record<string, string>, stored: Record<string, string> = materials) {
  document.body.innerHTML = `<button id="run-files-btn" hidden>
    <span data-role="input-count" hidden><span data-role="number">0</span></span>
    <span data-role="output-count" hidden><span data-role="number">0</span></span>
  </button>`;
  const button = document.getElementById('run-files-btn') as HTMLButtonElement;
  const encode = (text: string) => new TextEncoder().encode(text);
  const refs: StoredClassMaterial[] = [];
  const contents = new Map<string, Uint8Array>();
  for (const [path, text] of Object.entries(materials)) {
    const sha256 = await sha256HexOfBytes(encode(text));
    refs.push({ path, size: encode(text).length, sha256 });
    contents.set(sha256, encode(stored[path] ?? ''));
  }
  const tab: ClassRunTab = { id: 't1', filename: 'q1.c', language: 'c' };
  const files = new ClassRunFiles({
    materialsOfTab: () => refs,
    readMaterial: async (sha256) => contents.get(sha256) ?? null,
    getTab: (id) => (id === tab.id ? tab : null),
    getActiveTab: () => tab,
  });
  const download = vi.fn<(blob: Blob, filename: string) => void>();
  const control = new RunFilesButton(button, { files, getActiveLanguage: () => 'c', download });
  return { button, files, download, control };
}

describe('RunFilesDialog with distributed materials (ADR-0715)', () => {
  it('lists the materials of the active problem without a way to add or remove files', async () => {
    const { control } = await setupMaterials({ 'input.txt': '10\n20\n30\n', 'data/b.csv': 'x' });
    void control.open();

    expect(overlay().dataset.runFilesInputs).toBe('materials');
    expect(paths('inputs')).toEqual(['input.txt', 'data/b.csv']);
    expect([...region('inputs').querySelectorAll('li')].map((li) => li.dataset.size)).toEqual(['9', '1']);
    expect([buttons('add'), buttons('remove'), overlay().querySelector('[data-role="picker"]')]).toEqual([
      [],
      [],
      null,
    ]);
  });

  it('downloads a material with the bytes that were distributed', async () => {
    const { control, download } = await setupMaterials({ 'data/input.txt': '10\n' });
    void control.open();

    buttons('download')[0]?.click();
    await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(1));

    const [blob, name] = download.mock.calls[0]!;
    expect([name, await blob.text()]).toEqual(['input.txt', '10\n']);
  });

  it('refuses to download a material whose content differs from the distributed one, and says why', async () => {
    const { control, download } = await setupMaterials({ 'input.txt': '10\n' }, { 'input.txt': '99\n' });
    void control.open();

    buttons('download')[0]?.click();
    await vi.waitFor(() => expect(region('error').hidden).toBe(false));

    expect(reasons('error')).toEqual(['sha256-mismatch']);
    expect(download).not.toHaveBeenCalled();
  });
});

describe('RunFilesButton with distributed materials (ADR-0715)', () => {
  it('stays hidden for a problem without materials and generated files', async () => {
    const { button } = await setupMaterials({});
    expect(button.hidden).toBe(true);
  });

  it('shows the number of materials of the active problem', async () => {
    const { button } = await setupMaterials({ 'input.txt': '1', 'b.txt': '2' });
    expect([button.hidden, button.dataset.runFilesInputCount]).toEqual([false, '2']);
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
