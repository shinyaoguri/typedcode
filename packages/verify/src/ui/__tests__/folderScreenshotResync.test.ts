// @vitest-environment happy-dom
/**
 * FSA フォルダの監視で `screenshots/` が変わったら、そのフォルダの proof のスクショの照合を付け直す (#703)。
 *
 * フォルダに直接あるファイルは 1 つの提出物として verifier が照合する (#1281)。proof 自体の検証はスクショによらないので、
 * スクショが変わっても検証はやり直さず、照合だけを付け直す。旧実装はフォルダを開いたときに一度だけ読み、
 * 監視で画像や manifest が変わっても読み直さなかった (画像タブは新しい画像・結果パネルは古い画像の判定)。
 * 監視中に追加した proof にはスクショを渡さず「未検査」(undefined) にしていた (不変条件 8 に反する)。
 *
 * 組み立ては `folderStack` (実物のコントローラ群。検証は `runProofVerification` を実際に呼ぶ)。フォルダは
 * FSA のハンドルの fake (`FakeFolder`) で、外での書き換えを `write` / `remove` で表して監視を 1 回ずつ回す。
 */

import { sha256HexOfBytes, type StoredEvent } from '@typedcode/shared';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../../i18n/index.js';
import { summarizeTabScreenshots } from '../../services/screenshotSummary.js';
import { TrustCalculator } from '../../services/TrustCalculator.js';
import type { VerifyTabState } from '../../types.js';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const enc = new TextEncoder();
const PROOF_PATH = 'valid_proof.json';
const ORIGINAL = enc.encode('original image');
const REPLACED = enc.encode('replaced image');
/** 本文だけを書き換えた proof (検証は失敗する)。 */
const TAMPERED = JSON.stringify({ ...JSON.parse(VALID), content: 'TAMPERED CONTENT' });

/** `screenshots/manifest.json`。各画像の imageHash は manifest に書いた値 (画像の実ハッシュと突き合わされる)。 */
async function manifestFor(images: Record<string, Uint8Array>): Promise<string> {
  const entries = await Promise.all(
    Object.entries(images).map(async ([filename, bytes], index) => ({
      index,
      filename,
      imageHash: await sha256HexOfBytes(bytes),
      captureType: 'periodic',
      eventSequence: 1,
      timestamp: 10 + index,
      createdAt: 1_000_000,
      displayInfo: {},
      fileSizeBytes: bytes.length,
    }))
  );
  return JSON.stringify({
    version: '1.0',
    exportedAt: new Date(1_000_000).toISOString(),
    totalScreenshots: entries.length,
    screenshots: entries,
  });
}

/** proof と、manifest どおりの画像を持つ `screenshots/` を置いたフォルダ。 */
async function exportFolder(images: Record<string, Uint8Array>, extra: Record<string, string> = {}) {
  const files: Record<string, string | Uint8Array> = {
    [PROOF_PATH]: VALID,
    'screenshots/manifest.json': await manifestFor(images),
    ...extra,
  };
  for (const [name, bytes] of Object.entries(images)) files[`screenshots/${name}`] = bytes;
  return new FakeFolder('submission', files);
}

/** タブのスクショの集計 (結果パネル・status と同じ関数)。未検査なら undefined。 */
function screenshotSummaryOf(tab: VerifyTabState) {
  const events = (tab.proofData?.proof?.events ?? []) as StoredEvent[];
  return summarizeTabScreenshots({ screenshots: tab.screenshots, events });
}

/** 信頼バッジの issue (`#trust-issues-list` の data-component / data-severity の元)。 */
function trustIssuesOf(tab: VerifyTabState) {
  return TrustCalculator.calculate(tab.verificationResult, screenshotSummaryOf(tab)).issues.map((issue) => ({
    component: issue.component,
    severity: issue.severity,
  }));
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

describe('folder screenshots re-checked while watching (#703)', () => {
  it('reports screenshot tampering after a screenshot image is replaced', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    await s.folder.openFolder(fake.handle());
    await s.drain();
    expect(s.tabAt(PROOF_PATH).status).not.toBe('error');
    expect(screenshotSummaryOf(s.tabAt(PROOF_PATH))?.tampered).toBe(0);

    fake.write('screenshots/a.png', REPLACED);
    await s.sync();
    await s.drain();

    const tab = s.tabAt(PROOF_PATH);
    expect(tab.status).toBe('error');
    expect(screenshotSummaryOf(tab)?.tampered).toBe(1);
    expect(trustIssuesOf(tab)).toContainEqual({ component: 'screenshots', severity: 'error' });
  });

  it('checks the folder once, without verifying the proof again, even when several screenshot files change in one scan', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL, 'b.png': ORIGINAL });
    await s.folder.openFolder(fake.handle());
    await s.drain();
    const id = s.tabAt(PROOF_PATH).id;
    expect(s.enqueued).toEqual([id]);
    s.reads.formats.length = 0;

    fake.write('screenshots/a.png', REPLACED);
    fake.write('screenshots/b.png', REPLACED);
    fake.write('screenshots/manifest.json', await manifestFor({ 'a.png': ORIGINAL, 'b.png': REPLACED }));
    await s.sync();

    expect(s.reads.formats).toEqual(['files']);
    expect(s.enqueued).toEqual([id]);
    expect(screenshotSummaryOf(s.tabAt(PROOF_PATH))).toMatchObject({ total: 2, tampered: 1 });
  });

  it('keeps the proof, its content and the source match as one snapshot of the files on disk after the screenshots change', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL }, { 'valid.js': 'ok' });
    await s.folder.openFolder(fake.handle());
    await s.drain();
    const before = s.tabAt(PROOF_PATH);
    expect(before.associatedSourceMismatch).toBeUndefined();

    // 同じ走査で proof も書き換わる: 取り込み直しはディスクの proof を読み、古い本文を使い回さない
    fake.write('screenshots/a.png', REPLACED);
    fake.write(PROOF_PATH, TAMPERED);
    await s.sync();
    await vi.waitFor(() => expect(s.tabAt(PROOF_PATH).proofData?.content).toBe('TAMPERED CONTENT'));
    await s.drain();

    const after = s.tabAt(PROOF_PATH);
    expect(after.id).toBe(before.id);
    expect(after.proofData).toEqual(JSON.parse(TAMPERED));
    expect(after.verificationResult?.valid).toBe(false);
    expect(after.associatedSourceMismatch).toMatchObject({ kind: 'mismatch', severity: 'error' });
    expect(screenshotSummaryOf(after)?.tampered).toBe(1);
  });

  it("checks a proof added while watching against the folder's screenshots", async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    await s.folder.openFolder(fake.handle());
    await s.drain();
    const firstId = s.tabAt(PROOF_PATH).id;

    fake.write('added_proof.json', VALID);
    await s.sync();
    await vi.waitFor(() => expect(s.waiting.size).toBe(1));

    const added = s.tabAt('added_proof.json');
    expect(added.screenshots?.map((shot) => shot.filename)).toEqual(['a.png']);
    // スクショの判定が変わらない proof の追加では、ほかの proof を検証し直さない
    expect(s.enqueued.filter((id) => id === firstId)).toHaveLength(1);
  });

  it('checks a proof that appears together with screenshots/ against those screenshots even when they are read before the proof is', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submission', { 'readme.txt': 'hello' });
    await s.folder.openFolder(fake.handle());

    // 提出物一式を後から置く: proof と screenshots/ が同じ走査で現れる。proof の取り込み (監視の走査の後の
    // 2 回目の getFile) だけを、スクショを読み終えるまで止める
    let release!: () => void;
    const proofReadReleased = new Promise<void>((r) => (release = r));
    fake.beforeGetFile = (path, call) => (path === 'added_proof.json' && call === 2 ? proofReadReleased : undefined);
    fake.write('added_proof.json', VALID);
    fake.write('screenshots/manifest.json', await manifestFor({ 'a.png': ORIGINAL }));
    fake.write('screenshots/a.png', ORIGINAL);
    await s.scan();
    await vi.waitFor(() => expect(() => s.tabAt('screenshots/a.png')).not.toThrow());
    expect(() => s.tabAt('added_proof.json')).toThrow();

    release();
    await s.folder.whenSettled();
    await s.drain();

    const added = s.tabAt('added_proof.json');
    expect(added.screenshots?.map((shot) => shot.filename)).toEqual(['a.png']);
    expect(screenshotSummaryOf(added)).toMatchObject({ total: 1, tampered: 0, missing: 0 });
  });

  // 1 回の走査で、変わったファイルは 監視の走査 (+1)・タブの取り込み直し (+2) の順に読まれる。取り込み直しだけを
  // 一時的な読み取りの失敗にする
  it.each([
    ['the screenshot image', 'screenshots/a.png'],
    ['the manifest', 'screenshots/manifest.json'],
  ])('keeps the verdict on the screenshots when the change of %s cannot be read', async (_what, failingPath) => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    await s.folder.openFolder(fake.handle());
    await s.drain();
    const id = s.tabAt(PROOF_PATH).id;

    if (failingPath === 'screenshots/a.png') fake.write('screenshots/a.png', REPLACED);
    else fake.write('screenshots/manifest.json', await manifestFor({ 'a.png': REPLACED }));
    const failAt = fake.getFileCount(failingPath) + 2;
    let failures = 0;
    fake.beforeGetFile = (path, call) => {
      if (path !== failingPath || call !== failAt) return;
      failures++;
      throw new DOMException('busy', 'NotReadableError');
    };
    await s.sync();

    expect(failures).toBe(1);
    expect(s.enqueued).toEqual([id]);
    const tab = s.tabAt(PROOF_PATH);
    expect(tab.status).not.toBe('error');
    expect(screenshotSummaryOf(tab)).toMatchObject({ total: 1, tampered: 0, missing: 0 });
  });

  it('checks the screenshots on the next successful watch scan after a failed read, without another change notification', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    await s.folder.openFolder(fake.handle());
    await s.drain();
    const id = s.tabAt(PROOF_PATH).id;

    fake.write('screenshots/a.png', REPLACED);
    const failAt = fake.getFileCount('screenshots/a.png') + 2;
    fake.beforeGetFile = (path, call) => {
      if (path === 'screenshots/a.png' && call === failAt) throw new DOMException('busy', 'NotReadableError');
    };
    await s.sync();
    expect(screenshotSummaryOf(s.tabAt(PROOF_PATH))?.tampered).toBe(0);

    // 読めるようになった。ファイルは変わっていないので変化の通知は出ない
    await s.sync();

    expect(s.enqueued).toEqual([id]);
    const tab = s.tabAt(PROOF_PATH);
    expect(tab.status).toBe('error');
    expect(screenshotSummaryOf(tab)?.tampered).toBe(1);
  });

  it('treats a screenshots directory removed while watching as zero screenshots, not as a read failure', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    await s.folder.openFolder(fake.handle());
    await s.drain();
    const id = s.tabAt(PROOF_PATH).id;

    fake.remove('screenshots/a.png');
    fake.remove('screenshots/manifest.json');
    await s.sync();

    expect(s.enqueued).toEqual([id]);
    expect(s.tabAt(PROOF_PATH).screenshots).toEqual([]);
  });

  it('keeps the verdicts while the folder cannot be checked as a submission, and checks it on the next successful watch scan', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL }, { 'valid.js': 'ok' });
    await s.folder.openFolder(fake.handle());
    await s.drain();

    s.reads.failWith = new Error('worker is down');
    fake.write('screenshots/a.png', REPLACED);
    await s.sync();
    expect(screenshotSummaryOf(s.tabAt(PROOF_PATH))).toMatchObject({ total: 1, tampered: 0, missing: 0 });

    s.reads.failWith = null;
    await s.sync();
    expect(screenshotSummaryOf(s.tabAt(PROOF_PATH))?.tampered).toBe(1);
  });

  it('checks the folder only when a file changed', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    await s.folder.openFolder(fake.handle());
    await s.sync();
    await s.sync();

    expect(s.reads.formats).toEqual(['files']);
  });

  it('checks a proof added while watching as zero screenshots when the folder has no screenshots directory', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submission', { [PROOF_PATH]: VALID });
    await s.folder.openFolder(fake.handle());

    fake.write('added_proof.json', VALID);
    await s.sync();
    await vi.waitFor(() => expect(s.waiting.size).toBe(2));

    expect(s.tabAt('added_proof.json').screenshots).toEqual([]);
  });

  it('shows a screenshot image added while watching as an image tab', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    await s.folder.openFolder(fake.handle());

    fake.write('screenshots/b.png', REPLACED);
    await s.sync();
    await vi.waitFor(() => expect(() => s.tabAt('screenshots/b.png')).not.toThrow());

    const tab = s.tabAt('screenshots/b.png');
    expect(tab.isImage).toBe(true);
    expect(tab.isPlaintext).toBeFalsy();
  });
});

/** ステータスバーの表示 (`#queue-status`)。 */
function statusBarText(): string {
  return document.getElementById('queue-status')?.textContent ?? '';
}

/** 画像タブの中身 (バイト列を文字列にしたもの)。 */
async function imageTextOf(tab: VerifyTabState): Promise<string> {
  return new TextDecoder().decode(await (tab.imageBlob as Blob).arrayBuffer());
}

/**
 * 一時的な読み取りの失敗を「無い」「変わっていない」と取り違えない (#773)。#699 (監視の走査) と同じ考え方を、フォルダを開くときの読みと、監視で変わったファイルの読み込みにも通す。
 */
describe('transient read failures when opening a folder (#773)', () => {
  // 開くときは 一覧 (1)・取り込み (2) の順に読まれる
  it.each([
    ['the screenshot image', 'screenshots/a.png'],
    ['the manifest', 'screenshots/manifest.json'],
    ['another proof', 'b_proof.json'],
  ])(
    'leaves the screenshots of the proof unchecked instead of zero or missing when %s cannot be read, and shows the failure',
    async (_what, failingPath) => {
      const s = folderStack();
      const fake = await exportFolder({ 'a.png': ORIGINAL }, { 'b_proof.json': VALID });
      let failures = 0;
      fake.beforeGetFile = (path, call) => {
        if (path !== failingPath || call !== 2) return;
        failures++;
        throw new DOMException('busy', 'NotReadableError');
      };
      await s.folder.openFolder(fake.handle());

      expect(failures).toBe(1);
      const tab = s.tabAt(PROOF_PATH);
      expect(tab.screenshots).toBeUndefined();
      expect(screenshotSummaryOf(tab)).toBeUndefined();
      expect(statusBarText()).toContain(t('errors.folderSyncFailed'));
    }
  );

  it('checks the proof against the screenshots on the next successful watch scan after they could not be read when opening', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    fake.beforeGetFile = (path, call) => {
      if (path === 'screenshots/a.png' && call === 2) throw new DOMException('busy', 'NotReadableError');
    };
    await s.folder.openFolder(fake.handle());
    await s.drain();
    const id = s.tabAt(PROOF_PATH).id;

    await s.sync();
    await s.drain();

    expect(s.enqueued).toEqual([id]);
    expect(screenshotSummaryOf(s.tabAt(PROOF_PATH))).toMatchObject({ total: 1, tampered: 0, missing: 0 });
  });

  it('treats a folder without a screenshots directory as zero screenshots when opening it', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submission', { [PROOF_PATH]: VALID });
    await s.folder.openFolder(fake.handle());

    expect(s.tabAt(PROOF_PATH).screenshots).toEqual([]);
    expect(statusBarText()).not.toContain(t('errors.folderSyncFailed'));
  });

  it('loads a proof that could not be read when opening the folder on the next successful watch scan', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    // 一覧 (1) の後の、proof の取り込み (2) だけを失敗させる
    fake.beforeGetFile = (path, call) => {
      if (path === PROOF_PATH && call === 2) throw new DOMException('busy', 'NotReadableError');
    };
    await s.folder.openFolder(fake.handle());
    expect(() => s.tabAt(PROOF_PATH)).toThrow();
    expect(statusBarText()).toContain(t('errors.folderSyncFailed'));

    await s.sync();
    await vi.waitFor(() => expect(s.tabAt(PROOF_PATH).screenshots?.map((shot) => shot.filename)).toEqual(['a.png']));

    // 一覧には載った (= 監視の基準 #734 に入っている) ので、追加の通知とやり直しで二重に取り込まれない
    await s.sync();
    await s.sync();
    expect(document.querySelectorAll(`#file-list .file-item[data-filename="${PROOF_PATH}"]`)).toHaveLength(1);
    expect(s.enqueued).toHaveLength(1);
  });

  it('opens the folder without a file that cannot be listed, leaving the screenshots unchecked until that file comes in on the next successful watch scan', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL }, { 'b_proof.json': VALID });
    // 開くときの一覧 (strict の 1 回目と、飛ばして読み直す 2 回目) でだけ読めない
    fake.beforeGetFile = (path, call) => {
      if (path === 'b_proof.json' && call <= 2) throw new DOMException('busy', 'NotReadableError');
    };
    await s.folder.openFolder(fake.handle());

    // 開けるが、飛ばした proof がチェーン側の imageHash 集合から抜けているので、スクショの判定は確定しない
    expect(() => s.tabAt('b_proof.json')).toThrow();
    expect(s.tabAt(PROOF_PATH).screenshots).toBeUndefined();
    expect(statusBarText()).toContain(t('errors.folderSyncFailed'));
    await s.drain();

    // 飛ばした proof は監視の基準 (#734) に無いので追加として入り、照合の付け直しで両方の判定が揃う
    await s.sync();
    await vi.waitFor(() => expect(() => s.tabAt('b_proof.json')).not.toThrow());
    await s.folder.whenSettled();
    await s.drain();

    for (const path of [PROOF_PATH, 'b_proof.json']) {
      expect(screenshotSummaryOf(s.tabAt(path))).toMatchObject({ total: 1, tampered: 0, missing: 0 });
    }
  });
});

describe('transient read failures of files changed while watching (#773)', () => {
  /** 監視の走査 (+1) の後、`path` の取り込み (+2) だけを 1 回失敗させる。 */
  function failNextLoad(fake: FakeFolder, path: string): void {
    const failAt = fake.getFileCount(path) + 2;
    fake.beforeGetFile = (p, call) => {
      if (p === path && call === failAt) throw new DOMException('busy', 'NotReadableError');
    };
  }

  /** 監視の通知から始まった読み込み (await していない) が片付くまで待つ。 */
  async function settle(): Promise<void> {
    await new Promise((r) => setTimeout(r, 0));
  }

  it('loads a modified proof on the next successful watch scan after reading it failed, without another change', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submission', { [PROOF_PATH]: VALID });
    await s.folder.openFolder(fake.handle());
    await s.drain();

    fake.write(PROOF_PATH, TAMPERED);
    failNextLoad(fake, PROOF_PATH);
    await s.sync();
    await settle();
    expect(s.tabAt(PROOF_PATH).proofData?.content).toBe('ok');

    await s.sync();
    await vi.waitFor(() => expect(s.tabAt(PROOF_PATH).proofData?.content).toBe('TAMPERED CONTENT'));
  });

  it('loads a modified screenshot image on the next successful watch scan after reading it failed', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    await s.folder.openFolder(fake.handle());

    fake.write('screenshots/a.png', REPLACED);
    failNextLoad(fake, 'screenshots/a.png');
    await s.sync();
    await settle();
    expect(await imageTextOf(s.tabAt('screenshots/a.png'))).toBe('original image');

    await s.sync();
    await vi.waitFor(async () => expect(await imageTextOf(s.tabAt('screenshots/a.png'))).toBe('replaced image'));
  });

  it('adds a proof on the next successful watch scan after reading the added file failed', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submission', { [PROOF_PATH]: VALID });
    await s.folder.openFolder(fake.handle());

    fake.write('added_proof.json', VALID);
    failNextLoad(fake, 'added_proof.json');
    await s.sync();
    await settle();
    expect(() => s.tabAt('added_proof.json')).toThrow();
    expect(statusBarText()).toContain(t('errors.folderSyncFailed'));

    await s.sync();
    await vi.waitFor(() => expect(s.tabAt('added_proof.json').screenshots).toEqual([]));
  });

  it('adds a file whose first read failed when it is modified again before the next scan', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submission', { [PROOF_PATH]: VALID });
    await s.folder.openFolder(fake.handle());

    fake.write('added_proof.json', VALID);
    failNextLoad(fake, 'added_proof.json');
    await s.sync();
    await settle();

    // 次の走査では「変更」として通知される (監視のスナップショットには入っている)
    fake.write('added_proof.json', TAMPERED);
    await s.sync();
    await vi.waitFor(() => expect(s.tabAt('added_proof.json').proofData?.content).toBe('TAMPERED CONTENT'));
  });

  it('does not retry loading a file that was deleted after reading its change failed', async () => {
    const s = folderStack();
    const fake = new FakeFolder('submission', { [PROOF_PATH]: VALID, 'notes.txt': 'v1' });
    await s.folder.openFolder(fake.handle());

    fake.write('notes.txt', 'v2');
    failNextLoad(fake, 'notes.txt');
    await s.sync();
    await settle();
    fake.remove('notes.txt');
    const reads = fake.getFileCount('notes.txt');

    await s.sync();
    await settle();
    await s.sync();
    await settle();

    expect(fake.getFileCount('notes.txt')).toBe(reads);
  });
});

/** `entries` を詰めた ZIP のバイト列。 */
async function zipBytes(entries: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array' });
}

/** スクショを同梱しない ZIP と、`z.png` を同梱する ZIP。 */
const plainZip = () => zipBytes({ [PROOF_PATH]: VALID });
async function zipWithScreenshots(): Promise<Uint8Array> {
  return zipBytes({
    [PROOF_PATH]: VALID,
    'screenshots/manifest.json': await manifestFor({ 'z.png': ORIGINAL }),
    'screenshots/z.png': ORIGINAL,
  });
}
/** `sub.zip` の proof のタブのパス */
const ZIP_PROOF = `sub/${PROOF_PATH}`;

/**
 * フォルダの中の ZIP は、それだけで 1 つの提出物 (#1399)。スクショは同梱のものだけを見て、無ければ 0 枚。フォルダの
 * `screenshots/` は渡さないので、フォルダのスクショが変わっても・読めなくても、ZIP の proof は取り込み直さない。
 * 単独で開いたときと同じ判定になることは `folderZipContentsOnly.test.ts` が見る。
 */
describe('screenshots of a ZIP inside a watched folder (#1399)', () => {
  it('checks the proof of a ZIP with its own screenshots added while watching against the bundled screenshots', async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    await s.folder.openFolder(fake.handle());

    fake.write('sub.zip', await zipWithScreenshots());
    await s.sync();
    await vi.waitFor(() => expect(() => s.zipTabAt('sub.zip', ZIP_PROOF)).not.toThrow());

    expect(s.zipTabAt('sub.zip', ZIP_PROOF).screenshots?.map((shot) => shot.filename)).toEqual(['z.png']);
  });

  it.each([
    ['without screenshots', plainZip, []],
    ['with its own screenshots', zipWithScreenshots, ['z.png']],
  ])("does not re-check the proof of a ZIP %s after the folder's screenshots change", async (_what, zip, shots) => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    fake.write('sub.zip', await zip());
    await s.folder.openFolder(fake.handle());
    await s.drain();
    const before = s.zipTabAt('sub.zip', ZIP_PROOF);

    fake.write('screenshots/a.png', REPLACED);
    await s.sync();

    // フォルダに直接ある proof だけ、照合を付け直す
    expect(screenshotSummaryOf(s.tabAt(PROOF_PATH))?.tampered).toBe(1);
    const after = s.zipTabAt('sub.zip', ZIP_PROOF);
    expect(after.id).toBe(before.id);
    expect(after).toEqual(before);
    expect(after.screenshots?.map((shot) => shot.filename)).toEqual(shots);
  });

  it("checks the proof of a ZIP without screenshots as zero screenshots even while the folder's screenshots cannot be read", async () => {
    const s = folderStack();
    const fake = await exportFolder({ 'a.png': ORIGINAL });
    fake.write('sub.zip', await plainZip());
    fake.beforeGetFile = (path, call) => {
      if (path === 'screenshots/a.png' && call === 2) throw new DOMException('busy', 'NotReadableError');
    };
    await s.folder.openFolder(fake.handle());

    expect(s.tabAt(PROOF_PATH).screenshots).toBeUndefined();
    expect(s.zipTabAt('sub.zip', ZIP_PROOF).screenshots).toEqual([]);
  });
});
