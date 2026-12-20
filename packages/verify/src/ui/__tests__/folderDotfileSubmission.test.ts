// @vitest-environment happy-dom
/**
 * フォルダ (FSA) の中の、先頭がドットのタブの答案 (#1182)。
 *
 * エディタは `.draft.c` のような名前を受け付けるので、その proof とソースはフォルダから読んでも一覧に出し、
 * `.DS_Store` や macOS の `._*` は出さない。どれを読むかは ZIP・CLI と同じ shared の `submissionEntryFilter` と
 * `isAppleDoubleFile` が決める。ここは開いたとき・監視中・フォルダ内の ZIP の 3 つの経路の配線を固定する。
 *
 * 組み立ては `folderStack` (実物のコントローラ群)。検証は走らせず、並ぶ行と照合の結果を見る。
 */

import { sha256HexOfBytes } from '@typedcode/shared';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../../i18n/index.js';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const CONTENT = 'ok';
const APPLE_DOUBLE = new Uint8Array([0x00, 0x05, 0x16, 0x07, 0x00, 0x02]);

const proofFor = (filename: string): string => JSON.stringify({ ...JSON.parse(VALID), filename, language: 'c' });

const MAIN = { 'main_proof.json': proofFor('main.c'), 'main.c': CONTENT };
const DRAFT = { '.draft_proof.json': proofFor('.draft.c'), '.draft.c': CONTENT };

type Stack = ReturnType<typeof folderStack>;

async function open(files: Record<string, string | Uint8Array>): Promise<{ s: Stack; fake: FakeFolder }> {
  const s = folderStack();
  const fake = new FakeFolder('submission', files);
  await s.folder.openFolder(fake.handle());
  return { s, fake };
}

/** 一覧に並ぶ答案とソース (表示名)。 */
const listed = (s: Stack): string[] =>
  s.tabManager
    .getAllTabs()
    .map((tab) => tab.filename)
    .sort();

/**
 * 監視を 1 回回し、その回に足した普通のソース `last` が一覧に出るまで待つ。監視は足されたファイルの読み込みを待たないので、
 * 「出ない」ことは、同じ回で最後に読まれるファイルが出てから見る。
 */
async function syncUntilListed(s: Stack, last: string): Promise<void> {
  await s.sync();
  await vi.waitFor(() => expect(listed(s)).toContain(last));
}

beforeEach(() => {
  mountVerifyIndexHtml();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  stopAllWatching();
});

describe('submissions whose names start with a dot in a folder (#1182)', () => {
  it('lists the proof and the source of such a tab and compares them when the folder is opened', async () => {
    const { s } = await open({ ...MAIN, ...DRAFT, '.draft.c': 'FAKE' });

    expect(listed(s)).toEqual(['.draft.c', '.draft_proof.json', 'main.c', 'main_proof.json']);
    expect(s.tabAt('.draft_proof.json').associatedSourceMismatch).toMatchObject({ kind: 'mismatch' });
    expect(s.tabAt('main_proof.json').associatedSourceMismatch).toBeUndefined();
  });

  it('lists hidden files and macOS companion files neither when the folder is opened nor when they appear later', async () => {
    const { s, fake } = await open({ ...MAIN, '.DS_Store': 'Bud1', '._main_proof.json': APPLE_DOUBLE });
    expect(listed(s)).toEqual(['main.c', 'main_proof.json']);

    fake.write('sub/.DS_Store', 'Bud1');
    fake.write('sub/._main_proof.json', APPLE_DOUBLE);
    fake.write('sub/._main.c', APPLE_DOUBLE);
    fake.write('.DS_Store', 'Bud2');
    fake.write('z.c', CONTENT);
    await syncUntilListed(s, 'z.c');

    expect(listed(s)).toEqual(['main.c', 'main_proof.json', 'z.c']);
  });

  it('adds the source once its proof has arrived in the watched folder, and removes it with the proof', async () => {
    const { s, fake } = await open(MAIN);

    fake.write('.draft.c', CONTENT);
    fake.write('z.c', CONTENT);
    await syncUntilListed(s, 'z.c');
    expect(listed(s)).toEqual(['main.c', 'main_proof.json', 'z.c']);

    fake.write('.draft_proof.json', DRAFT['.draft_proof.json']);
    await syncUntilListed(s, '.draft_proof.json');
    expect(listed(s)).toEqual(['.draft.c', '.draft_proof.json', 'main.c', 'main_proof.json', 'z.c']);
    expect(s.tabAt('.draft_proof.json').associatedSourceMismatch).toBeUndefined();

    fake.remove('.draft_proof.json');
    await s.sync();
    expect(listed(s)).toEqual(['main.c', 'main_proof.json', 'z.c']);
  });

  it('judges the screenshots in the folder again when the proof of such a tab that recorded them arrives', async () => {
    const image = new TextEncoder().encode('captured by .draft.c');
    const capturing = async (filename: string, bytes: Uint8Array) => {
      const proof = JSON.parse(proofFor(filename));
      proof.proof.events.push({ type: 'screenshotCapture', data: { imageHash: await sha256HexOfBytes(bytes) } });
      return JSON.stringify(proof);
    };
    const shot = { filename: 'a.png', imageHash: await sha256HexOfBytes(image), timestamp: 1, eventSequence: 1 };
    const { s, fake } = await open({
      'main_proof.json': await capturing('main.c', new Uint8Array([1])),
      'screenshots/manifest.json': JSON.stringify({ version: '1.0', screenshots: [shot] }),
      'screenshots/a.png': image,
    });
    expect(s.tabAt('main_proof.json').screenshots?.[0]).toMatchObject({ tampered: true });

    fake.write('.draft_proof.json', await capturing('.draft.c', image));
    await syncUntilListed(s, '.draft_proof.json');

    expect(s.tabAt('.draft_proof.json').screenshots?.[0]).toMatchObject({ verified: true, tampered: false });
  });

  it('lists such a tab from a ZIP inside the folder', async () => {
    const zip = new JSZip();
    for (const [name, content] of Object.entries({ ...DRAFT, '.DS_Store': 'Bud1' })) zip.file(name, content);

    const { s } = await open({ 'sub.zip': await zip.generateAsync({ type: 'uint8array' }) });

    expect(listed(s)).toEqual(['.draft.c', '.draft_proof.json']);
  });
});

describe('notices about files in a watched folder (#1238)', () => {
  const notice = (key: 'fileAdded' | 'fileUpdated' | 'fileDeleted', names: readonly string[]) =>
    names.map((name) => `${t(`messages.${key}`)}: ${name}`);

  /** 監視を 1 回回し、その回の知らせに `last` が出るまで待って、その回の知らせ (名前の順) を返す */
  async function noticesOfSync(s: Stack, last: string): Promise<string[]> {
    s.notices.length = 0;
    await s.sync();
    await vi.waitFor(() => expect(s.notices).toContain(last));
    return [...s.notices].sort();
  }

  it.each([
    [
      'macOS companion files, which are not listed',
      { '._main_proof.json': APPLE_DOUBLE, '._main.c': APPLE_DOUBLE },
      [],
    ],
    [
      'a proof, a source and a tab whose name starts with a dot',
      { ...MAIN, ...DRAFT },
      [...Object.keys(DRAFT), ...Object.keys(MAIN)],
    ],
  ])('announces only listed files when they are added, changed and deleted: %s', async (_label, files, announced) => {
    const { s, fake } = await open({});
    // `z.c` は同じ回で最後に読まれる。これが知らされてから、ほかの知らせを見る
    const writeAll = () => {
      for (const [path, content] of Object.entries(files)) fake.write(path, content);
      fake.write('z.c', CONTENT);
    };
    const names = [...announced, 'z.c'].sort();

    writeAll();
    expect(await noticesOfSync(s, notice('fileAdded', ['z.c'])[0]!)).toEqual(notice('fileAdded', names));
    writeAll();
    expect(await noticesOfSync(s, notice('fileUpdated', ['z.c'])[0]!)).toEqual(notice('fileUpdated', names));
    for (const path of [...Object.keys(files), 'z.c']) fake.remove(path);
    expect(await noticesOfSync(s, notice('fileDeleted', ['z.c'])[0]!)).toEqual(notice('fileDeleted', names));
  });

  const status = () => document.getElementById('queue-status')!.textContent!.trim();

  /** 監視中のフォルダに `path` を足し、1 回目の取り込みだけ読めなくして、失敗の表示を出す */
  async function failToRead(path: string, content: string | Uint8Array): Promise<Stack> {
    const { s, fake } = await open({});
    fake.write(path, content);
    // 監視の走査 (1) の後の、取り込み (2) だけを失敗させる
    fake.beforeGetFile = (_path, call) => {
      if (call === 2) throw new DOMException('busy', 'NotReadableError');
    };
    await s.sync();
    expect(status()).toContain(t('errors.folderSyncFailed'));
    return s;
  }

  it.each([
    ['a macOS companion file', '._main_proof.json', APPLE_DOUBLE],
    ['a broken ZIP', 'sub.zip', 'not a ZIP'],
  ])(
    'clears the read failure once %s, which adds nothing to the list, could be read',
    async (_label, path, content) => {
      const s = await failToRead(path, content);

      await s.sync();

      await vi.waitFor(() => expect(status()).toBe(t('statusBar.ready')));
      expect(listed(s)).toEqual([]);
    }
  );

  it('replaces the read failure with the notice of a listed file once that file could be read', async () => {
    const s = await failToRead('a.c', CONTENT);

    await s.sync();
    await vi.waitFor(() => expect(listed(s)).toEqual(['a.c']));
    await s.sync();

    expect(status()).toBe(notice('fileAdded', ['a.c'])[0]);
  });
});
