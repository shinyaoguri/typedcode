// @vitest-environment happy-dom
/**
 * 監視中のフォルダを開いたまま、フォルダの外から ZIP を入れる (#968)。
 *
 * フォルダの外から入れた ZIP の行・タブは ZIP 内のパス (`src`・`valid_proof.json`) を持つ。旧実装はこれを監視中の
 * フォルダの行・ファイルと同じパスの表に入れていたので、後から入った方が上書きし、監視の更新・追加・削除 (ディスク
 * 上のパスで引く) がフォルダの外の ZIP のタブや行に当たった。パスの表は、監視中のフォルダの行とその中のファイル
 * だけをディスク上のパスの名前空間に置く (#836 でフォルダ内の ZIP を分けたのと同じ根)。
 *
 * 組み立ては `folderStack` (実物のコントローラ群)。フォルダは FSA のハンドルの fake (`FakeFolder`)。
 */

import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const PROOF = 'valid_proof.json';
/** 本文だけを書き換えた proof (検証は失敗する)。中身で見分けられるよう 2 通り */
const TAMPERED = JSON.stringify({ ...JSON.parse(VALID), content: 'TAMPERED CONTENT' });
const OTHER = JSON.stringify({ ...JSON.parse(VALID), content: 'OTHER CONTENT' });

/** `entries` を詰めた ZIP のファイル。 */
async function zipFile(name: string, entries: Record<string, string>): Promise<File> {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(entries)) zip.file(path, content);
  return new File([await zip.generateAsync({ type: 'arraybuffer' })], name);
}

/** 監視中のフォルダ (`valid_proof.json`・`src/valid.js`) を開き、同じパスを中に持つ ZIP をフォルダの外から入れる */
async function openWithStandaloneZip() {
  const s = folderStack();
  const fake = new FakeFolder('submissions', { [PROOF]: VALID, 'src/valid.js': 'ok' });
  await s.folder.openFolder(fake.handle());
  const folderProof = s.tabAt(PROOF).id;
  const folderSrc = s.sidebar.getFolderIdByPath('src');

  await s.importFile(await zipFile('x.zip', { [PROOF]: OTHER, 'src/valid.js': 'ok' }));
  const standalone = s.tabManager.getAllTabs().filter((tab) => tab.id !== folderProof && tab.proofData);
  expect(standalone).toHaveLength(1);
  const standaloneSrc = s.sidebar.getAllFolders().find((folder) => folder.name === 'src' && folder.id !== folderSrc);
  expect(standaloneSrc).toBeDefined();
  return { s, fake, folderProof, folderSrc, standaloneProof: standalone[0]!.id, standaloneSrc: standaloneSrc!.id };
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

describe('a ZIP opened from outside a watched folder that has the same paths inside (#968)', () => {
  it('keeps the disk paths pointing at the rows and tabs of the watched folder', async () => {
    const { s, folderProof, folderSrc } = await openWithStandaloneZip();

    expect(s.sidebar.getFileIdByPath(PROOF)).toBe(folderProof);
    expect(s.sidebar.getFolderIdByPath('src')).toBe(folderSrc);
  });

  it('reloads only the tab of the watched folder after its proof changes', async () => {
    const { s, fake, folderProof, standaloneProof } = await openWithStandaloneZip();

    fake.write(PROOF, TAMPERED);
    await s.sync();
    await vi.waitFor(() => expect(s.tabManager.getTab(folderProof)?.proofData?.content).toBe('TAMPERED CONTENT'));
    expect(s.tabManager.getTab(standaloneProof)?.proofData?.content).toBe('OTHER CONTENT');
  });

  it('adds a file put in src/ of the watched folder under the src row of the folder', async () => {
    const { s, fake, folderSrc, standaloneSrc } = await openWithStandaloneZip();

    fake.write('src/added.js', 'added');
    await s.sync();
    await vi.waitFor(() => expect(s.sidebar.getFileIdByPath('src/added.js')).toBeDefined());

    const added = s.sidebar.getFileIdByPath('src/added.js')!;
    expect(s.sidebar.getFilesInFolder(folderSrc!)).toContain(added);
    expect(s.sidebar.getFilesInFolder(standaloneSrc)).not.toContain(added);
  });

  it('keeps the src row of the ZIP and its tab after src/ of the watched folder is deleted', async () => {
    const { s, fake, folderSrc, standaloneSrc } = await openWithStandaloneZip();
    const standaloneSource = s.sidebar.getFilesInFolder(standaloneSrc);
    expect(standaloneSource).toHaveLength(1);

    fake.remove('src/valid.js');
    await s.sync();

    expect(s.sidebar.getFolderIdByPath('src')).toBeUndefined();
    expect(s.sidebar.getAllFolders().some((folder) => folder.id === folderSrc)).toBe(false);
    expect(s.sidebar.getAllFolders().some((folder) => folder.id === standaloneSrc)).toBe(true);
    expect(s.sidebar.getFilesInFolder(standaloneSrc)).toEqual(standaloneSource);
    expect(s.tabManager.getTab(standaloneSource[0]!)).toBeTruthy();
  });
});
