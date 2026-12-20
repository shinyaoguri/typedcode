/**
 * ZIP の README が案内する、画像の明細と証明の突き合わせ方の固定 (#1236)。
 *
 * README は ZIP を受け取った人が手で照合するときの手順書で、検証アプリも CLI も読まない。実物と食い違っても検証は
 * 通ってしまうので、書き出した ZIP の README に書いてあるとおりにたどって、実物の明細と証明がつながることを見る。
 *
 * 撮影の記録・端末への保存 (fake-indexeddb)・書き出しは実物を通す。1 枚の画像が証明ごとに別の番号のイベントになる形を
 * 作るため、イベントの数が違う 2 つのタブを開いたまま撮る。
 */

import { IDBFactory } from 'fake-indexeddb';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type FingerprintComponents, type ScreenshotManifest, type StoredEvent, TypingProof } from '@typedcode/shared';
import { setStorageNamespace } from '../../core/storageKeys.js';
import { SessionStorageService } from '../../services/SessionStorageService.js';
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

const components = { userAgent: 'README screenshots test', language: 'en' } as unknown as FingerprintComponents;
const displayInfo = { width: 1920, height: 1080, devicePixelRatio: 1, displaySurface: 'monitor' };
const SAVED: PersistOutcome = { idbOk: true, sessionStorageOk: true };
const FIRST = 'a'.repeat(64);
const SECOND = 'b'.repeat(64);

/** README のファイル名と、明細の節・手順の節の見出し */
const READMES = [
  ['README.md', '### Manifest File', '### Verification Process'],
  ['README.ja.md', '### マニフェストファイル', '### 検証プロセス'],
] as const;

interface ExportedZip {
  readmes: Map<string, string>;
  manifest: ScreenshotManifest;
  /** 証明ごとのイベント */
  proofs: StoredEvent[][];
}

async function makeTab(filename: string, languageChanges: readonly string[]): Promise<TabState> {
  const typingProof = new TypingProof();
  await typingProof.initializeV2({ mode: 'casual', fingerprintComponents: components, anchor: { type: 'none' } });
  for (const language of languageChanges) await typingProof.recordLanguageSet(language);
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

/** 2 つのタブを開いたまま画面を 2 回撮影して書き出し、ZIP の中身を返す */
async function captureTwiceAndExport(session: SessionStorageService): Promise<ExportedZip> {
  const tabs = [await makeTab('a.c', ['c']), await makeTab('b.c', ['python', 'c'])];
  const tracker = new ScreenshotTracker(session);
  tracker.setSessionId((await session.createSession()).sessionId);
  const recorded: Promise<unknown>[] = [];
  tracker.setCallback((event) => {
    for (const { typingProof } of tabs) recorded.push(typingProof.recordEvent({ type: event.type, data: event.data }));
  });
  const capture = tracker as unknown as {
    handleCapture(blob: Blob, hash: string, type: string, info: typeof displayInfo): Promise<void>;
  };
  for (const imageHash of [FIRST, SECOND]) {
    await capture.handleCapture(new Blob([imageHash], { type: 'image/jpeg' }), imageHash, 'periodic', displayInfo);
  }
  await Promise.all(recorded);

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
  const read = (name: string): Promise<string> => zip.file(name)!.async('string');
  const proofNames = Object.keys(zip.files).filter((name) => name.endsWith('_proof.json'));
  return {
    readmes: new Map(await Promise.all(READMES.map(async ([name]) => [name, await read(name)] as const))),
    manifest: JSON.parse(await read('screenshots/manifest.json')),
    proofs: await Promise.all(proofNames.map(async (name) => JSON.parse(await read(name)).proof.events)),
  };
}

/** 見出しから次の見出し・区切り線までの本文 */
function section(readme: string, heading: string): string {
  const start = readme.indexOf(heading);
  expect(start, `the README has the section "${heading}"`).toBeGreaterThanOrEqual(0);
  return readme.slice(start + heading.length).split(/\n(?:#{2,3} |---\n)/)[0]!;
}

function manifestExample(readme: string, heading: string): ScreenshotManifest {
  return JSON.parse(/```json\n([\s\S]*?)\n```/.exec(section(readme, heading))![1]!);
}

/** 入れ子も含めた全部のキー (`screenshots[].filename` の形) */
function keyPaths(value: unknown, prefix = ''): string[] {
  if (Array.isArray(value)) return [...new Set(value.flatMap((item) => keyPaths(item, `${prefix}[]`)))];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return [path, ...keyPaths(child, path)];
  });
}

/** 撮影の時刻を TIMESTAMP に置き換えたファイル名 */
function namingRule({ filename, createdAt }: ScreenshotManifest['screenshots'][number]): string {
  return filename.replace(new Date(createdAt).toISOString().replace(/[:.]/g, '-'), 'TIMESTAMP');
}

function valueAt(source: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown> | null)?.[key], source);
}

describe('the README of an exported ZIP on matching screenshots with the proofs (#1236)', () => {
  let session: SessionStorageService;
  let zip: ExportedZip;

  beforeEach(async () => {
    globalThis.indexedDB = new IDBFactory();
    setStorageNamespace('');
    vi.stubGlobal('document', { getElementById: () => null });
    vi.stubGlobal('window', { location: { hostname: 'unit-test.local' } });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    session = new SessionStorageService();
    await session.initialize();
    zip = await captureTwiceAndExport(session);
  });

  afterEach(() => {
    session.close();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(READMES)('%s: following its steps finds every manifest entry in every proof', (name, _example, process) => {
    const steps = section(zip.readmes.get(name)!, process).split('\n');
    const lookup = steps.filter((line) => line.includes('`screenshotCapture`'));
    expect(lookup, 'one step says which event to look for').toHaveLength(1);
    // 手順の文に書いてある順に、イベントの種類・イベントの項目・明細の項目
    const [type, eventField, entryField] = [...lookup[0]!.matchAll(/`([^`]+)`/g)].map((match) => match[1]!);

    const found = zip.manifest.screenshots.map((entry) =>
      zip.proofs.map(
        (events) =>
          events.filter((event) => event.type === type && valueAt(event, eventField!) === valueAt(entry, entryField!))
            .length
      )
    );

    expect(found, 'two captures, each recorded once in both proofs').toEqual([
      [1, 1],
      [1, 1],
    ]);
  });

  it.each(READMES)('%s: its steps do not send the reader to eventSequence', (name, _example, process) => {
    expect(section(zip.readmes.get(name)!, process)).not.toContain('eventSequence');
  });

  it.each(READMES)('%s: its manifest example has the same keys as the exported manifest', (name, example) => {
    const keys = keyPaths(manifestExample(zip.readmes.get(name)!, example));

    expect(keys.sort()).toEqual(keyPaths(zip.manifest).sort());
  });

  it.each(READMES)('%s: its file names and eventSequence are the ones an export really has', (name, example) => {
    const readme = zip.readmes.get(name)!;
    const [shown] = manifestExample(readme, example).screenshots;
    const [actual] = zip.manifest.screenshots;

    expect(shown!.eventSequence).toBe(actual!.eventSequence);
    expect(namingRule(shown!)).toBe(namingRule(actual!));
    expect(readme, 'the naming rule').toContain(`\`${namingRule(actual!)}\``);
  });
});
