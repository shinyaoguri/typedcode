// @vitest-environment happy-dom
/**
 * 同じ場所に並ぶ同名の行に付ける番号 (#1419)。番号は、いま並んでいる行と名前が重なるときだけ付く。一覧から外れた行の
 * 名前は空き、残った行の名前は変わらない。
 *
 * 組み立ては `folderStack` (実物のコントローラ群)。フォルダは FSA のハンドルの fake (`FakeFolder`)。
 */

import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

async function zipFile(name: string): Promise<File> {
  const zip = new JSZip();
  zip.file('a_proof.json', VALID);
  return new File([await zip.generateAsync({ type: 'arraybuffer' })], name);
}

/** 一覧に出ているファイルの行の名前 (並び順によらない) */
function fileNames(): string[] {
  return [...document.querySelectorAll<HTMLElement>('#file-list .file-item')]
    .map((row) => row.dataset.filename ?? '')
    .sort();
}

beforeEach(() => {
  mountVerifyIndexHtml();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  stopAllWatching();
});

describe('names of rows with the same file name (#1419)', () => {
  it('shows a file that was deleted and created again in a watched folder under its own name', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submissions', { 'main.c': 'int main(void) { return 0; }' });
    await s.folder.openFolder(fake.handle());

    for (const content of ['int a;', 'int b;']) {
      fake.remove('main.c');
      await s.sync();
      expect(fileNames()).toEqual([]);
      fake.write('main.c', content);
      await s.sync();
      expect(fileNames()).toEqual(['main.c']);
      expect(s.tabAt('main.c').filename).toBe('main.c');
    }
  });

  it('numbers only the later of two files with the same name, and keeps the name of the one that stays', async () => {
    const s = folderStack();
    const add = () => s.importFile(new File([VALID], 'a_proof.json'));
    await add();
    await add();
    expect(fileNames()).toEqual(['a_proof (2).json', 'a_proof.json']);

    const [first] = s.tabManager.getAllTabs();
    s.removeFile(first!.id);
    expect(fileNames()).toEqual(['a_proof (2).json']);

    // 空いた名前から使う。並んでいる行と同じ名前は付けない
    await add();
    await add();
    expect(fileNames()).toEqual(['a_proof (2).json', 'a_proof (3).json', 'a_proof.json']);
  });

  it('does not give a numbered name that another file already has as its real name', async () => {
    const s = folderStack();
    await s.importFile(new File([VALID], 'a_proof (2).json'));
    await s.importFile(new File([VALID], 'a_proof.json'));
    await s.importFile(new File([VALID], 'a_proof.json'));
    expect(fileNames()).toEqual(['a_proof (2).json', 'a_proof (3).json', 'a_proof.json']);
  });

  it('applies the same rule to the folder rows of ZIP files', async () => {
    const s = folderStack();
    const folderNames = () => s.sidebar.getAllFolders().map(({ name }) => name);
    await s.importFile(await zipFile('week1.zip'));
    await s.importFile(await zipFile('week1.zip'));
    expect(folderNames()).toEqual(['week1', 'week1 (2)']);
    // 番号はフォルダごとに数える (別の ZIP の中の同名のファイルには付けない)
    expect(fileNames()).toEqual(['a_proof.json', 'a_proof.json']);

    s.sidebar.removeFolder(s.sidebar.getAllFolders()[0]!.id);
    expect(folderNames()).toEqual(['week1 (2)']);
    await s.importFile(await zipFile('week1.zip'));
    expect(folderNames()).toEqual(['week1 (2)', 'week1']);
  });
});
