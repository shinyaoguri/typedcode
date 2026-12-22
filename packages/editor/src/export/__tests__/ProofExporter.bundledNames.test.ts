/**
 * ZIP に editor が入れる付属ファイル (`README.md`・`README.ja.md`・`tab-switches.json`・`attachments.json`) と同じ名前の
 * タブの書き出し (#1283)。
 *
 * ソースの名前はいつも言語の拡張子で終わる (`LANGUAGE_FILE_EXTENSIONS` / `txt`。`.md` と `.json` は無い) ので、
 * `README.md` のタブは `README.md.txt` になり、付属ファイルに上書きされない。書き出した ZIP を、verify-cli と検証 Web が
 * 使うのと同じ関数で読んで確かめる。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import JSZip from 'jszip';
import {
  LANGUAGE_FILE_EXTENSIONS,
  TypingProof,
  computeHash,
  extractSubmissionSourcesFromZip,
  matchSubmissionSources,
  sourceSha256,
} from '@typedcode/shared';
import type { FingerprintComponents } from '@typedcode/shared';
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

const { ProofExporter } = await import('../ProofExporter.js');

const BUNDLED = ['README.md', 'README.ja.md', 'tab-switches.json', 'attachments.json'] as const;
/** 表の全言語と、表に無い言語 (自己申告の任意文字列) */
const LANGUAGES = [...Object.keys(LANGUAGE_FILE_EXTENSIONS), 'markdown', 'json'];
const SAVED: PersistOutcome = { idbOk: true, sessionStorageOk: true };

const CONTENT = 'x';

/** `CONTENT` を打ったタブ */
async function makeTab(filename: string, language: string): Promise<TabState> {
  const typingProof = new TypingProof();
  await typingProof.initialize(await computeHash('bundled-names-test'), {} as FingerprintComponents);
  await typingProof.recordEvent({
    type: 'contentChange',
    inputType: 'insertText',
    data: CONTENT,
    rangeOffset: 0,
    rangeLength: 0,
  });
  return {
    id: `${filename}:${language}`,
    filename,
    language,
    typingProof,
    model: { getValue: () => CONTENT },
  } as unknown as TabState;
}

/** 付属ファイルが 4 つとも入る条件 (教材のあるタブ・タブの切替) で書き出す */
async function exportZip(tab: TabState): Promise<ArrayBuffer> {
  const exporter = new ProofExporter();
  const blobs: Blob[] = [];
  exporter.setTabManager({
    getAllTabs: () => [tab],
    getActiveTab: () => tab,
    getActiveProof: () => tab.typingProof,
    getTabSwitches: () => [{ timestamp: 1, fromTabId: null, toTabId: tab.id }],
    flushToIndexedDB: async () => SAVED,
  } as unknown as TabManager);
  exporter.setClassAttachmentResolver(() => ({
    classId: 'week-5',
    problemId: 'p1',
    materials: [{ path: 'input.txt', size: 1, sha256: sourceSha256('1') }],
    run: null,
  }));
  (exporter as unknown as { downloadBlob: (blob: Blob) => void }).downloadBlob = (blob) => void blobs.push(blob);
  await exporter.exportAllTabsAsZip();
  expect(blobs).toHaveLength(1);
  return await blobs[0]!.arrayBuffer();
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

describe('ProofExporter tabs named like a file the editor bundles (#1283)', () => {
  it.each(BUNDLED)(
    'keeps the source of a tab named %s next to the bundled file, and the verifier pairs it, in every language',
    async (filename) => {
      for (const language of LANGUAGES) {
        const buffer = await exportZip(await makeTab(filename, language));
        const zip = await JSZip.loadAsync(buffer);

        const proofPath = Object.keys(zip.files).find((name) => /_proof\.json$/.test(name))!;
        const proof = JSON.parse(await zip.file(proofPath)!.async('string'));
        const report = matchSubmissionSources({
          proofs: [{ path: proofPath, ...proof }],
          sources: await extractSubmissionSourcesFromZip(buffer),
        });

        expect([language, report.pairs.map((pair) => pair.status), report.orphanSources]).toEqual([
          language,
          ['match'],
          [],
        ]);
        for (const name of BUNDLED) expect(await zip.file(name)!.async('string')).not.toBe(CONTENT);
      }
    }
  );
});
