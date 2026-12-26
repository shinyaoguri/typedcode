/**
 * 書き出す ZIP への教材の一覧と生成物の同梱 (ADR-0715 / #1258、system-spec §5.2.2)。
 *
 * 授業・課題の作業スペースでは、main が注入する resolver がタブの教材と最後の実行の生成物を返す。教材のある問題のタブが
 * 1 つでもあれば、ZIP に `attachments.json` と `outputs/<ソースの名前>/` を入れる。無ければ ZIP の並びは今までと同じ。
 * 生成物は合計 5 MiB まで入れ、入り切らないタブの分は入れずに一覧と通知に残す (書き出しは止めない)。一覧には、生成物を
 * 作った実行のソースの SHA-256 を書き、提出したソースとは別の版の生成物を採点側が見分けられるようにする。
 */

import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest';
import JSZip from 'jszip';
import {
  MAX_CLASS_OUTPUTS_TOTAL_BYTES,
  TypingProof,
  computeHash,
  sourceSha256,
  type ClassAttachments,
} from '@typedcode/shared';
import type { FingerprintComponents } from '@typedcode/shared';
import type { PersistOutcome, TabManager, TabState } from '../../ui/tabs/TabManager.js';
import type { ClassAttachmentSource } from '../ProofExporter.js';
import { getI18n } from '../../i18n/index.js';
import type { SupportedLocale } from '../../i18n/types.js';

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

const { ProofExporter } = await import('../ProofExporter.js');

const components: FingerprintComponents = {
  userAgent: 'Mozilla/5.0 (ClassAttachments Test)',
  language: 'en',
  languages: ['en'],
  platform: 'TestOS',
  hardwareConcurrency: 4,
  deviceMemory: 8,
  screen: {
    width: 1440,
    height: 900,
    availWidth: 1440,
    availHeight: 860,
    colorDepth: 24,
    pixelDepth: 24,
    devicePixelRatio: 2,
  },
  timezone: 'UTC',
  timezoneOffset: 0,
  canvas: 'mock-canvas',
  webgl: { vendor: 'Mock', renderer: 'Mock' },
  fonts: ['Arial'],
  cookieEnabled: true,
  doNotTrack: 'unspecified',
  maxTouchPoints: 0,
};

const enc = new TextEncoder();

/** `content` を 1 文字ずつ打ったタブを作る (proof が valid になるよう、チェーンとバッファを一致させる)。 */
async function makeTab(filename: string, content: string): Promise<TabState> {
  const typingProof = new TypingProof();
  await typingProof.initialize(await computeHash(JSON.stringify(components, null, 0)), components);
  let typed = '';
  for (const ch of content) {
    await typingProof.recordEvent({
      type: 'contentChange',
      inputType: 'insertText',
      data: ch,
      rangeOffset: typed.length,
      rangeLength: 0,
    });
    typed += ch;
  }
  return {
    id: `tab-${filename}`,
    filename,
    language: 'c',
    typingProof,
    model: { getValue: () => content } as unknown as TabState['model'],
    createdAt: Date.now(),
    verificationState: 'unverified',
  } as unknown as TabState;
}

const SAVED: PersistOutcome = { idbOk: true, sessionStorageOk: true };
const MATERIAL = { path: 'input.txt', size: 9, sha256: sourceSha256('10\n20\n30\n') };

/** 問題 `problemId` のタブの材料 (教材は既定で 1 つ、生成物は `run`) */
function source(problemId: string, run: ClassAttachmentSource['run'], materials = [MATERIAL]): ClassAttachmentSource {
  return { classId: 'week-5', problemId, materials, run };
}

const runOf = (source: string, files: Record<string, string | Uint8Array>): ClassAttachmentSource['run'] => ({
  files: Object.entries(files).map(([path, bytes]) => ({
    path,
    bytes: typeof bytes === 'string' ? enc.encode(bytes) : bytes,
  })),
  source,
});

interface Exported {
  zip: JSZip;
  notifications: { message: string; notice?: string }[];
}

/** タブを書き出して、ダウンロードした ZIP と通知を返す。`sources` を渡したときだけ resolver を注入する */
async function exportZip(tabs: TabState[], sources?: Record<string, ClassAttachmentSource | null>): Promise<Exported> {
  const exporter = new ProofExporter();
  const blobs: Blob[] = [];
  const notifications: Exported['notifications'] = [];
  exporter.setTabManager({
    getAllTabs: () => tabs,
    getActiveTab: () => tabs[0] ?? null,
    getActiveProof: () => tabs[0]?.typingProof ?? null,
    getTabSwitches: () => [],
    flushToIndexedDB: async () => SAVED,
  } as unknown as TabManager);
  exporter.setCallbacks({ onNotification: (message, notice) => void notifications.push({ message, notice }) });
  if (sources) exporter.setClassAttachmentResolver((tab) => sources[tab.id] ?? null);
  (exporter as unknown as { downloadBlob: (blob: Blob) => void }).downloadBlob = (blob) => {
    blobs.push(blob);
  };
  await exporter.exportAllTabsAsZip();
  expect(blobs).toHaveLength(1);
  return { zip: await JSZip.loadAsync(await blobs[0]!.arrayBuffer()), notifications };
}

const entries = (zip: JSZip): string[] =>
  Object.keys(zip.files)
    .filter((name) => !zip.files[name]!.dir)
    .sort();

async function manifestOf(zip: JSZip): Promise<ClassAttachments> {
  return JSON.parse(await zip.file('attachments.json')!.async('string')) as ClassAttachments;
}

/** PoSW Web Worker のスタブ (node 環境には Worker が無い)。PoSW の値はこのテストの関心ではない。 */
class MockPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  postMessage(message: Record<string, unknown>): void {
    queueMicrotask(() => {
      if (!this.onmessage || message.type !== 'compute-posw') return;
      this.onmessage({
        data: {
          type: 'posw-result',
          requestId: message.requestId,
          iterations: message.iterations,
          nonce: 'mock-nonce',
          intermediateHash: 'mock-intermediate-hash',
          computeTimeMs: 1,
        },
      } as MessageEvent);
    });
  }

  terminate(): void {}
}

beforeEach(() => {
  vi.stubGlobal('Worker', MockPoswWorker);
  vi.stubGlobal('document', { getElementById: () => null });
  vi.stubGlobal('window', { location: { hostname: 'unit-test.local' } });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ProofExporter class attachments in the ZIP (#1258)', () => {
  it('lists every tab of a problem with materials and puts its outputs under outputs/<source>/', async () => {
    const tabs = [await makeTab('p1.c', 'a'), await makeTab('hello.c', 'b')];

    const { zip } = await exportZip(tabs, {
      'tab-p1.c': source('p1', runOf('a', { 'result.txt': 'top\n', 'output/result.txt': 'sum=60\n' })),
      'tab-hello.c': source('hello', null, []),
    });

    expect(await zip.file('outputs/p1.c/result.txt')!.async('string')).toBe('top\n');
    expect(await zip.file('outputs/p1.c/output/result.txt')!.async('string')).toBe('sum=60\n');
    expect(await manifestOf(zip)).toEqual({
      schema: 'tcclass-attachments/2',
      tabs: [
        {
          proof: 'p1_proof.json',
          source: 'p1.c',
          classId: 'week-5',
          problemId: 'p1',
          materials: [MATERIAL],
          outputs: {
            status: 'included',
            sourceSha256: sourceSha256('a'),
            files: [
              { path: 'result.txt', size: 4 },
              { path: 'output/result.txt', size: 7 },
            ],
          },
        },
      ],
    });
  });

  it('writes the same files as before when no tab belongs to a problem with materials', async () => {
    const tabs = [await makeTab('p1.c', 'a'), await makeTab('extra.c', 'b')];

    const before = await exportZip(tabs);
    const after = await exportZip(tabs, {
      'tab-p1.c': source('p1', runOf('a', { 'output/result.txt': 'x' }), []),
      'tab-extra.c': null,
    });

    // 教材の同梱 (#1258) より前の並び
    const layout = ['README.ja.md', 'README.md', 'extra.c', 'extra_proof.json', 'p1.c', 'p1_proof.json'];
    expect(entries(before.zip)).toEqual(layout);
    expect(entries(after.zip)).toEqual(layout);
    expect(await after.zip.file('README.md')!.async('string')).not.toContain('attachments.json');
  });

  it('records the source of the run, so outputs of a run before the last edit are told apart', async () => {
    const tabs = [await makeTab('p1.c', 'edited')];

    const { zip } = await exportZip(tabs, { 'tab-p1.c': source('p1', runOf('before', { 'output/r.txt': '1' })) });

    const { outputs } = (await manifestOf(zip)).tabs[0]!;
    expect(outputs).toMatchObject({ sourceSha256: sourceSha256('before') });
    expect(outputs).not.toMatchObject({ sourceSha256: sourceSha256('edited') });
  });

  it('still downloads the ZIP when the outputs go over the limit, and names the omitted tab in the list and the notification', async () => {
    const tabs = [await makeTab('p1.c', 'a'), await makeTab('p2.c', 'b')];
    const big = new Uint8Array(MAX_CLASS_OUTPUTS_TOTAL_BYTES / 2 + 1);

    const { zip, notifications } = await exportZip(tabs, {
      'tab-p1.c': source('p1', runOf('a', { 'output/big.bin': big })),
      'tab-p2.c': source('p2', runOf('b', { 'output/big.bin': big })),
    });

    expect(entries(zip).filter((name) => name.startsWith('outputs/'))).toEqual(['outputs/p1.c/output/big.bin']);
    expect((await manifestOf(zip)).tabs.map((tab) => tab.outputs.status)).toEqual(['included', 'omitted']);
    expect(notifications).toEqual([{ message: expect.stringContaining('p2.c'), notice: 'class-outputs-omitted' }]);
  });

  it.each<[SupportedLocale, string]>([
    ['ja', '（ソースや画像との照合は行っていません）。生成物が合計 5 MiB を超えるため、p2.c の生成物は'],
    ['en', '(not compared with the source files or images). The run outputs of p2.c are not in the ZIP'],
  ])('joins the omitted outputs to the verification result as the next sentence in %s', async (locale, joined) => {
    const before = getI18n().getLocale();
    onTestFinished(() => getI18n().setLocale(before));
    getI18n().setLocale(locale);
    const tabs = [await makeTab('p1.c', 'a'), await makeTab('p2.c', 'b')];
    const big = new Uint8Array(MAX_CLASS_OUTPUTS_TOTAL_BYTES / 2 + 1);

    const { notifications } = await exportZip(tabs, {
      'tab-p1.c': source('p1', runOf('a', { 'output/big.bin': big })),
      'tab-p2.c': source('p2', runOf('b', { 'output/big.bin': big })),
    });

    expect(notifications).toEqual([{ message: expect.stringContaining(joined), notice: 'class-outputs-omitted' }]);
  });

  it('lists the attachments in both READMEs', async () => {
    const tabs = [await makeTab('p1.c', 'a')];

    const { zip } = await exportZip(tabs, { 'tab-p1.c': source('p1', runOf('a', { 'output/result.txt': 'x' })) });

    for (const readme of ['README.md', 'README.ja.md']) {
      const text = await zip.file(readme)!.async('string');
      expect(text).toContain('`attachments.json`');
      expect(text).toContain('`outputs/p1.c/output/result.txt`');
    }
  });
});
