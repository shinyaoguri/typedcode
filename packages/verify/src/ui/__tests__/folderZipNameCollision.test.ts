// @vitest-environment happy-dom
/**
 * フォルダ内の ZIP と同名の実フォルダ (`sub.zip` と `sub/`) が同じ階層に並ぶ (#836)。
 *
 * ZIP は `.zip` を除いた名前のフォルダ行 (`sub`) として一覧に入り、タブのパスも `sub/…` になる。旧実装は
 * フォルダ行・タブをパスで引く表 (FolderController の `folderMap`、サイドバーの `foldersByPath` / `filesByPath`、
 * スクショの読み直しの対象) を実フォルダと共有していたので、後から入った方が上書きし、実フォルダのファイルが
 * ZIP の行の下に入る・実フォルダの削除や更新が ZIP のタブに当たる、といった取り違えが起きた。
 *
 * 決定 (2026-12-10): 内部のキーは ZIP 由来の行を常に実フォルダの行と区別する。表示名とタブのパスは今のまま
 * `sub` で、同じ階層に同名の実フォルダがあるときだけ ZIP 側の行を実際のファイル名 `sub.zip` で描く。
 *
 * 組み立ては `folderStack` (実物のコントローラ群)。フォルダは FSA のハンドルの fake (`FakeFolder`)。
 */

import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const PROOF = 'valid_proof.json';
/** `sub.zip` の proof のタブのパス。同じ階層の実フォルダ `sub/` の proof のパスと同じ文字列になる */
const SUB_PROOF = `sub/${PROOF}`;
/** 本文だけを書き換えた proof (検証は失敗する)。 */
const TAMPERED = JSON.stringify({ ...JSON.parse(VALID), content: 'TAMPERED CONTENT' });
const EMPTY_MANIFEST = JSON.stringify({ version: '1.0', totalScreenshots: 0, screenshots: [] });

/** `entries` を詰めた ZIP のバイト列。 */
async function zipBytes(entries: Record<string, string>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array' });
}

/** 一覧に描かれたフォルダ行の名前とツールチップ */
function folderRow(folderId: string | undefined): { name: string | null; title: string | undefined } {
  const el = document.querySelector<HTMLElement>(`#file-list .folder-item[data-folder-id="${folderId}"] .folder-name`);
  if (!el) throw new Error(`no folder row for ${folderId}`);
  return { name: el.textContent, title: el.title };
}

type Stack = ReturnType<typeof folderStack>;

/** タブ `tabId` がフォルダ行 `folderId` の直下にあるか */
function isIn(s: Stack, tabId: string, folderId: string | undefined): boolean {
  return folderId !== undefined && s.sidebar.getFilesInFolder(folderId).includes(tabId);
}

function parentOf(s: Stack, folderId: string | undefined): string | undefined {
  return s.sidebar.getAllFolders().find((folder) => folder.id === folderId)?.parentId;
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

describe('a ZIP in a folder without a real folder of the same name (#836)', () => {
  it('keeps the ZIP folder row named without .zip and the tab path under it', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submissions', { 'sub.zip': await zipBytes({ [PROOF]: VALID }) });
    await s.folder.openFolder(fake.handle());

    const zipRow = s.sidebar.getZipFolderIdByPath('sub');
    expect(folderRow(zipRow)).toEqual({ name: 'sub', title: 'sub' });
    // タブのパスは `sub/…` のまま
    expect(isIn(s, s.zipTabAt(SUB_PROOF).id, zipRow)).toBe(true);
    // ディスク上のパスでは引けない (実フォルダの行・ファイルではない)
    expect(s.sidebar.getFolderIdByPath('sub')).toBeUndefined();
    expect(s.sidebar.getFileIdByPath(SUB_PROOF)).toBeUndefined();
  });
});

describe('a ZIP and a real folder of the same name side by side (sub.zip and sub/) (#836)', () => {
  it('names the ZIP row after the ZIP file and the real folder row after the folder', async () => {
    const s = folderStack();
    const zip = await zipBytes({ [PROOF]: VALID });
    const fake = new FakeFolder('submissions', {
      'sub.zip': zip,
      'sub/notes.txt': 'notes',
      'nested/sub.zip': zip,
      'nested/sub/notes.txt': 'notes',
      'other.zip': zip,
    });
    await s.folder.openFolder(fake.handle());

    expect(folderRow(s.sidebar.getZipFolderIdByPath('sub'))).toEqual({ name: 'sub.zip', title: 'sub.zip' });
    expect(folderRow(s.sidebar.getFolderIdByPath('sub')).name).toBe('sub');
    expect(folderRow(s.sidebar.getZipFolderIdByPath('nested/sub'))).toEqual({
      name: 'sub.zip',
      title: 'nested/sub.zip',
    });
    expect(folderRow(s.sidebar.getFolderIdByPath('nested/sub')).name).toBe('sub');
    // 同名の実フォルダが無い ZIP はそのまま
    expect(folderRow(s.sidebar.getZipFolderIdByPath('other')).name).toBe('other');
  });

  it('follows a real folder of the same name added and removed while watching', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submissions', { 'sub.zip': await zipBytes({ [PROOF]: VALID }) });
    await s.folder.openFolder(fake.handle());
    const zipRow = s.sidebar.getZipFolderIdByPath('sub');
    expect(folderRow(zipRow).name).toBe('sub');

    fake.write('sub/notes.txt', 'notes');
    await s.sync();
    expect(folderRow(zipRow).name).toBe('sub.zip');
    expect(folderRow(s.sidebar.getFolderIdByPath('sub')).name).toBe('sub');

    fake.remove('sub/notes.txt');
    await s.sync();
    expect(s.sidebar.getFolderIdByPath('sub')).toBeUndefined();
    expect(folderRow(zipRow).name).toBe('sub');
  });

  // 読む順に依らないよう、正しい proof を ZIP 側に置く場合と実フォルダ側に置く場合の両方
  it.each([
    { side: 'the ZIP', inZip: VALID, onDisk: TAMPERED },
    { side: 'the real folder', inZip: TAMPERED, onDisk: VALID },
  ])(
    'opens one tab for each under its own row with the verdict of its own content (valid proof in $side)',
    async ({ inZip, onDisk }) => {
      const s = folderStack();
      const fake = new FakeFolder('submissions', {
        'sub.zip': await zipBytes({ [PROOF]: inZip, 'src/valid.js': 'ok' }),
        [SUB_PROOF]: onDisk,
        'sub/src/valid.js': 'ok',
      });
      await s.folder.openFolder(fake.handle());
      await s.drain();

      const zipTab = s.zipTabAt(SUB_PROOF);
      const diskTab = s.tabAt(SUB_PROOF);
      expect(zipTab.id).not.toBe(diskTab.id);
      expect(s.tabManager.getAllTabs().filter((tab) => tab.proofData)).toHaveLength(2);

      const zipRow = s.sidebar.getZipFolderIdByPath('sub');
      const diskRow = s.sidebar.getFolderIdByPath('sub');
      expect(zipRow).toBeDefined();
      expect(diskRow).toBeDefined();
      expect(zipRow).not.toBe(diskRow);
      expect(isIn(s, zipTab.id, zipRow)).toBe(true);
      expect(isIn(s, diskTab.id, diskRow)).toBe(true);

      // ZIP の中のフォルダ (`src/`) と実フォルダの中のフォルダ (`sub/src/`) も、それぞれの親の下に入る
      const zipSrc = s.sidebar.getZipFolderIdByPath('sub/src');
      const diskSrc = s.sidebar.getFolderIdByPath('sub/src');
      expect(parentOf(s, zipSrc)).toBe(zipRow);
      expect(parentOf(s, diskSrc)).toBe(diskRow);
      expect(isIn(s, s.zipTabAt('sub/src/valid.js').id, zipSrc)).toBe(true);
      expect(isIn(s, s.tabAt('sub/src/valid.js').id, diskSrc)).toBe(true);

      expect(zipTab.proofData?.content).toBe(JSON.parse(inZip).content);
      expect(diskTab.proofData?.content).toBe(JSON.parse(onDisk).content);
      expect(zipTab.verificationResult?.valid).toBe(inZip === VALID);
      expect(diskTab.verificationResult?.valid).toBe(onDisk === VALID);
    }
  );
});

describe('watching a folder with sub.zip and sub/ side by side (#836)', () => {
  async function openBoth() {
    const s = folderStack();
    const fake = new FakeFolder('submissions', {
      'screenshots/manifest.json': EMPTY_MANIFEST,
      'sub.zip': await zipBytes({ [PROOF]: VALID }),
      [SUB_PROOF]: TAMPERED,
    });
    await s.folder.openFolder(fake.handle());
    return { s, fake, zipTab: s.zipTabAt(SUB_PROOF).id, diskTab: s.tabAt(SUB_PROOF).id };
  }

  it('keeps the tab of the real folder after sub.zip is deleted', async () => {
    const { s, fake, zipTab, diskTab } = await openBoth();

    fake.remove('sub.zip');
    await s.sync();

    expect(s.tabManager.getTab(zipTab)).toBeFalsy();
    expect(s.sidebar.getZipFolderIdByPath('sub')).toBeUndefined();
    expect(s.tabAt(SUB_PROOF).id).toBe(diskTab);
    expect(isIn(s, diskTab, s.sidebar.getFolderIdByPath('sub'))).toBe(true);
    expect(s.tabAt(SUB_PROOF).proofData?.content).toBe('TAMPERED CONTENT');
  });

  it('keeps the tab of sub.zip after the real folder sub/ is deleted', async () => {
    const { s, fake, zipTab, diskTab } = await openBoth();

    fake.remove(SUB_PROOF);
    await s.sync();

    expect(s.tabManager.getTab(diskTab)).toBeFalsy();
    expect(s.sidebar.getFolderIdByPath('sub')).toBeUndefined();
    const zipRow = s.sidebar.getZipFolderIdByPath('sub');
    expect(s.zipTabAt(SUB_PROOF).id).toBe(zipTab);
    expect(isIn(s, zipTab, zipRow)).toBe(true);
    expect(s.zipTabAt(SUB_PROOF).proofData?.content).toBe('ok');
    // 実フォルダが無くなったので、ZIP の行は `.zip` を除いた名前に戻る
    expect(folderRow(zipRow).name).toBe('sub');

    // 実ファイルの削除で、ZIP の proof をフォルダのスクショの読み直しの対象 (#742) から外さない
    const before = s.enqueued.filter((id) => id === zipTab).length;
    fake.write('screenshots/manifest.json', `${EMPTY_MANIFEST}\n`);
    await s.sync();
    expect(s.enqueued.filter((id) => id === zipTab).length).toBe(before + 1);
  });

  it('reloads only the tab of the real folder after sub/valid_proof.json changes', async () => {
    const { s, fake, zipTab, diskTab } = await openBoth();

    fake.write(SUB_PROOF, VALID);
    await s.sync();
    await vi.waitFor(() => expect(s.tabAt(SUB_PROOF).proofData?.content).toBe('ok'));

    expect(s.tabAt(SUB_PROOF).id).toBe(diskTab);
    expect(s.zipTabAt(SUB_PROOF).id).toBe(zipTab);
    expect(s.tabManager.getAllTabs().filter((tab) => tab.proofData)).toHaveLength(2);
  });

  it("reloads each tab with its own content after the folder's screenshots change", async () => {
    const { s, fake, zipTab, diskTab } = await openBoth();

    // フォルダのスクショが変わる: スクショを渡した proof (ZIP 側・実フォルダ側の両方) の取り込み直しが走る
    fake.write('screenshots/manifest.json', `${EMPTY_MANIFEST}\n`);
    await s.sync();
    await s.drain();

    expect(s.zipTabAt(SUB_PROOF).id).toBe(zipTab);
    expect(s.tabAt(SUB_PROOF).id).toBe(diskTab);
    expect(s.zipTabAt(SUB_PROOF).proofData?.content).toBe('ok');
    expect(s.tabAt(SUB_PROOF).proofData?.content).toBe('TAMPERED CONTENT');
    expect(s.zipTabAt(SUB_PROOF).verificationResult?.valid).toBe(true);
    expect(s.tabAt(SUB_PROOF).verificationResult?.valid).toBe(false);
  });
});
