// @vitest-environment happy-dom
/**
 * フォルダの中の ZIP は、その ZIP の中身だけで判定する (#1399 / #1281)。
 *
 * 以前は、スクリーンショットを同梱しない ZIP の proof にフォルダの `screenshots/` を渡していた (#742 / #786)。同じ ZIP を単独で
 * 開いたときと結論が変わるので外した (2026-12-26 の決定)。期待値は、どの例でも「その ZIP だけを投入したとき」の結果そのもの。
 *
 * 組み立ては `folderStack` (実物のコントローラ群)。proof のチェーンは検証に通らない (イベントを足している) が、画像の判定は
 * チェーンの検証と独立に決まる。
 */

import { sha256HexOfBytes, type StoredEvent } from '@typedcode/shared';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { summarizeTabScreenshots } from '../../services/screenshotSummary.js';
import type { VerifyTabState } from '../../types.js';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

type Files = Record<string, string | Uint8Array>;

const enc = new TextEncoder();
const GENUINE = enc.encode('genuine image');
const FORGED = enc.encode('forged image');
const OTHER = enc.encode('other image');

/** チェーンに `image` の撮影を記録した proof (VALID にイベントを 1 つ足したもの) */
async function proofCapturing(image: Uint8Array): Promise<string> {
  const proof = JSON.parse(VALID);
  const events = proof.proof.events as StoredEvent[];
  events.push({
    ...events[events.length - 1],
    sequence: events.length,
    type: 'screenshotCapture',
    data: { imageHash: await sha256HexOfBytes(image) },
  } as unknown as StoredEvent);
  return JSON.stringify(proof);
}

/** `screenshots/` の manifest と画像 1 枚 (manifest の imageHash は画像の実ハッシュ) */
async function screenshotsDir(filename: string, image: Uint8Array): Promise<Files> {
  const entry = { index: 0, filename, imageHash: await sha256HexOfBytes(image), eventSequence: 1, timestamp: 10 };
  return {
    'screenshots/manifest.json': JSON.stringify({ version: '1.0', totalScreenshots: 1, screenshots: [entry] }),
    [`screenshots/${filename}`]: image,
  };
}

async function zipBytes(entries: Files): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array' });
}

/** タブの判定: 検証の結果・画像の一覧と集計・同梱ソースの照合・行の状態・授業の一覧 */
function verdictOf(tab: VerifyTabState) {
  const events = (tab.proofData?.proof?.events ?? []) as StoredEvent[];
  return {
    status: tab.status,
    valid: tab.verificationResult?.valid,
    screenshots: tab.screenshots?.map(({ filename, verified, tampered, missing }) => ({
      filename,
      verified,
      tampered,
      missing,
    })),
    summary: summarizeTabScreenshots({ screenshots: tab.screenshots, events }),
    source: tab.associatedSourceMismatch?.kind,
    // 授業の教材の照合 (`.tcclass`) に使う一覧 (`attachments.json`)
    classSubmission: tab.classSubmission,
  };
}

/** `zip` だけを投入したときの判定 */
async function verdictAlone(zip: Uint8Array) {
  stopAllWatching();
  mountVerifyIndexHtml();
  const s = folderStack();
  await s.importFile(new File([zip.slice()], 'sub.zip'));
  await s.drain();
  const tabs = s.tabManager.getAllTabs().filter((tab) => tab.proofData);
  expect(tabs).toHaveLength(1);
  return verdictOf(tabs[0]!);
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

describe('a ZIP inside a folder is judged by its own contents only (#1399)', () => {
  const CASES: Array<[label: string, zip: () => Promise<Files>, folder: () => Promise<Files>]> = [
    [
      'a ZIP without screenshots next to a screenshots/ that holds the image its proof recorded',
      async () => ({ 'sub_proof.json': await proofCapturing(GENUINE) }),
      () => screenshotsDir('a.png', GENUINE),
    ],
    [
      'a ZIP without screenshots next to a screenshots/ whose image was replaced',
      async () => ({ 'sub_proof.json': await proofCapturing(GENUINE), 'valid.js': 'ok' }),
      () => screenshotsDir('a.png', FORGED),
    ],
    [
      'a ZIP with its own screenshots next to another screenshots/ and another proof',
      async () => ({ 'sub_proof.json': await proofCapturing(GENUINE), ...(await screenshotsDir('z.png', GENUINE)) }),
      async () => ({ ...(await screenshotsDir('a.png', FORGED)), 'other_proof.json': await proofCapturing(OTHER) }),
    ],
    [
      'a ZIP whose source does not match its proof',
      async () => ({ 'sub_proof.json': VALID, 'valid.js': 'not the verified content' }),
      async () => ({ 'valid.js': 'ok' }),
    ],
    [
      'a ZIP with its own list of class materials',
      async () => ({ 'sub_proof.json': VALID, 'attachments.json': '{"materials":"in the ZIP"}' }),
      async () => ({ 'attachments.json': '{"materials":"in the folder"}' }),
    ],
  ];

  it.each(CASES)(
    'gives the same result as the ZIP opened alone when the folder has %s',
    async (_label, zip, folder) => {
      const bytes = await zipBytes(await zip());
      const s = folderStack();
      await s.folder.openFolder(new FakeFolder('submission', { ...(await folder()), 'sub.zip': bytes }).handle());
      await s.drain();
      const inFolder = verdictOf(s.zipTabAt('sub.zip', 'sub/sub_proof.json'));

      expect(inFolder).toEqual(await verdictAlone(bytes));
    }
  );

  it('gives a ZIP added while watching the same result as the ZIP opened alone', async () => {
    const bytes = await zipBytes({ 'sub_proof.json': await proofCapturing(GENUINE) });
    const s = folderStack();
    const fake = new FakeFolder('submission', await screenshotsDir('a.png', GENUINE));
    await s.folder.openFolder(fake.handle());
    fake.write('sub.zip', bytes);
    await s.sync();
    await vi.waitFor(() => expect(() => s.zipTabAt('sub.zip', 'sub/sub_proof.json')).not.toThrow());
    await s.drain();
    const inFolder = verdictOf(s.zipTabAt('sub.zip', 'sub/sub_proof.json'));

    expect(inFolder.screenshots).toEqual([]);
    expect(inFolder).toEqual(await verdictAlone(bytes));
  });

  it('judges the screenshots of the folder only by the proofs placed directly in it, not by the proof of a ZIP', async () => {
    const s = folderStack();
    await s.folder.openFolder(
      new FakeFolder('submission', {
        ...(await screenshotsDir('a.png', GENUINE)),
        'other_proof.json': await proofCapturing(OTHER),
        'sub.zip': await zipBytes({ 'sub_proof.json': await proofCapturing(GENUINE) }),
      }).handle()
    );

    // a.png を記録したのは ZIP の proof だけ。フォルダに直接ある proof の提出物としては、記録の無い画像
    expect(s.tabAt('other_proof.json').screenshots?.[0]).toMatchObject({ filename: 'a.png', tampered: true });
  });
});
