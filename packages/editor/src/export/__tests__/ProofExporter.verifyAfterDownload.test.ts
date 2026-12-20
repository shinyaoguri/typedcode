/**
 * 全タブの export (書き出しの唯一の経路。#779) の、ダウンロード後の自己検証のテスト (#565 / #586)。
 *
 * 自己検証は、ZIP に入れたのと同じ proof.json の文字列 (全タブ分) を shared の仕様別の入口 `verifyProofBySpec` に
 * `mode: 'fast'` でかけ、全部 valid なら成功、1 つでも invalid なら「警告」、検証が例外になれば「検証を行えなかった」を
 * 出す (#586 / #1034)。見るのは証明だけで、ソースや画像との照合はしないので、成功の文面はその範囲を言う (#1184)。
 * verify-cli の proof 1 件ごとの結論も `verifyProof` (packages/verify-cli/src/verify.ts) が同じ `verifyProofBySpec` の結果を
 * `projectSpecResult` で写した `valid` なので、ここでは downloadBlob が受けた ZIP を開き、その proof.json に
 * verify-cli と同じ形で `verifyProofBySpec(fast)` (モックしない実体) → `projectSpecResult` をかけた `valid` を
 * verify-cli の結論の代わりにして、自己検証の通知と突き合わせる。
 *
 * 自己検証は export の区間 (`isExporting`) の外で行い、その間に押した次の export を無視しない (#565)。
 * 検証するのは ZIP と同じスナップショットなので、検証中に同じ proof へ追記されても結論は変わらない。
 * ZIP 名はタブ 1 つならそのファイル名、2 つ以上なら `ALL` を頭に付ける (#779)。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import JSZip from 'jszip';
import {
  CHECKPOINT_PUBLIC_KEYS,
  EXAM_AUTHORITY_KEYS,
  TypingProof,
  computeHash,
  isSubmissionSourceEntry,
  matchSubmissionSources,
  projectSpecResult,
  trustedCheckpointKeyEnvironments,
  verifyProofBySpec,
} from '@typedcode/shared';
import type { FingerprintComponents, ProofFile, SpecVerificationResult, SupportedLocale } from '@typedcode/shared';
import type { PersistOutcome, TabManager, TabState } from '../../ui/tabs/TabManager.js';

// 自己検証の呼び出しを保留・失敗させられるよう、verifyProofBySpec だけを差し替え可能にする (既定は実体)。
vi.mock('@typedcode/shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@typedcode/shared')>();
  return { ...actual, verifyProofBySpec: vi.fn(actual.verifyProofBySpec) };
});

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

// 既定はキーを返す (beforeEach の `keyOf`)。文面まで見るテストだけ、実物の翻訳に差し替える
vi.mock('../../i18n/index.js', () => ({ t: vi.fn() }));

const { ProofExporter } = await import('../ProofExporter.js');
const { t } = await import('../../i18n/index.js');
const tMock = vi.mocked(t);
const { getI18n } = await vi.importActual<typeof import('../../i18n/index.js')>('../../i18n/index.js');

/** 件数を通知に載せるキーは `key(count)` で返し、件数まで突き合わせられるようにする */
const keyOf: typeof t = (key, params) => (params?.count === undefined ? key : `${key}(${params.count})`);

/** 通知を `locale` の実物の翻訳で出させる */
function useRealTranslations(locale: SupportedLocale): void {
  getI18n().setLocale(locale);
  tMock.mockImplementation((key, params) => getI18n().t(key, params));
}
/** 突き合わせの相手 (verify-cli の結論の代わり)。モックを通さない実体 */
const { verifyProofBySpec: realVerifyProofBySpec } =
  await vi.importActual<typeof import('@typedcode/shared')>('@typedcode/shared');
const verifyProofBySpecMock = vi.mocked(verifyProofBySpec);

const components: FingerprintComponents = {
  userAgent: 'Mozilla/5.0 (VerifyAfterDownload Test)',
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

/**
 * PoSW Web Worker のスタブ (ProofExporter.drainConsistency.test.ts と同じ流儀)。反復数だけ合わせた偽の
 * PoSW を返す。自己検証は fast (PoSW を再計算しない) なので、この proof は検証器に通る
 */
class MockPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  postMessage(message: Record<string, unknown>): void {
    queueMicrotask(() => {
      if (!this.onmessage) return;
      if (message.type !== 'compute-posw') return;
      const data = {
        type: 'posw-result',
        requestId: message.requestId,
        iterations: message.iterations,
        nonce: 'mock-nonce',
        intermediateHash: 'mock-intermediate-hash',
        computeTimeMs: 1,
      };
      this.onmessage({ data } as MessageEvent);
    });
  }

  terminate(): void {}
}

async function typeInto(typingProof: TypingProof, text: string, offset = 0): Promise<void> {
  let at = offset;
  for (const ch of text) {
    await typingProof.recordEvent({
      type: 'contentChange',
      inputType: 'insertText',
      data: ch,
      rangeOffset: at,
      rangeLength: 0,
    });
    at += 1;
  }
}

/** チェーンに `content` を打鍵として記録済みのタブを作る。 */
async function makeTab(content: string, id = 'tab-1'): Promise<TabState> {
  const fingerprintHash = await computeHash(JSON.stringify(components, null, 0));
  const typingProof = new TypingProof();
  await typingProof.initialize(fingerprintHash, components);
  await typeInto(typingProof, content);
  return {
    id,
    filename: `${id}.txt`,
    language: 'plaintext',
    typingProof,
    model: { getValue: () => content } as unknown as TabState['model'],
    createdAt: Date.now(),
    verificationState: 'unverified',
  } as unknown as TabState;
}

/** root (initialEventChainHash = SHA-256(fingerprintHash ‖ nonce)) と食い違う nonce に書き換え、検証で invalid になる proof にする。
 *  events のチェーンそのものは無傷なので、チェーンだけを見る検証では OK になる */
function breakRootNonce(tab: TabState): void {
  tab.typingProof.initialHashNonce = 'f'.repeat(64);
}

const SAVED: PersistOutcome = { idbOk: true, sessionStorageOk: true };

function createExporter(tabs: TabState[]) {
  const exporter = new ProofExporter();
  const notifications: string[] = [];
  const downloads: Array<{ filename: string; blob: Blob }> = [];
  let onDownload: (() => void) | null = null;
  exporter.setCallbacks({ onNotification: (message) => notifications.push(message) });
  exporter.setTabManager({
    getAllTabs: () => tabs,
    getActiveTab: () => tabs[0] ?? null,
    getActiveProof: () => tabs[0]?.typingProof ?? null,
    getTabSwitches: () => [],
    flushToIndexedDB: async () => SAVED,
  } as unknown as TabManager);
  // ダウンロード経路は DOM 依存なので差し替える。ダウンロードの瞬間に割り込む手を `onDownload` で差せる。
  (exporter as unknown as { downloadBlob: (blob: Blob, filename: string) => void }).downloadBlob = (blob, filename) => {
    downloads.push({ filename, blob });
    onDownload?.();
  };
  return {
    exporter,
    notifications,
    downloads,
    whenDownloaded: (fn: () => void) => {
      onDownload = fn;
    },
  };
}

/** proof の名前 (同じ base の 2 つ目からは番号が付く) */
const PROOF_NAME = /_proof(_\d+)?\.json$/;

/** ダウンロードされた ZIP から `*_proof.json` を名前順にすべて取り出す (ZIP に入ったとおりの文字列を parse する)。 */
async function proofsInZip(blob: Blob): Promise<ProofFile[]> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const names = Object.keys(zip.files)
    .filter((name) => PROOF_NAME.test(name))
    .sort();
  return Promise.all(names.map(async (name) => JSON.parse(await zip.file(name)!.async('string')) as ProofFile));
}

/** タブ 1 つの ZIP から `*_proof.json` を取り出す。 */
async function proofInZip(blob: Blob): Promise<ProofFile> {
  const proofs = await proofsInZip(blob);
  expect(proofs).toHaveLength(1);
  return proofs[0]!;
}

/**
 * verify-cli の結論の代わり: ZIP の各 proof.json (名前順) に、verify-cli の既定と同じ信頼 (staging を数えない) で
 * 実体の verifyProofBySpec を fast でかけ、`projectSpecResult` で写した valid
 */
async function verdictsOfZip(blob: Blob): Promise<boolean[]> {
  const proofs = await proofsInZip(blob);
  return Promise.all(
    proofs.map(async (proof) => {
      const spec = await realVerifyProofBySpec(proof, {
        mode: 'fast',
        evaluationTime: new Date().toISOString(),
        trust: {
          label: 'verify-cli',
          checkpointKeys: CHECKPOINT_PUBLIC_KEYS,
          checkpointKeyEnvironments: trustedCheckpointKeyEnvironments({ allowStaging: false, allowBeta: false }),
          examAuthorityKeys: EXAM_AUTHORITY_KEYS,
        },
      });
      return projectSpecResult({ proof, events: proof.proof.events, spec }).result.valid;
    })
  );
}

/** 解決を外から決める promise */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  tMock.mockReset();
  tMock.mockImplementation(keyOf);
  verifyProofBySpecMock.mockReset();
  verifyProofBySpecMock.mockImplementation(realVerifyProofBySpec);
  vi.stubGlobal('Worker', MockPoswWorker);
  vi.stubGlobal('document', { getElementById: () => null });
  vi.stubGlobal('window', { location: { hostname: 'unit-test.local' } });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ProofExporter.exportAllTabsAsZip verification after download (#565 / #586)', () => {
  it('notifies zipSuccessVerified for an untouched proof, matching the verifier run on the proof.json in the ZIP', async () => {
    const tab = await makeTab('abc');
    const { exporter, notifications, downloads } = createExporter([tab]);

    await exporter.exportAllTabsAsZip();

    expect(downloads).toHaveLength(1);
    expect(await verdictsOfZip(downloads[0]!.blob)).toEqual([true]);
    expect(notifications).toEqual(['export.zipSuccessVerified(1)']);
  });

  it('starts a second export while the first export is still verifying its proof after the download', async () => {
    const tab = await makeTab('abc');
    const firstVerification = deferred<SpecVerificationResult>();
    verifyProofBySpecMock.mockReturnValueOnce(firstVerification.promise);
    const { exporter, downloads, whenDownloaded } = createExporter([tab]);
    let second: Promise<void> | null = null;
    whenDownloaded(() => {
      whenDownloaded(() => {});
      // 利用者の次のクリックと同じく、ダウンロードの同期区間を抜けてから押す
      queueMicrotask(() => {
        second = exporter.exportAllTabsAsZip();
      });
    });

    const first = exporter.exportAllTabsAsZip();
    await vi.waitFor(() => expect(second).not.toBeNull());
    await second;

    expect(downloads).toHaveLength(2);
    firstVerification.resolve({
      support: { status: 'supported' },
      integrity: 'proven',
    } as unknown as SpecVerificationResult);
    await first;
  });

  it('starts verifying only after the ZIP has been handed to the download', async () => {
    const { exporter, whenDownloaded } = createExporter([await makeTab('abc')]);
    const order: string[] = [];
    whenDownloaded(() => order.push('download'));
    verifyProofBySpecMock.mockImplementation((...args) => {
      order.push('verify');
      return realVerifyProofBySpec(...args);
    });

    await exporter.exportAllTabsAsZip();

    expect(order).toEqual(['download', 'verify']);
  });

  it('reports a verification that throws after the download as not verified, neither as a failed proof nor as a failed export', async () => {
    const tab = await makeTab('abc');
    verifyProofBySpecMock.mockRejectedValue(new Error('verifier crashed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { exporter, notifications, downloads } = createExporter([tab]);

    await exporter.exportAllTabsAsZip();

    expect(downloads).toHaveLength(1);
    expect(notifications).toEqual(['export.verifyUnavailable']);
  });

  it('exports and verifies again after the verification of the previous export threw', async () => {
    const tab = await makeTab('abc');
    verifyProofBySpecMock.mockRejectedValueOnce(new Error('verifier crashed'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { exporter, notifications, downloads } = createExporter([tab]);

    await exporter.exportAllTabsAsZip();
    await exporter.exportAllTabsAsZip();

    expect(downloads).toHaveLength(2);
    expect(notifications).toEqual(['export.verifyUnavailable', 'export.zipSuccessVerified(1)']);
  });

  it.each([
    ['before', 0],
    ['after', 1],
  ])(
    'notifies verifyFailed when the verifier throws for another proof %s the invalid one',
    async (_order, throwingIndex) => {
      const tabs = [await makeTab('abc', 'tab-1'), await makeTab('xyz', 'tab-2')];
      breakRootNonce(tabs[1 - throwingIndex]!);
      let calls = 0;
      verifyProofBySpecMock.mockImplementation(async (...args) => {
        if (calls++ === throwingIndex) throw new Error('verifier crashed');
        return realVerifyProofBySpec(...args);
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const { exporter, notifications } = createExporter(tabs);

      await exporter.exportAllTabsAsZip();

      expect(notifications).toEqual(['export.verifyFailed']);
    }
  );

  it('verifies the proof.json snapshot in the ZIP even when the same proof is appended to at the download', async () => {
    const tab = await makeTab('abcdefghij');
    const { exporter, notifications, downloads, whenDownloaded } = createExporter([tab]);
    let eventsAtDownload = -1;
    let appended: Promise<void> | null = null;
    whenDownloaded(() => {
      whenDownloaded(() => {});
      eventsAtDownload = tab.typingProof.events.length;
      // 自己検証の前に、同じ proof へ記録が載る (2 回目の export の reflectionNote / attestation と同じ形)
      appended = typeInto(tab.typingProof, 'k', 10);
    });

    await exporter.exportAllTabsAsZip();
    await appended;

    // 記録が実際に載ったこと (載らなければこのテストは何も確かめていない)
    expect(tab.typingProof.events.length).toBeGreaterThan(eventsAtDownload);
    const verified = verifyProofBySpecMock.mock.calls[0]![0] as ProofFile;
    expect(verified.proof.events).toHaveLength(eventsAtDownload);
    expect(verified).toEqual(await proofInZip(downloads[0]!.blob));
    expect(notifications).toEqual(['export.zipSuccessVerified(1)']);
  });

  it('agrees with the verifier on the ZIP when only a field outside the hash is rewritten in memory', async () => {
    const tab = await makeTab('abc');
    // description はハッシュに入らない (`pickHashedEventFields` の外) ので、書き換えても検証は通る
    (tab.typingProof.events[1] as { description?: string }).description = 'rewritten outside the hash';
    const { exporter, notifications, downloads } = createExporter([tab]);

    await exporter.exportAllTabsAsZip();

    const inZip = await proofInZip(downloads[0]!.blob);
    // 書き換えが ZIP まで届いたこと (届かなければこのテストは何も確かめていない)
    expect((inZip.proof.events[1] as { description?: string }).description).toBe('rewritten outside the hash');
    expect(await verdictsOfZip(downloads[0]!.blob)).toEqual([true]);
    expect(notifications).toEqual(['export.zipSuccessVerified(1)']);
  });

  it('agrees with the verifier on the ZIP when the chain root no longer matches the recorded nonce', async () => {
    const tab = await makeTab('abc');
    breakRootNonce(tab);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { exporter, notifications, downloads } = createExporter([tab]);

    await exporter.exportAllTabsAsZip();

    expect(await verdictsOfZip(downloads[0]!.blob)).toEqual([false]);
    expect(notifications).toEqual(['export.verifyFailed']);
  });

  it('verifies every proof.json in a two-tab ZIP and notifies zipSuccessVerified only when all of them are valid', async () => {
    const tabs = [await makeTab('abc', 'tab-1'), await makeTab('xyz', 'tab-2')];
    const { exporter, notifications, downloads } = createExporter(tabs);

    await exporter.exportAllTabsAsZip();

    expect(verifyProofBySpecMock).toHaveBeenCalledTimes(2);
    expect(await verdictsOfZip(downloads[0]!.blob)).toEqual([true, true]);
    expect(notifications).toEqual(['export.zipSuccessVerified(2)']);
  });

  it('notifies verifyFailed when one proof.json in a two-tab ZIP is invalid, matching the verifier on the ZIP', async () => {
    const tabs = [await makeTab('abc', 'tab-1'), await makeTab('xyz', 'tab-2')];
    breakRootNonce(tabs[1]!);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { exporter, notifications, downloads } = createExporter(tabs);

    await exporter.exportAllTabsAsZip();

    expect(await verdictsOfZip(downloads[0]!.blob)).toEqual([true, false]);
    expect(notifications).toEqual(['export.verifyFailed']);
  });
});

/**
 * 証明は 3 件とも正常で、ソースは 2 件の対応が決まらない提出物を、書き出しを通さずに組み立てる (#1184)。
 * 2 つ目の main.c のソースを main_1.c が上書きした形 (#1180 より前の ZIP) で、いまの書き出しからは作れない。
 */
async function submissionWithAmbiguousSources(): Promise<{ blob: Blob; proofJsons: string[] }> {
  const zip = new JSZip();
  const proofJsons: string[] = [];
  for (const [proofName, filename, content] of [
    ['main_proof.json', 'main.c', 'a'],
    ['main_proof_1.json', 'main.c', 'b'],
    ['main_1_proof.json', 'main_1.c', 'c'],
  ] as const) {
    const proof = await (await makeTab(content)).typingProof.exportProof(content);
    const proofJson = JSON.stringify({ ...proof, filename, content, language: 'c' });
    zip.file(proofName, proofJson);
    proofJsons.push(proofJson);
  }
  zip.file('main.c', 'a');
  zip.file('main_1.c', 'c');
  return { blob: await zip.generateAsync({ type: 'blob' }), proofJsons };
}

/** ZIP の同梱ソースを、検証側と同じ関数で照合した状態 (proof の名前 → 状態) */
async function sourceStatusesOfZip(blob: Blob): Promise<Record<string, string>> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const names = Object.keys(zip.files);
  const report = matchSubmissionSources({
    proofs: await Promise.all(
      names
        .filter((name) => PROOF_NAME.test(name))
        .map(async (path) => ({ path, ...JSON.parse(await zip.file(path)!.async('string')) }))
    ),
    sources: await Promise.all(
      names
        .filter(isSubmissionSourceEntry)
        .map(async (path) => ({ path, bytes: await zip.file(path)!.async('uint8array') }))
    ),
  });
  return Object.fromEntries(report.pairs.map((pair) => [pair.proofPath, pair.status]));
}

describe('ProofExporter notification scope after verification (#1184)', () => {
  it.each([
    ['ja', '証明3件の検証はOK', 'ソースや画像との照合は行っていません'],
    ['en', 'Proofs verified: 3', 'not compared with the source files or images'],
  ] as const)(
    'says in %s that only the proofs were verified when the proofs are valid but two sources cannot be paired',
    async (locale, verified, notCompared) => {
      const { blob, proofJsons } = await submissionWithAmbiguousSources();
      expect(await verdictsOfZip(blob)).toEqual([true, true, true]);
      expect(await sourceStatusesOfZip(blob)).toEqual({
        'main_proof.json': 'match',
        'main_proof_1.json': 'ambiguous',
        'main_1_proof.json': 'ambiguous',
      });
      useRealTranslations(locale);
      const { exporter, notifications } = createExporter([]);

      await (
        exporter as unknown as { verifyAfterDownload: (proofJsons: readonly string[]) => Promise<void> }
      ).verifyAfterDownload(proofJsons);

      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toContain(verified);
      expect(notifications[0]).toContain(notCompared);
    }
  );
});

describe('ProofExporter.exportAllTabsAsZip ZIP name and empty session (#779)', () => {
  it('names the ZIP of a single tab after that tab, as the removed current-tab export did', async () => {
    const { exporter, downloads } = createExporter([await makeTab('abc', 'solution')]);

    await exporter.exportAllTabsAsZip();

    expect(downloads.map((d) => d.filename)).toEqual([expect.stringMatching(/^solution_TC\d{10}\.zip$/)]);
  });

  it('names the ZIP of a single tab whose name is a path after the name its files get (#1220)', async () => {
    const { exporter, downloads } = createExporter([await makeTab('abc', '../main')]);

    await exporter.exportAllTabsAsZip();

    expect(downloads.map((d) => d.filename)).toEqual([expect.stringMatching(/^__main_TC\d{10}\.zip$/)]);
  });

  it('names the ZIP of two or more tabs ALL_TC<timestamp>.zip', async () => {
    const { exporter, downloads } = createExporter([await makeTab('abc', 'tab-1'), await makeTab('xyz', 'tab-2')]);

    await exporter.exportAllTabsAsZip();

    expect(downloads.map((d) => d.filename)).toEqual([expect.stringMatching(/^ALL_TC\d{10}\.zip$/)]);
  });

  it('notifies noTabs and downloads nothing when there is no tab to export', async () => {
    const { exporter, notifications, downloads } = createExporter([]);

    await exporter.exportAllTabsAsZip();

    expect(downloads).toHaveLength(0);
    expect(notifications).toEqual(['export.noTabs']);
  });
});
