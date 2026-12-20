// @vitest-environment happy-dom
/**
 * 監視で変わったファイルが読めなかったときの、ステータスバーの失敗の表示の消え方 (#1240)。
 *
 * 失敗は読めなくなった回だけ表示する (不変条件 14) ので、読めないファイルが無くなったのに失敗の状態が残ると、次の
 * 失敗が表示されない。組み立ては `folderStack` (実物のコントローラ群)。proof を置かず、集約の表示に隠れないようにする。
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { t } from '../../i18n/index.js';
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
