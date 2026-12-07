/**
 * typing-proof@1 のタブの export (#935 / 受け入れ条件 e)。
 *
 * - `exportProofV1` で出し、`mode` / `language` / `content` を export 時の値で上書きしない
 *   (root とチェーンの `languageSet` に束縛された値で、上書きは検証器の `declarations` 検査で落ちる)
 * - 正直な proof の自己検証は「検証に失敗」を出さない (仕様別の検証器を使う)
 * - 改ざんした proof の自己検証は失敗を出す
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import JSZip from 'jszip';
import { TypingProof } from '@typedcode/shared';
import type { FingerprintComponents } from '@typedcode/shared';
import type { PersistOutcome, TabManager, TabState } from '../../ui/tabs/TabManager.js';
import { handleWorkerRequest } from '../../workers/poswWorker.js';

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
  t: (key: string, params?: { count?: number }) => (params?.count === undefined ? key : `${key}(${params.count})`),
}));

const { ProofExporter } = await import('../ProofExporter.js');

const components = { userAgent: 'ProofExporter v1 test', language: 'en' } as unknown as FingerprintComponents;

class InProcessPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  addEventListener(): void {}
  postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    void handleWorkerRequest(message).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}

/** 'c' で始め、'abc' を打ち、'python' に切り替えた typing-proof@1 のタブ (タブの表示上の言語は最後の 'python') */
async function makeV1Tab(): Promise<TabState> {
  const typingProof = new TypingProof();
  await typingProof.initializeV1({
    mode: 'casual',
    fingerprintComponents: components,
    anchor: { type: 'none' },
    externalWorker: new InProcessPoswWorker() as unknown as Worker,
  });
  await typingProof.recordLanguageSet('c');
  let at = 0;
  for (const ch of 'abc') {
    await typingProof.recordEvent({
      type: 'contentChange',
      inputType: 'insertText',
      data: ch,
      rangeOffset: at,
      rangeLength: 0,
    });
    at += 1;
  }
  await typingProof.recordLanguageSet('python');
  return {
    id: 'tab-1',
    filename: 'tab-1.py',
    language: 'python',
    typingProof,
    model: { getValue: () => 'abc' } as unknown as TabState['model'],
    createdAt: Date.now(),
    verificationState: 'skipped',
  } as unknown as TabState;
}

const SAVED: PersistOutcome = { idbOk: true, sessionStorageOk: true };

function createExporter(tab: TabState) {
  const exporter = new ProofExporter();
  const notifications: string[] = [];
  const downloads: Blob[] = [];
  exporter.setCallbacks({ onNotification: (message) => notifications.push(message) });
  exporter.setTabManager({
    getAllTabs: () => [tab],
    getActiveTab: () => tab,
    getActiveProof: () => tab.typingProof,
    getTabSwitches: () => [],
    flushToIndexedDB: async () => SAVED,
  } as unknown as TabManager);
  (exporter as unknown as { downloadBlob: (blob: Blob) => void }).downloadBlob = (blob) => {
    downloads.push(blob);
  };
  return { exporter, notifications, downloads };
}

async function proofInZip(blob: Blob): Promise<Record<string, unknown>> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const name = Object.keys(zip.files).find((file) => file.endsWith('_proof.json'))!;
  return JSON.parse(await zip.file(name)!.async('string')) as Record<string, unknown>;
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

describe('ProofExporter with a typing-proof@1 tab (#935)', () => {
  it('keeps mode and language the proof carries instead of overwriting them with the exporter state', async () => {
    const tab = await makeV1Tab();
    const { exporter, downloads } = createExporter(tab);
    exporter.setMode('class'); // proof の mode は casual のまま (root に束縛されている)
    tab.language = 'c'; // タブの表示上の言語が proof の最後の languageSet と違っても、proof の値を使う

    await exporter.exportAllTabsAsZip();
    const proof = await proofInZip(downloads[0]!);

    expect(proof.kind).toBe('typing-proof');
    expect(proof.mode).toBe('casual');
    expect(proof.language).toBe('python');
  });

  it('writes the README for typing-proof@1 (1,000 PoSW iterations) when the archive holds only typing-proof@1 proofs (#937)', async () => {
    const tab = await makeV1Tab();
    const { exporter, downloads } = createExporter(tab);

    await exporter.exportAllTabsAsZip();
    const zip = await JSZip.loadAsync(await downloads[0]!.arrayBuffer());
    const readmes = await Promise.all(['README.md', 'README.ja.md'].map((name) => zip.file(name)!.async('string')));

    for (const readme of readmes) {
      expect(readme).toContain('1,000 (typing-proof@1) |');
      expect(readme).not.toContain('10,000');
    }
  });

  it('reports an honest typing-proof@1 proof as verified, not as a verification failure', async () => {
    const tab = await makeV1Tab();
    const { exporter, notifications } = createExporter(tab);

    await exporter.exportAllTabsAsZip();

    expect(notifications).toEqual(['export.zipSuccessVerified(1)']);
  });
});
