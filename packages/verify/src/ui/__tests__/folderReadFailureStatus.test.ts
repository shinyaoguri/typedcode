// @vitest-environment happy-dom
/**
 * 監視中の読み取りの失敗の、ステータスバーの表示の消え方 (#1240 / #1241)。
 *
 * 失敗は読めなくなった回だけ表示する (不変条件 14) ので、読めないファイルが無くなったのに失敗の状態が残ると、次の
 * 失敗が表示されない。逆に、監視の走査・スクショの読み直し・変わったファイルの読み込みのどれかが失敗したままなのに
 * 表示を消すと、残った失敗は二度と見えない。組み立ては `folderStack` (実物のコントローラ群)。proof を置かず、集約の表示に隠れないようにする。
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { t } from '../../i18n/index.js';
import { FileProcessor, type FileProcessResult } from '../../services/FileProcessor.js';
import { FileSystemAccessService } from '../../services/FileSystemAccessService.js';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const status = () => document.getElementById('queue-status')!.textContent!.trim();

/** 空のフォルダを開く。`unreadable` のファイルは、監視の走査 (奇数回目) では読めて、取り込み (偶数回目) では読めない */
async function watch(files: Record<string, string> = {}) {
  const s = folderStack();
  const fake = new FakeFolder('submission', files);
  await s.folder.openFolder(fake.handle());
  const unreadable = new Set<string>();
  const opened = new Map(Object.keys(files).map((path) => [path, fake.getFileCount(path)]));
  fake.beforeGetFile = (path, call) => {
    const isLoad = (call - (opened.get(path) ?? 0)) % 2 === 0;
    if (isLoad && unreadable.has(path)) throw new DOMException(`${path} is busy`, 'NotReadableError');
  };
  /** 読めないファイルを書き、監視を 1 回回して、失敗が表示されるまで待つ */
  const failToRead = async (...paths: string[]) => {
    for (const path of paths) {
      unreadable.add(path);
      fake.write(path, 'ok');
    }
    await s.sync();
    await vi.waitFor(() => expect(status()).toContain(`${paths[0]} is busy`));
  };
  return { s, fake, failToRead };
}

/** `path` の取り込みの結果を `load` で決める。監視の走査とスクショの読み直しは、別の読み方をするので変わらない */
function replaceLoad(path: string, load: () => FileProcessResult | Promise<FileProcessResult>): void {
  const original = FileProcessor.prototype.processFromHandle;
  vi.spyOn(FileProcessor.prototype, 'processFromHandle').mockImplementation(async function (
    this: FileProcessor,
    handle,
    filePath
  ) {
    return filePath === path ? load() : original.call(this, handle, filePath);
  });
}

const busy = (path: string): FileProcessResult => ({
  success: false,
  mode: 'single',
  files: [],
  error: `${path} is busy`,
});

beforeEach(() => {
  mountVerifyIndexHtml();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  stopAllWatching();
  vi.restoreAllMocks();
});

it('returns to the regular status when the only unreadable file is deleted', async () => {
  const { s, fake, failToRead } = await watch();
  await failToRead('a.c');

  fake.remove('a.c');
  await s.sync();

  expect(status()).toBe(t('statusBar.ready'));
});

it('shows the failure of another file after the first unreadable file was deleted', async () => {
  const { s, fake, failToRead } = await watch();
  await failToRead('a.c');
  fake.remove('a.c');
  await s.sync();

  await failToRead('b.c');

  expect(status()).toContain(t('errors.folderSyncFailed'));
});

it('keeps the deletion notice of a listed file whose change could not be read, and shows the next failure', async () => {
  const { s, fake, failToRead } = await watch({ 'a.c': 'ok' });
  await failToRead('a.c');

  fake.remove('a.c');
  await s.sync();

  expect(status()).toBe(`${t('messages.fileDeleted')}: a.c`);
  await failToRead('b.c');
});

it('returns to the regular status when a file is deleted while it is being read again, whatever that read gives', async () => {
  const { s, fake, failToRead } = await watch();
  await failToRead('a.c');
  // やり直しの読み込みを止めておき、その間に削除する
  let release = (): void => {};
  fake.beforeGetFile = (path, call) =>
    path === 'a.c' && call === 4 ? new Promise<void>((resolve) => (release = resolve)) : undefined;
  await s.sync();
  expect(fake.getFileCount('a.c')).toBe(4);

  fake.remove('a.c');
  await s.sync();
  expect(status()).toBe(t('statusBar.ready'));
  release();
  await s.sync();

  expect(status()).toBe(t('statusBar.ready'));
});

it('keeps showing the failure while another file still cannot be read', async () => {
  const { s, fake, failToRead } = await watch();
  await failToRead('a.c', 'b.c');
  // b.c のやり直しを止めておく (終わって失敗すると、一度消えた表示でも出し直される)
  fake.beforeGetFile = (path, call) => (path === 'b.c' && call === 4 ? new Promise<void>(() => {}) : undefined);

  fake.remove('a.c');
  await s.sync();

  expect(fake.getFileCount('b.c')).toBe(4);
  expect(status()).toContain(t('errors.folderSyncFailed'));
});

it('keeps showing the failure while the screenshots still cannot be read again', async () => {
  const { s, fake, failToRead } = await watch();
  // スクショの読み直しだけを失敗させる (監視の走査は別の読み方をする)。`.json` が足されると読み直す
  vi.spyOn(FileSystemAccessService.prototype, 'readDirectoryRecursive').mockRejectedValue(new Error('busy'));
  fake.write('notes.json', '{}');
  await s.sync();
  await failToRead('a.c');

  fake.remove('a.c');
  await s.sync();

  expect(status()).toContain(t('errors.folderSyncFailed'));
});

it('keeps showing the failure of a file that still cannot be read when the folder scan recovers', async () => {
  const { s, fake } = await watch();
  replaceLoad('a.c', () => busy('a.c'));
  fake.write('a.c', 'ok');
  await s.sync();
  await vi.waitFor(() => expect(status()).toContain('a.c is busy'));

  fake.beforeGetFile = () => {
    throw new DOMException('denied', 'NotAllowedError');
  };
  await s.sync();
  fake.beforeGetFile = undefined;
  await s.sync();
  await s.sync();

  expect(status()).toContain(t('errors.folderSyncFailed'));
});

it('keeps showing the failure of a file that still cannot be read when the screenshots could be read again', async () => {
  const { s, fake } = await watch();
  replaceLoad('a.c', () => busy('a.c'));
  const listing = vi.spyOn(FileSystemAccessService.prototype, 'readDirectoryRecursive');
  listing.mockRejectedValue(new Error('denied'));
  fake.write('notes.json', '{}');
  await s.sync();
  fake.write('a.c', 'ok');
  await s.sync();
  await vi.waitFor(() => expect(status()).toContain('a.c is busy'));

  listing.mockRestore();
  await s.sync();
  await s.sync();

  expect(status()).toContain(t('errors.folderSyncFailed'));
});

it('keeps showing a scan failure when a file read again meanwhile adds nothing to the list, and clears it once the scan recovers', async () => {
  const { s, fake } = await watch();
  const path = '._main_proof.json';
  // 1 回目は読めず、やり直しは止めておく
  let finish = (_result: FileProcessResult): void => {};
  const loads = [busy(path), new Promise<FileProcessResult>((resolve) => (finish = resolve))];
  replaceLoad(path, () => loads.shift()!);
  fake.write(path, 'ok');
  await s.sync();
  await vi.waitFor(() => expect(status()).toContain(`${path} is busy`));
  await s.sync();
  expect(loads).toHaveLength(0);

  fake.beforeGetFile = () => {
    throw new DOMException('denied', 'NotAllowedError');
  };
  await s.sync();
  // macOS の付属ファイル (AppleDouble) なので、読めても一覧に入らず、知らせも出ない
  const appleDouble = { filename: path, rawData: '\u0000\u0005\u0016\u0007', type: 'proof', language: 'json' } as const;
  finish({ success: true, mode: 'single', files: [appleDouble] });
  await new Promise((resolve) => setTimeout(resolve));
  expect(status()).toContain(t('errors.folderSyncFailed'));

  fake.beforeGetFile = undefined;
  await s.sync();
  expect(status()).toBe(t('statusBar.ready'));
});

it('returns to the regular status when the scan, the screenshots and the changed files have all recovered', async () => {
  const { s, fake, failToRead } = await watch();
  const listing = vi.spyOn(FileSystemAccessService.prototype, 'readDirectoryRecursive');
  listing.mockRejectedValue(new Error('denied'));
  fake.write('notes.json', '{}');
  await s.sync();
  await failToRead('a.c');
  fake.beforeGetFile = () => {
    throw new DOMException('denied', 'NotAllowedError');
  };
  await s.sync();
  expect(status()).toContain(t('errors.folderSyncFailed'));

  listing.mockRestore();
  fake.beforeGetFile = undefined;
  fake.remove('a.c');
  await s.sync();

  expect(status()).toBe(t('statusBar.ready'));
});
