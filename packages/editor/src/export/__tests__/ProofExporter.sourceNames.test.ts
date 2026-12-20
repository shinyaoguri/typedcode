/**
 * 書き出す ZIP のソース名 (#1180)。
 *
 * 自動で付けた番号が別のタブの実名と重なっても、全タブのソースが ZIP に残り、提出物の照合 (shared の
 * `matchSubmissionSources`) が全部を自分の proof と対にできる。名前は全タブの proof がそろってから決めるので、
 * 書き出しの途中で名前や言語を変えられても、proof に入れた `filename` / `language` とソース名がずれないことも見る。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import JSZip from 'jszip';
import { matchSubmissionSources, TypingProof } from '@typedcode/shared';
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

const { ProofExporter } = await import('../ProofExporter.js');

const components = { userAgent: 'ProofExporter source names test', language: 'en' } as unknown as FingerprintComponents;
const SAVED: PersistOutcome = { idbOk: true, sessionStorageOk: true };

class InProcessPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  addEventListener(): void {}
  postMessage(message: Parameters<typeof handleWorkerRequest>[0]): void {
    void handleWorkerRequest(message).then((data) => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}

/** `content` (1 文字) を打った typing-proof@1 のタブ */
async function makeTab(filename: string, content: string): Promise<TabState> {
  const typingProof = new TypingProof();
  await typingProof.initializeV1({
    mode: 'casual',
    fingerprintComponents: components,
    anchor: { type: 'none' },
    externalWorker: new InProcessPoswWorker() as unknown as Worker,
  });
  await typingProof.recordLanguageSet('c');
  await typingProof.recordEvent({
    type: 'contentChange',
    inputType: 'insertText',
    data: content,
    rangeOffset: 0,
    rangeLength: 0,
  });
  return {
    id: `tab-${content}`,
    filename,
    language: 'c',
    typingProof,
    model: { getValue: () => content } as unknown as TabState['model'],
    createdAt: Date.now(),
    verificationState: 'skipped',
  } as unknown as TabState;
}

async function exportZip(tabs: TabState[]): Promise<JSZip> {
  const exporter = new ProofExporter();
  const blobs: Blob[] = [];
  exporter.setTabManager({
    getAllTabs: () => tabs,
    getActiveTab: () => tabs[0] ?? null,
    getActiveProof: () => tabs[0]?.typingProof ?? null,
    getTabSwitches: () => [],
    flushToIndexedDB: async () => SAVED,
  } as unknown as TabManager);
  (exporter as unknown as { downloadBlob: (blob: Blob) => void }).downloadBlob = (blob) => {
    blobs.push(blob);
  };
  await exporter.exportAllTabsAsZip();
  return JSZip.loadAsync(await blobs[0]!.arrayBuffer());
}

/** ZIP の中のソース (`名前 -> 内容`) */
async function sourcesIn(zip: JSZip): Promise<Record<string, string>> {
  const names = Object.keys(zip.files).filter((name) => name.endsWith('.c'));
  return Object.fromEntries(
    await Promise.all(names.map(async (n) => [n, await zip.file(n)!.async('string')] as const))
  );
}

/** ZIP を検証側と同じ関数で照合した結果 (proof の名前 → 状態) */
async function pairStatuses(zip: JSZip): Promise<Record<string, string>> {
  const proofNames = Object.keys(zip.files).filter((name) => /_proof(_\d+)?\.json$/.test(name));
  const report = matchSubmissionSources({
    proofs: await Promise.all(
      proofNames.map(async (path) => ({ path, ...JSON.parse(await zip.file(path)!.async('string')) }))
    ),
    sources: Object.entries(await sourcesIn(zip)).map(([path, text]) => ({
      path,
      bytes: new TextEncoder().encode(text),
    })),
  });
  return Object.fromEntries(report.pairs.map((p) => [p.proofPath, p.status]));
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

describe('ProofExporter source names in the ZIP (#1180)', () => {
  it.each([
    ['after', ['main.c', 'main.c', 'main_1.c'], { 'main.c': 'a', 'main_2.c': 'b', 'main_1.c': 'c' }],
    ['before', ['main_1.c', 'main.c', 'main.c'], { 'main_1.c': 'a', 'main.c': 'b', 'main_2.c': 'c' }],
  ])(
    'keeps the source of every tab when main_1.c is listed %s two main.c tabs',
    async (_label, filenames, expected) => {
      const zip = await exportZip(await Promise.all(filenames.map((name, i) => makeTab(name, 'abc'[i]!))));

      expect(await sourcesIn(zip)).toEqual(expected);
    }
  );

  it('writes sources the submission check pairs with their own proofs', async () => {
    const zip = await exportZip([
      await makeTab('main.c', 'a'),
      await makeTab('main.c', 'b'),
      await makeTab('main_1.c', 'c'),
    ]);

    expect(await pairStatuses(zip)).toEqual({
      'main_proof.json': 'match',
      'main_proof_1.json': 'match',
      'main_1_proof.json': 'match',
    });
  });

  it('names a source after the filename its proof carries even if the tab is renamed while the next tab is exported', async () => {
    const first = await makeTab('main.c', 'a');
    const second = await makeTab('other.c', 'b');
    // 1 つ目の proof が確定した後、2 つ目の署名待ちの間に 1 つ目の名前を変える
    second.signedCheckpointService = {
      waitForFlush: async () => {
        first.filename = 'renamed.c';
        return { outcome: 'complete', flushed: true, remaining: 0, attached: 0, abandoned: 0 };
      },
    } as unknown as NonNullable<TabState['signedCheckpointService']>;

    const zip = await exportZip([first, second]);

    expect(await pairStatuses(zip)).toEqual({ 'main_proof.json': 'match', 'other_proof.json': 'match' });
  });

  it('names a source after the language its proof carries even if the tab language is changed while its proof is signed', async () => {
    const tab = await makeTab('main.c', 'a');
    // proof の言語はチェーンの最後の languageSet で決まる。署名待ちの間にタブの言語だけが変わっても、proof は c のまま
    tab.signedCheckpointService = {
      waitForFlush: async () => {
        tab.language = 'python';
        return { outcome: 'complete', flushed: true, remaining: 0, attached: 0, abandoned: 0 };
      },
    } as unknown as NonNullable<TabState['signedCheckpointService']>;

    const zip = await exportZip([tab]);

    expect(await pairStatuses(zip)).toEqual({ 'main_proof.json': 'match' });
  });
});
