// @vitest-environment happy-dom
/**
 * チャートの重ね表示とライトボックスに出る画像は、表示中のタブの提出物のものだけ (#1284)。
 *
 * 以前は画面全体で 1 つの ScreenshotService が画像を持ち、提出物を開くたびに最後に開いたものへ置き換わっていた。
 * スクリーンショットの ID (`ss-<manifest の index>`) は提出物をまたいで重なるので、前に開いた学生のタブに、後から開いた
 * 学生の画像が出た。ここでは同じ ID・同じファイル名の画像を持つ 2 つの提出物で見る。
 *
 * 組み立ては本物の AppController (index.html・コントローラ・検証キュー)。差し替えるのは Worker (同じスレッドで動かす) と
 * 統合グラフの描画 (happy-dom の canvas では描けない) だけ。グラフ上の点へのホバー・クリックは、最後の描画に渡された画像で
 * グラフのコールバックを呼んで表す。`URL.createObjectURL` / `revokeObjectURL` は記録し、画面に出ている URL を中身まで辿る。
 */

import { sha256HexOfBytes } from '@typedcode/shared';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IntegratedChart, type IntegratedChartOptions } from '../../charts/IntegratedChart.js';
import type { VerifyScreenshot, VerifyTabState } from '../../types.js';
import { AppController } from '../AppController.js';
import { FakeFolder } from './fakeFolder.js';
import { VALID } from './folderStack.js';
import { inProcessWorkerClass } from './inProcessWorker.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

/** AppController の内側のうち、テストが操作の入口と状態の読み取りに使うもの */
interface AppInternals {
  tabManager: { getAllTabs(): VerifyTabState[] };
  verificationQueue: { terminate(): void };
  chartController: { getIntegratedChart(): IntegratedChart; getSeekbarController(): { destroy(): void } };
  folderController: {
    openFolder(handle: FileSystemDirectoryHandle): Promise<void>;
    whenSettled(): Promise<void>;
    syncManager: { forceSync(): Promise<void>; stopWatching(): void };
  };
  handleFilesSelected(files: File[]): Promise<void>;
  handleFileSelect(id: string): void;
  handleFileRemove(id: string): void;
  handleFolderRemove(folderId: string): void;
  sidebar: { getFileIdsInFolderTree(folderId: string): string[] };
}

type Entries = Record<string, string | Uint8Array>;

const enc = new TextEncoder();

let app: AppInternals;
/** 作られてまだ解放されていない Object URL -> 画像の本体 */
let liveUrls: Map<string, Blob>;
/** 解放されたものも含む、作られた Object URL -> 画像の本体 */
let createdUrls: Map<string, Blob>;
/** 最後に統合グラフへ渡された画像 (= いまグラフに並んでいる点) */
let chartScreenshots: VerifyScreenshot[];

/** 画像 1 枚ごとに中身の文字列を変えた `screenshots/`。ID とファイル名は提出物をまたいで重なる */
async function screenshotEntries(images: string[]): Promise<Entries> {
  const entries: Entries = {};
  const manifest = [];
  for (const [index, image] of images.entries()) {
    const filename = `shot-${index}.png`;
    entries[`screenshots/${filename}`] = enc.encode(image);
    manifest.push({
      index,
      filename,
      imageHash: await sha256HexOfBytes(enc.encode(image)),
      captureType: 'periodic',
      eventSequence: 1,
      timestamp: 10 + index,
      createdAt: 1_000_000,
      displayInfo: {},
      fileSizeBytes: image.length,
    });
  }
  entries['screenshots/manifest.json'] = JSON.stringify({
    version: '1.0',
    exportedAt: new Date(1_000_000).toISOString(),
    totalScreenshots: images.length,
    screenshots: manifest,
  });
  return entries;
}

const proofFile = (stem: string) => ({
  [`${stem}_proof.json`]: JSON.stringify({ ...JSON.parse(VALID), filename: stem }),
});

async function openZip(name: string, stems: string[], images: string[]): Promise<void> {
  const zip = new JSZip();
  const entries: Entries = Object.assign({}, ...stems.map(proofFile), await screenshotEntries(images));
  for (const [path, content] of Object.entries(entries)) zip.file(path, content);
  await app.handleFilesSelected([new File([await zip.generateAsync({ type: 'arraybuffer' })], name)]);
  await settled();
}

async function openFolder(stem: string, images: string[]): Promise<FakeFolder> {
  const folder = new FakeFolder('folder', { ...proofFile(stem), ...(await screenshotEntries(images)) });
  await app.folderController.openFolder(folder.handle());
  await settled();
  return folder;
}

/** 監視を 1 回回し、スクリーンショットの読み直しと検証の終わりまで待つ */
async function syncFolder(): Promise<void> {
  await app.folderController.syncManager.forceSync();
  await app.folderController.whenSettled();
  await settled();
}

async function settled(): Promise<void> {
  await vi.waitFor(
    () => {
      if (app.tabManager.getAllTabs().some((tab) => tab.status === 'pending' || tab.status === 'verifying')) {
        throw new Error('still verifying');
      }
    },
    { timeout: 30_000, interval: 10 }
  );
}

function tabIdOf(stem: string): string {
  const tab = app.tabManager.getAllTabs().find((t) => t.filename.startsWith(stem) && t.proofData);
  if (!tab) throw new Error(`no proof tab for ${stem}`);
  return tab.id;
}

/** 答案を開き、画像の点が並ぶ統合グラフを出す (初めに出るのは帯の図) */
const select = (stem: string) => {
  app.handleFileSelect(tabIdOf(stem));
  document.getElementById('tab-integrated')!.click();
};
const remove = (stem: string) => app.handleFileRemove(tabIdOf(stem));

function chartOptions(): IntegratedChartOptions {
  return (app.chartController.getIntegratedChart() as unknown as { options: IntegratedChartOptions }).options;
}

const hoverPoint = (index: number) => chartOptions().onScreenshotHover!(chartScreenshots[index]!, 0, 0);
const clickPoint = (index: number) => chartOptions().onScreenshotClick!(chartScreenshots[index]!);
const lightboxButton = (name: 'prev' | 'next') => document.querySelector<HTMLButtonElement>(`.lightbox-${name}`)!;

const overlayShown = () => document.querySelector('.screenshot-preview-overlay')!.classList.contains('visible');
const lightboxShown = () => !document.querySelector('.lightbox-overlay')!.classList.contains('hidden');

/** 画面の `<img>` に出ている画像の中身。解放済みの URL は読めないので例外にする */
async function shownImage(selector: string): Promise<string> {
  const url = document.querySelector<HTMLImageElement>(selector)!.getAttribute('src')!;
  const blob = liveUrls.get(url);
  if (!blob) throw new Error(`${selector} points at a URL that is not alive: ${url}`);
  return blob.text();
}
const overlayImage = () => shownImage('.screenshot-preview-image');
const lightboxImage = () => shownImage('.lightbox-image');

const textsOf = (urls: Map<string, Blob>) => Promise.all([...urls.values()].map((blob) => blob.text()));

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal(
    'Worker',
    inProcessWorkerClass({ evaluationTime: '2026-01-01T00:00:00.000Z', trustStagingKeys: false, trustBetaKeys: false })
  );
  liveUrls = new Map();
  createdUrls = new Map();
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    const url = `blob:test/${createdUrls.size}`;
    liveUrls.set(url, blob as Blob);
    createdUrls.set(url, blob as Blob);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void liveUrls.delete(url));
  chartScreenshots = [];
  vi.spyOn(IntegratedChart.prototype, 'draw').mockImplementation((_events, screenshots) => {
    chartScreenshots = screenshots;
  });
  mountVerifyIndexHtml();
  app = new AppController() as unknown as AppInternals;
});

afterEach(() => {
  app.folderController.syncManager.stopWatching();
  app.verificationQueue.terminate();
  app.chartController.getSeekbarController().destroy();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('images on the chart belong to the submission of the displayed tab (#1284)', () => {
  it('shows the images of ZIP A on its tab after ZIP B with the same screenshot ids was opened', async () => {
    await openZip('a.zip', ['alice'], ['A0', 'A1']);
    await openZip('b.zip', ['bob'], ['B0', 'B1', 'B2']);
    select('alice');

    expect(chartScreenshots.map((s) => s.id)).toEqual(['ss-0', 'ss-1']);
    hoverPoint(0);
    expect(await overlayImage()).toBe('A0');
    clickPoint(0);
    expect(await lightboxImage()).toBe('A0');
  });

  it('keeps showing the images of the folder on its tab after a ZIP with the same screenshot ids was opened', async () => {
    await openFolder('alice', ['F0', 'F1']);
    await openZip('b.zip', ['bob'], ['B0', 'B1']);
    select('alice');

    hoverPoint(1);
    expect(await overlayImage()).toBe('F1');
    clickPoint(1);
    expect(await lightboxImage()).toBe('F1');
  });

  it('walks only through the images of the displayed tab in the lightbox', async () => {
    await openZip('a.zip', ['alice'], ['A0', 'A1']);
    await openZip('b.zip', ['bob'], ['B0', 'B1', 'B2']);
    select('alice');
    clickPoint(0);

    lightboxButton('next').click();

    expect(await lightboxImage()).toBe('A1');
    expect(lightboxButton('next').disabled).toBe(true);
    expect(document.getElementById('lb-counter')!.textContent).toBe('2 / 2');
  });

  it('opens the clicked image even when the unsigned manifest gives two images the same id', async () => {
    await openZip('a.zip', ['alice'], ['A0', 'A1']);
    select('alice');
    chartScreenshots[1]!.id = chartScreenshots[0]!.id;

    clickPoint(1);

    expect(await lightboxImage()).toBe('A1');
  });
});

describe('releasing the images of a submission (#1284)', () => {
  it('releases an image only when the last tab of the submission is removed from the list', async () => {
    await openZip('a.zip', ['alice1', 'alice2'], ['A0']);
    select('alice1');
    hoverPoint(0);
    clickPoint(0);
    select('alice2');
    hoverPoint(0);
    expect(await textsOf(createdUrls), 'one URL is made per image and reused').toEqual(['A0']);

    remove('alice1');
    expect(await textsOf(liveUrls)).toEqual(['A0']);
    expect(await overlayImage()).toBe('A0');

    remove('alice2');
    expect(liveUrls.size).toBe(0);
  });

  it('keeps the images of the other submission when one submission is removed', async () => {
    await openZip('a.zip', ['alice'], ['A0']);
    await openZip('b.zip', ['bob'], ['B0']);
    select('alice');
    hoverPoint(0);
    select('bob');
    hoverPoint(0);
    expect(await textsOf(liveUrls)).toEqual(['A0', 'B0']);

    remove('alice');

    expect(await textsOf(liveUrls)).toEqual(['B0']);
    expect(await overlayImage()).toBe('B0');
  });

  it('releases the previous image when the watched folder replaces it, and shows the new one', async () => {
    const folder = await openFolder('alice', ['F0']);
    select('alice');
    hoverPoint(0);
    clickPoint(0);

    for (const [path, content] of Object.entries(await screenshotEntries(['F0 edited']))) folder.write(path, content);
    await syncFolder();

    // 「画面の記録」の一覧は、差し替わった画像をすぐ出す (#1442)
    expect(await textsOf(liveUrls)).toEqual(['F0 edited']);
    expect(lightboxShown(), 'the lightbox does not keep the replaced image').toBe(false);
    hoverPoint(0);
    expect(await overlayImage()).toBe('F0 edited');
  });
});

describe('opening the lightbox from a point (#1401)', () => {
  it('closes the preview of the clicked point at once', async () => {
    await openZip('a.zip', ['alice'], ['A0']);
    select('alice');
    hoverPoint(0);
    expect(overlayShown()).toBe(true);

    clickPoint(0);

    expect({ overlay: overlayShown(), lightbox: lightboxShown() }).toEqual({ overlay: false, lightbox: true });
  });
});

describe('images on screen when the displayed tab goes away (#1284)', () => {
  // 点を押すと重ね表示は閉じる (#1401) ので、両方が出ている状態は、押した後に点へ載せて作る
  const showBoth = () => {
    clickPoint(0);
    hoverPoint(0);
  };

  beforeEach(async () => {
    await openZip('a.zip', ['alice'], ['A0']);
    await openZip('b.zip', ['bob'], ['B0']);
    select('alice');
    showBoth();
    expect({ overlay: overlayShown(), lightbox: lightboxShown() }).toEqual({ overlay: true, lightbox: true });
  });

  it('closes the preview and the lightbox when another tab is selected', () => {
    select('bob');

    expect({ overlay: overlayShown(), lightbox: lightboxShown() }).toEqual({ overlay: false, lightbox: false });
  });

  it('closes the preview and the lightbox when the displayed tab is removed and another one takes over', () => {
    select('bob');
    select('alice');
    showBoth();

    remove('alice');

    expect({ overlay: overlayShown(), lightbox: lightboxShown() }).toEqual({ overlay: false, lightbox: false });
  });

  it('closes the preview and the lightbox when the last tab is removed', () => {
    remove('bob');
    expect({ overlay: overlayShown(), lightbox: lightboxShown() }).toEqual({ overlay: true, lightbox: true });

    remove('alice');

    expect({ overlay: overlayShown(), lightbox: lightboxShown() }).toEqual({ overlay: false, lightbox: false });
  });
});
