// @vitest-environment happy-dom
/**
 * フォルダ内の 2 つの ZIP のタブのパスが重なる (#974)。
 *
 * `sub.zip` の中の `inner/p_proof.json` と、`sub/inner.zip` の中の `p_proof.json` は、どちらもタブのパスが
 * `sub/inner/p_proof.json` になる。旧実装はサイドバーの ZIP 側のパスの表をタブのパスだけで引いていたので、後から
 * 入った方が上書きし、一方の ZIP の変更・削除が別の ZIP のタブを書き換える取り違えが起きた。
 *
 * タブはパスではなく中身で見分ける (どの ZIP から開いたかを引く手段に頼らない)。
 * 組み立ては `folderStack` (実物のコントローラ群)。フォルダは FSA のハンドルの fake (`FakeFolder`)。
 */

import { sha256HexOfBytes } from '@typedcode/shared';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerifyTabState } from '../../types.js';
import { FakeFolder } from './fakeFolder.js';
import { folderStack, stopAllWatching, VALID } from './folderStack.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const enc = new TextEncoder();
const PROOF = 'p_proof.json';
/** 本文だけを書き換えた proof。中身で `sub.zip` のタブと見分ける */
const OUTER = JSON.stringify({ ...JSON.parse(VALID), content: 'OUTER CONTENT' });
const EMPTY_MANIFEST = JSON.stringify({ version: '1.0', totalScreenshots: 0, screenshots: [] });

async function zipBytes(entries: Record<string, string | Uint8Array>): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(entries)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array' });
}

/** スクショを同梱する ZIP (`z.png`。manifest どおりの画像) */
async function zipWithScreenshots(proof: string): Promise<Uint8Array> {
  const image = enc.encode('bundled image');
  const manifest = JSON.stringify({
    version: '1.0',
    exportedAt: new Date(1_000_000).toISOString(),
    totalScreenshots: 1,
    screenshots: [
      {
        index: 0,
        filename: 'z.png',
        imageHash: await sha256HexOfBytes(image),
        captureType: 'periodic',
        eventSequence: 1,
        timestamp: 10,
        createdAt: 1_000_000,
        displayInfo: {},
        fileSizeBytes: image.length,
      },
    ],
  });
  return zipBytes({ [PROOF]: proof, 'screenshots/manifest.json': manifest, 'screenshots/z.png': image });
}

type Stack = ReturnType<typeof folderStack>;

/** 本文が `content` の proof のタブ (1 つだけのはず) */
function proofTabWith(s: Stack, content: string): VerifyTabState {
  const tabs = s.tabManager.getAllTabs().filter((tab) => tab.proofData?.content === content);
  expect(tabs).toHaveLength(1);
  return tabs[0]!;
}

/** `sub.zip` (スクショの同梱なし) と `sub/inner.zip` (同梱あり) が同じタブのパスを持つフォルダを開く */
async function openOverlapping() {
  const s = folderStack();
  const fake = new FakeFolder('submissions', {
    'screenshots/manifest.json': EMPTY_MANIFEST,
    'sub.zip': await zipBytes({ [`inner/${PROOF}`]: OUTER }),
    'sub/inner.zip': await zipWithScreenshots(VALID),
  });
  await s.folder.openFolder(fake.handle());
  const outer = proofTabWith(s, 'OUTER CONTENT');
  const inner = proofTabWith(s, 'ok');
  expect(outer.screenshots).toEqual([]);
  expect(inner.screenshots?.map((shot) => shot.filename)).toEqual(['z.png']);
  return { s, fake, outer: outer.id, inner: inner.id };
}

function enqueuedTimes(s: Stack, id: string): number {
  return s.enqueued.filter((enqueued) => enqueued === id).length;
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

describe('two ZIPs in a watched folder whose tabs share a path (#974)', () => {
  it("keeps each tab with its own content and screenshots after the folder's screenshots change", async () => {
    const { s, fake, outer, inner } = await openOverlapping();
    const before = [enqueuedTimes(s, outer), enqueuedTimes(s, inner)];

    fake.write('screenshots/manifest.json', `${EMPTY_MANIFEST}\n`);
    await s.sync();

    // ZIP はそれだけで 1 つの提出物なので、フォルダのスクショが変わっても取り込み直さない (#1399)
    expect([enqueuedTimes(s, outer), enqueuedTimes(s, inner)]).toEqual(before);
    expect(s.tabManager.getTab(outer)?.proofData?.content).toBe('OUTER CONTENT');
    expect(s.tabManager.getTab(outer)?.screenshots).toEqual([]);
    expect(s.tabManager.getTab(inner)?.proofData?.content).toBe('ok');
    expect(s.tabManager.getTab(inner)?.screenshots?.map((shot) => shot.filename)).toEqual(['z.png']);
  });

  it('keeps the tab of the other ZIP after one ZIP is deleted', async () => {
    const { s, fake, outer, inner } = await openOverlapping();

    fake.remove('sub/inner.zip');
    await s.sync();

    expect(s.tabManager.getTab(inner)).toBeFalsy();
    expect(s.tabManager.getTab(outer)?.proofData?.content).toBe('OUTER CONTENT');
  });

  it('replaces only the tab of the ZIP that changes', async () => {
    const { s, fake, outer, inner } = await openOverlapping();

    fake.write('sub.zip', await zipBytes({ [`inner/${PROOF}`]: OUTER.replace('OUTER CONTENT', 'NEW CONTENT') }));
    await s.sync();
    await vi.waitFor(() => expect(proofTabWith(s, 'NEW CONTENT')).toBeDefined());

    expect(s.tabManager.getTab(outer)).toBeFalsy();
    expect(s.tabManager.getTab(inner)?.proofData?.content).toBe('ok');
  });
});
