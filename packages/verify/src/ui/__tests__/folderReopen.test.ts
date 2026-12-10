// @vitest-environment happy-dom
/**
 * 「フォルダを追加」で別のフォルダを開いた後の監視 (#975)。
 *
 * 前に開いたフォルダの行はサイドバーに残る。旧実装はその行も監視中のフォルダと同じパスの表に置いていたので、
 * 新しいフォルダに前のフォルダと同じパスのファイルが足されると、監視の追加が前のフォルダの行の下に入った
 * (`FolderSyncManager.checkForChanges` はファイルの追加をフォルダの追加より先に通知する)。監視の通知が引くのは、
 * いま監視しているフォルダの行だけ。
 *
 * 組み立ては `folderStack` (実物のコントローラ群)。フォルダは FSA のハンドルの fake (`FakeFolder`)。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

beforeEach(() => {
  mountVerifyIndexHtml();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  stopAllWatching();
});

describe('watching a folder opened after another one (#975)', () => {
  it('puts a file added to the watched folder in its own tree, not under a row of the folder opened before', async () => {
    const s = folderStack();
    await s.folder.openFolder(new FakeFolder('a', { 'a_proof.json': VALID, 'src/valid.js': 'ok' }).handle());
    const rootA = s.folder.getWatchedRootFolderId()!;
    const b = new FakeFolder('b', { 'b_proof.json': VALID });
    await s.folder.openFolder(b.handle());
    const rootB = s.folder.getWatchedRootFolderId()!;
    expect(rootB).not.toBe(rootA);

    b.write('src/new.js', 'new');
    await s.sync();

    const addedTabs = () => s.tabManager.getAllTabs().filter((tab) => tab.filename === 'new.js');
    await vi.waitFor(() => expect(addedTabs()).toHaveLength(1));
    const added = addedTabs();
    expect(s.sidebar.getFileIdsInFolderTree(rootB)).toContain(added[0]!.id);
    expect(s.sidebar.getFileIdsInFolderTree(rootA)).not.toContain(added[0]!.id);
  });
});
