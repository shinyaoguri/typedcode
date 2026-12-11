// @vitest-environment happy-dom
/**
 * 監視中にサブフォルダごと足す (#976)。足されたファイルのタブは、同じ走査で足されたフォルダの行の下に入り、
 * ルートの直下には入らない (一覧の木の形をディスク上のフォルダの形と一致させる)。
 *
 * `FolderController.loadAddedFile` はファイルの親の行をパスで引き、無ければ監視中のルートに入れる。親の行は
 * フォルダの追加の通知 (`handleExternalFolderAdded`) で作られるので、監視 (`FolderSyncManager.checkForChanges`)
 * がフォルダの追加をファイルの追加より先に通知することに依っている。このテストはその経路を固定する (ファイルの
 * 追加を先に通知するようになると赤になる)。
 *
 * 組み立ては `folderStack` (実物のコントローラ群)。フォルダは `FakeFolder`。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

beforeEach(() => {
  mountVerifyIndexHtml();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  stopAllWatching();
});

describe('a subfolder is added to a watched folder (#976)', () => {
  it('puts the tab of a file added with its folder under that folder row, not directly under the root', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submissions', { 'root_proof.json': VALID });
    await s.folder.openFolder(fake.handle());
    const root = s.folder.getWatchedRootFolderId();
    if (!root) throw new Error('no watched root');

    fake.write('new/a_proof.json', VALID);
    await s.sync();

    const newRow = s.folderIdAt('new');
    if (!newRow) throw new Error('no row for new');
    const added = s.tabAt('new/a_proof.json').id;
    expect(s.sidebar.getFilesInFolder(newRow)).toEqual([added]);
    expect(s.sidebar.getFilesInFolder(root)).not.toContain(added);
    // 空の `new` の行が別にできない
    expect(s.sidebar.getAllFolders().filter((f) => f.name === 'new')).toHaveLength(1);
  });

  it('builds the parent row before the child row for a nested subfolder', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submissions', { 'root_proof.json': VALID });
    await s.folder.openFolder(fake.handle());
    const root = s.folder.getWatchedRootFolderId();
    if (!root) throw new Error('no watched root');

    fake.write('new/deep/b_proof.json', VALID);
    await s.sync();

    const newRow = s.folderIdAt('new');
    const deepRow = s.folderIdAt('new/deep');
    if (!newRow || !deepRow) throw new Error('missing rows');
    const folders = new Map(s.sidebar.getAllFolders().map((f) => [f.id, f]));
    expect(folders.get(newRow)?.parentId).toBe(root);
    expect(folders.get(deepRow)?.parentId).toBe(newRow);

    const added = s.tabAt('new/deep/b_proof.json').id;
    expect(s.sidebar.getFilesInFolder(deepRow)).toEqual([added]);
    expect(s.sidebar.getFilesInFolder(newRow)).toEqual([]);
    expect(s.sidebar.getFilesInFolder(root)).not.toContain(added);
    expect(s.sidebar.getAllFolders().filter((f) => f.name === 'deep')).toHaveLength(1);
  });
});
