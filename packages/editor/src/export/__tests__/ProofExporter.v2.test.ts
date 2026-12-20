/**
 * typing-proof@2 のタブの export (#1175)。
 *
 * - `exportProofV2` で出し、`mode` / `language` を export 時の値で上書きしない (typing-proof@1 と同じ)
 * - 書き出した proof のどのイベントも `posw` を持たず、ダウンロード後の自己検証を通る
 * - ZIP の README は PoSW に触れない
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { TypingProof } from '@typedcode/shared';
import type { ExportedProofV2, FingerprintComponents } from '@typedcode/shared';
import { unknownEdit } from '../../editor/unknownEdit.js';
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
  t: (key: string, params?: { count?: number }) => (params?.count === undefined ? key : `${key}(${params.count})`),
}));

const { ProofExporter } = await import('../ProofExporter.js');

const components = { userAgent: 'ProofExporter v2 test', language: 'en' } as unknown as FingerprintComponents;
const SAVED: PersistOutcome = { idbOk: true, sessionStorageOk: true };

/** 'c' で始めて 'ab' を打ち、'python' に切り替えた typing-proof@2 のタブ */
async function makeTab(): Promise<TabState> {
  const typingProof = new TypingProof();
  await typingProof.initializeV2({ mode: 'casual', fingerprintComponents: components, anchor: { type: 'none' } });
  await typingProof.recordLanguageSet('c');
  for (const [rangeOffset, data] of [...'ab'].entries()) {
    await typingProof.recordEvent({
      type: 'contentChange',
      inputType: 'insertText',
      data,
      rangeOffset,
      rangeLength: 0,
      edit: unknownEdit(typingProof.nextEditGroup()),
    });
  }
  await typingProof.recordLanguageSet('python');
  return {
    id: 'tab-1',
    filename: 'tab-1.py',
    language: 'c', // 画面の言語が proof の最後の languageSet と違っても、proof の値を使う
    typingProof,
    model: { getValue: () => 'ab' },
    createdAt: 0,
    verificationState: 'skipped',
  } as unknown as TabState;
}

/** タブを書き出し、ZIP の中身と通知を返す */
async function exportTab(tab: TabState) {
  const exporter = new ProofExporter();
  const notifications: string[] = [];
  const downloads: Blob[] = [];
  exporter.setMode('class'); // proof の mode は casual のまま (root に束縛されている)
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
  await exporter.exportAllTabsAsZip();
  const zip = await JSZip.loadAsync(await downloads[0]!.arrayBuffer());
  const read = (name: string) => zip.file(name)!.async('string');
  const proofName = Object.keys(zip.files).find((file) => file.endsWith('_proof.json'))!;
  return {
    notifications,
    proof: JSON.parse(await read(proofName)) as ExportedProofV2,
    readmes: [await read('README.md'), await read('README.ja.md')],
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

describe('ProofExporter with a typing-proof@2 tab (#1175)', () => {
  it('writes the typing-proof@2 proof with its own mode and language, and no posw in any event', async () => {
    const { proof } = await exportTab(await makeTab());

    expect([proof.kind, proof.specVersion, proof.mode, proof.language]).toEqual([
      'typing-proof',
      2,
      'casual',
      'python',
    ]);
    expect(proof.proof.events.filter((event) => 'posw' in event)).toEqual([]);
  });

  it('reports an honest typing-proof@2 proof as verified after the download', async () => {
    const { notifications } = await exportTab(await makeTab());

    expect(notifications).toEqual(['export.zipSuccessVerified(1)']);
  });

  it('writes READMEs that describe typing-proof@2 and never mention PoSW', async () => {
    const { readmes } = await exportTab(await makeTab());

    for (const readme of readmes) {
      expect(readme).toContain('(typing-proof@2)');
      expect(readme).not.toMatch(/posw/i);
    }
  });
});
