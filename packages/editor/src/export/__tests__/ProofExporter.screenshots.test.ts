/**
 * 書き出す ZIP に入れる画像の範囲 (#1181 / #1215)。
 *
 * 画像はセッションで 1 つの置き場 (IndexedDB) に入り、撮影はそのとき開いている全タブに記録される。閉じたタブだけが
 * 記録した画像を ZIP に入れると、ZIP のどの証明にも裏付けが無く、検証 Web と verify-cli が改ざんとして不合格にする。
 * ZIP に入れるのは、書き出した証明のどれかが `screenshotCapture` に記録した画像と、その明細だけ。
 *
 * 端末から読むところ (`SessionStorageService` の `getScreenshotsByIds` / `getScreenshotsBySession`) だけを差し替え、
 * ScreenshotTracker と ScreenshotStorageService は実物を通す。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { TypingProof } from '@typedcode/shared';
import type { FingerprintComponents, StoredScreenshotData } from '@typedcode/shared';
import type { SessionStorageService } from '../../services/SessionStorageService.js';
import { ScreenshotTracker } from '../../tracking/ScreenshotTracker.js';
import type { PersistOutcome, TabManager, TabState } from '../../ui/tabs/TabManager.js';

vi.mock('../../services/TurnstileService.js', () => ({
  isTurnstileConfigured: () => false,
  loadTurnstileScript: async (): Promise<void> => {},
  performTurnstileVerification: async () => ({ success: true, attestation: null }),
}));

vi.mock('../../ui/components/ExportProgressDialog.js', () => ({
  ExportProgressDialog: class {
    show(): void {}
    hide(): void {}
    updatePhase(): void {}
    updateProgress(): void {}
    showDrainProgress(): void {}
    getTurnstileContainer(): HTMLElement | null {
      return null;
    }
  },
}));

vi.mock('../../i18n/index.js', () => ({
  t: (key: string) => key,
}));

const { ProofExporter } = await import('../ProofExporter.js');

const components = { userAgent: 'ProofExporter screenshots test', language: 'en' } as unknown as FingerprintComponents;
const displayInfo = { width: 1920, height: 1080, devicePixelRatio: 1, displaySurface: 'monitor' };
const SAVED: PersistOutcome = { idbOk: true, sessionStorageOk: true };

const ONLY_A = 'a'.repeat(64);
const ONLY_B = 'b'.repeat(64);
const SHARED = 'c'.repeat(64);

/** 撮影の記録と、端末に保存した画像をつなぐキー */
const keyOf = (imageHash: string): string => `key-${imageHash.slice(0, 4)}`;

/** 指定した撮影だけを記録したタブ。`storageKey` は、キーの無い記録を作るときだけ渡す */
async function makeTab(
  filename: string,
  imageHashes: readonly string[],
  storageKey: (imageHash: string) => string = keyOf
): Promise<TabState> {
  const typingProof = new TypingProof();
  await typingProof.initializeV2({ mode: 'casual', fingerprintComponents: components, anchor: { type: 'none' } });
  await typingProof.recordLanguageSet('c');
  for (const imageHash of imageHashes) {
    await typingProof.recordEvent({
      type: 'screenshotCapture',
      data: {
        imageHash,
        captureType: 'periodic',
        timestamp: 1,
        displayInfo,
        storageKey: storageKey(imageHash),
        fileSizeBytes: 5,
      },
    });
  }
  return {
    id: filename,
    filename,
    language: 'c',
    typingProof,
    model: { getValue: () => '' },
    createdAt: 0,
    verificationState: 'skipped',
  } as unknown as TabState;
}

/** 端末に保存されている撮影 1 枚。画像の中身は、どの撮影かが分かる文字列 */
function storedShot(imageHash: string, order: number, sessionId = 'session-1'): StoredScreenshotData {
  return {
    id: keyOf(imageHash),
    sessionId,
    imageHash,
    imageBlob: new Blob([`image ${imageHash.slice(0, 4)} ${order}`], { type: 'image/jpeg' }),
    captureType: 'periodic',
    timestamp: order * 1000,
    createdAt: Date.UTC(2026, 0, 1, 0, 0, order),
    displayInfo,
    eventSequence: order,
  };
}

interface ManifestEntry {
  index: number;
  filename: string;
  imageHash: string;
}

/** タブを書き出し、ZIP の画像 (ファイル名 → 中身) と明細、README を返す */
async function exportTabs(tabs: TabState[], readShots: () => StoredScreenshotData[]) {
  const getScreenshotsByIds = vi.fn(async (ids: readonly string[]) => readShots().filter(({ id }) => ids.includes(id)));
  const getScreenshotsBySession = vi.fn(async (sessionId: string) =>
    readShots().filter((shot) => shot.sessionId === sessionId)
  );
  const tracker = new ScreenshotTracker({
    getScreenshotsByIds,
    getScreenshotsBySession,
  } as unknown as SessionStorageService);
  tracker.setSessionId('session-1');

  const exporter = new ProofExporter();
  const downloads: Blob[] = [];
  exporter.setScreenshotTracker(tracker);
  exporter.setTabManager({
    getAllTabs: () => tabs,
    getActiveTab: () => tabs[0] ?? null,
    getActiveProof: () => tabs[0]?.typingProof ?? null,
    getTabSwitches: () => [],
    flushToIndexedDB: async () => SAVED,
  } as unknown as TabManager);
  (exporter as unknown as { downloadBlob: (blob: Blob) => void }).downloadBlob = (blob) => {
    downloads.push(blob);
  };
  await exporter.exportAllTabsAsZip();

  const zip = await JSZip.loadAsync(await downloads[0]!.arrayBuffer());
  const images = new Map<string, string>();
  for (const entry of Object.values(zip.files)) {
    if (entry.name.endsWith('.jpg')) images.set(entry.name, await entry.async('string'));
  }
  const manifestFile = zip.file('screenshots/manifest.json');
  const manifest = manifestFile
    ? (JSON.parse(await manifestFile.async('string')) as { totalScreenshots: number; screenshots: ManifestEntry[] })
    : null;
  return {
    entryNames: Object.keys(zip.files),
    images,
    manifest,
    readme: await zip.file('README.md')!.async('string'),
    reads: getScreenshotsByIds.mock.calls.length + getScreenshotsBySession.mock.calls.length,
  };
}

beforeEach(() => {
  vi.stubGlobal('document', { getElementById: () => null });
  vi.stubGlobal('window', { location: { hostname: 'unit-test.local' } });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ProofExporter screenshots in the ZIP (#1181)', () => {
  const stored = [storedShot(ONLY_A, 1), storedShot(SHARED, 2), storedShot(ONLY_B, 3)];

  it('includes the images recorded by any exported proof', async () => {
    const tabs = [await makeTab('a.c', [ONLY_A, SHARED]), await makeTab('b.c', [SHARED, ONLY_B])];

    const { images, manifest } = await exportTabs(tabs, () => stored);

    expect(manifest?.screenshots.map((shot) => shot.imageHash)).toEqual([ONLY_A, SHARED, ONLY_B]);
    expect(images.size).toBe(3);
  });

  it('leaves out an image that no exported proof records, from both the images and the manifest', async () => {
    const { images, manifest } = await exportTabs([await makeTab('b.c', [SHARED, ONLY_B])], () => stored);

    expect(manifest?.screenshots.map((shot) => shot.imageHash)).toEqual([SHARED, ONLY_B]);
    expect([...images.values()]).toEqual(['image cccc 2', 'image bbbb 3']);
  });

  it('includes the images that a reopened tab recorded in an earlier session', async () => {
    const acrossSessions = [
      storedShot(ONLY_A, 1, 'session-0'),
      storedShot(ONLY_B, 2, 'session-0'),
      storedShot(SHARED, 3),
    ];

    const { images, manifest } = await exportTabs([await makeTab('a.c', [ONLY_A, SHARED])], () => acrossSessions);

    expect(manifest?.screenshots.map((shot) => shot.imageHash)).toEqual([ONLY_A, SHARED]);
    expect([...images.values()]).toEqual(['image aaaa 1', 'image cccc 3']);
  });

  it('includes an image of the current session whose record has no storage key', async () => {
    const { manifest } = await exportTabs([await makeTab('b.c', [ONLY_B], () => '')], () => stored);

    expect(manifest?.screenshots.map((shot) => shot.imageHash)).toEqual([ONLY_B]);
  });

  it('counts only the included images in the manifest index, the manifest total and the README', async () => {
    const { manifest, readme } = await exportTabs([await makeTab('b.c', [SHARED, ONLY_B])], () => stored);

    expect(manifest?.screenshots.map((shot) => shot.index)).toEqual([0, 1]);
    expect(manifest?.totalScreenshots).toBe(2);
    expect(readme).toContain('**Total Screenshots:** 2');
  });

  it('adds neither images nor a manifest when no exported proof records a capture', async () => {
    const { entryNames, readme } = await exportTabs([await makeTab('b.c', [])], () => stored);

    expect(entryNames.filter((name) => name.startsWith('screenshots'))).toEqual([]);
    expect(readme).toContain('**Total Screenshots:** 0');
  });

  it('builds the images and the manifest from a single read of the stored screenshots', async () => {
    // 2 回目に読むと、その間に保存された撮影が増えている
    let reads = 0;
    const growing = () => (reads++ === 0 ? stored.slice(0, 2) : stored);

    const result = await exportTabs([await makeTab('a.c', [ONLY_A, SHARED, ONLY_B])], growing);

    expect(result.reads).toBe(1);
    expect([...result.images.keys()]).toEqual(
      result.manifest?.screenshots.map((shot) => `screenshots/${shot.filename}`)
    );
  });
});
