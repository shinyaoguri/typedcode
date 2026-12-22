/**
 * export 時の署名待ちと署名不足の判別 (#1009)。
 *
 * - 署名待ち (`waitForFlush`) の結果の区分で警告する: 待ち行列が空でも試行を断念した cp があれば署名不足として
 *   警告し、全件署名なら警告しない
 * - 署名の要求が応答を返さなくても、待機の期限で ZIP を書き出す。後から届いた署名は書き出した ZIP を変えない
 * - 未署名の末尾を含む ZIP の検証結果は、既存の受理ポリシー (ADR-0043 / system-spec §6.3) と一致する:
 *   整合性は落ちず、既定の方針では違反なし、`requireTerminalAnchor` では未署名の末尾の件数つきで
 *   `terminal-anchor-missing`
 * - 待つ上限は ZIP 全体で 1 回分で、タブの数では延びない (#1186)。待つ間に届いた署名はどのタブの分も入り、
 *   先に確定したタブの proof は、ほかのタブを待つ間に記録が伸びても崩れない
 *
 * 救出が署名待ちを呼ばないこと (不変条件 7) は `RescueExporter.test.ts` が確かめる。
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import JSZip from 'jszip';
import {
  TypingProof,
  typingProofV1,
  verifyProofBySpec,
  type CheckpointPublicKey,
  type FingerprintComponents,
  type SignedCheckpointInput,
  type SpecVerificationContext,
} from '@typedcode/shared';
import type { ScreenshotTracker } from '../../tracking/ScreenshotTracker.js';
import type { PersistOutcome, TabManager, TabState } from '../../ui/tabs/TabManager.js';
import { handleWorkerRequest } from '../../workers/poswWorker.js';
import {
  SignedCheckpointService,
  type AnySignedCheckpointEnvelope,
  type SignedCheckpointEnvelopeV1,
  type SigningFlushResult,
} from '../../services/SignedCheckpointService.js';
import type { AnySessionToken } from '../../services/sessionToken.js';
import { SIGNING_FLUSH_TIMEOUT_MS } from '../../config/timeouts.js';

vi.mock('../../services/TurnstileService.js', () => ({
  isTurnstileConfigured: () => false,
  loadTurnstileScript: async (): Promise<void> => {},
  performTurnstileVerification: async () => ({ success: true, attestation: null }),
}));

/** 進行状況ダイアログが最後に出した内容 */
const shownProgress = vi.hoisted(() => ({ last: '' }));

vi.mock('../../ui/components/ExportProgressDialog.js', () => ({
  ExportProgressDialog: class {
    show(): void {}
    hide(): void {}
    updatePhase(phase: string): void {
      shownProgress.last = phase;
    }
    updateProgress({ phase, current, total }: { phase: string; current?: number; total?: number }): void {
      shownProgress.last = `${phase} ${current}/${total}`;
    }
    showDrainProgress(remaining: number): void {
      shownProgress.last = `draining ${remaining}`;
    }
    getTurnstileContainer(): HTMLElement | null {
      return null;
    }
  },
}));

vi.mock('../../i18n/index.js', () => ({
  t: (key: string, params?: { count?: number }) => (params?.count === undefined ? key : `${key}(${params.count})`),
}));

const { ProofExporter } = await import('../ProofExporter.js');

const components = { userAgent: 'ProofExporter signing test', language: 'en' } as unknown as FingerprintComponents;
const SESSION = 'signing-session';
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

async function typeText(typingProof: TypingProof, text: string, at: number): Promise<number> {
  let offset = at;
  for (const ch of text) {
    await typingProof.recordEvent({
      type: 'contentChange',
      inputType: 'insertText',
      data: ch,
      rangeOffset: offset,
      rangeLength: 0,
    });
    offset += 1;
  }
  return offset;
}

async function makeV1Tab(content: () => string, id = 'tab-1', filename = 'main.c'): Promise<TabState> {
  const typingProof = new TypingProof();
  await typingProof.initializeV1({
    mode: 'casual',
    fingerprintComponents: components,
    anchor: { type: 'none' },
    externalWorker: new InProcessPoswWorker() as unknown as Worker,
  });
  await typingProof.recordLanguageSet('c');
  return {
    id,
    filename,
    language: 'c',
    typingProof,
    model: { getValue: content } as unknown as TabState['model'],
    createdAt: Date.now(),
    verificationState: 'skipped',
  } as unknown as TabState;
}

function createExporter(tabs: TabState[]) {
  const exporter = new ProofExporter();
  const downloads: Blob[] = [];
  exporter.setCallbacks({ onNotification: () => {} });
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
  // 自己検証は registry の鍵で見るので、このテストの鍵の署名 cp は扱えない (ここで見るのは書き出しの成否と ZIP の中身)
  (exporter as unknown as { verifyAfterDownload: () => Promise<void> }).verifyAfterDownload = async () => {};
  return { exporter, downloads };
}

async function proofInZip(blob: Blob): Promise<Record<string, unknown>> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const name = Object.keys(zip.files).find((file) => file.endsWith('_proof.json'))!;
  return JSON.parse(await zip.file(name)!.async('string')) as Record<string, unknown>;
}

/** ZIP の中のソース (`名前 -> 内容`) と proof (`ソースの名前 -> proof`) */
async function readZip(blob: Blob) {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const sources: Record<string, string> = {};
  const proofs: Record<string, ExportedV1> = {};
  for (const name of Object.keys(zip.files)) {
    if (name.endsWith('.c')) sources[name] = await zip.file(name)!.async('string');
    if (name.endsWith('_proof.json')) {
      const proof = JSON.parse(await zip.file(name)!.async('string')) as ExportedV1;
      proofs[proof.filename] = proof;
    }
  }
  return { sources, proofs };
}

interface ExportedV1 {
  filename: string;
  checkpoints: Array<{ eventIndex: number; signature?: unknown }>;
}

function exporterWarnings(warn: { mock: { calls: unknown[][] } }): string[] {
  return warn.mock.calls
    .map((args: unknown[]) => String(args[0]))
    .filter((line: string) => line.startsWith('[ProofExporter]'));
}

beforeEach(() => {
  vi.stubGlobal('document', { getElementById: () => null });
  vi.stubGlobal('window', {
    location: { hostname: 'unit-test.local' },
    // SignedCheckpointService が online を購読する
    addEventListener: () => {},
    removeEventListener: () => {},
  });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ProofExporter warns about missing signatures by the signing wait outcome (#1009)', () => {
  async function exportWithWaitResult(result: SigningFlushResult): Promise<string[]> {
    const tab = await makeV1Tab(() => 'ab');
    await typeText(tab.typingProof, 'ab', 0);
    tab.signedCheckpointService = { waitForFlush: async () => result } as unknown as SignedCheckpointService;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { exporter } = createExporter([tab]);
    await exporter.exportAllTabsAsZip();
    return exporterWarnings(warn);
  }

  it('warns when signing was abandoned even though the signing queue is empty', async () => {
    const warnings = await exportWithWaitResult({
      outcome: 'abandoned',
      flushed: true,
      remaining: 0,
      attached: 0,
      abandoned: 1,
    });

    expect(warnings).toEqual([expect.stringContaining('1 checkpoint(s) gave up signing')]);
  });

  it('warns when the signing wait ended at its deadline with checkpoints still unsigned', async () => {
    const warnings = await exportWithWaitResult({
      outcome: 'timeout',
      flushed: false,
      remaining: 2,
      attached: 0,
      abandoned: 0,
    });

    expect(warnings).toEqual([expect.stringContaining('2 checkpoint(s) still unsigned')]);
  });

  it('does not warn when every queued checkpoint was signed', async () => {
    const warnings = await exportWithWaitResult({
      outcome: 'complete',
      flushed: true,
      remaining: 0,
      attached: 1,
      abandoned: 0,
    });

    expect(warnings).toEqual([]);
  });
});

/** 計算中の署名。`drive` が終わりを待ってから時計を進める (署名は実時間の非同期なので、待たないと期限に間に合うかが負荷で変わる) */
const signingInFlight = new Set<Promise<unknown>>();

/** 署名 Worker のスタブ: `phase.hang` が偽の間はテスト鍵で signed-checkpoint@1 に署名し、真の間は応答を返さない */
async function createSigningWorker(keyId = 'signing-shortfall-test') {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const keyEntry: CheckpointPublicKey = {
    keyId,
    algorithm: 'ECDSA-P256',
    publicKeyJwk: (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey,
    status: 'active',
    validFrom: '2026-01-01T00:00:00.000Z',
    environment: 'production',
  };
  const phase = { hang: false };
  const hanging: Array<() => void> = [];
  let requests = 0;
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    requests++;
    const body = JSON.parse(String(init?.body)) as SignedCheckpointInput;
    if (phase.hang) await new Promise<void>((resolve) => hanging.push(resolve));
    const signing = typingProofV1.signCheckpointV1(
      body,
      { serverTimestamp: '2026-12-01T00:00:01.000Z', firstSeenAt: '2026-12-01T00:00:00.000Z' },
      { keyId: keyEntry.keyId, privateKey: pair.privateKey }
    );
    signingInFlight.add(signing);
    const envelope = await signing.finally(() => signingInFlight.delete(signing));
    return { ok: true, json: async () => ({ envelope }) } as unknown as Response;
  }) as unknown as typeof fetch;
  return {
    fetchImpl,
    keyEntry,
    phase,
    requests: () => requests,
    release: () => {
      for (const resolve of hanging.splice(0)) resolve();
    },
  };
}

/**
 * `promise` が決着するまで fake timers を少しずつ進める。PoSW・署名・ZIP は実時間の非同期なので、進めるたびに
 * 本物の setImmediate で一巡させる (fake にするのは setTimeout と Date だけ)
 */
async function drive<T>(promise: Promise<T>, stepMs = 100): Promise<T> {
  let settled = false;
  void promise.finally(() => {
    settled = true;
  });
  while (!settled) {
    await vi.advanceTimersByTimeAsync(stepMs);
    await Promise.all(signingInFlight);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return promise;
}

/** タブに実物の署名サービスをつなぐ */
function connectSigning(
  tab: TabState,
  fetchImpl: typeof fetch,
  isOnline: () => boolean = () => true
): SignedCheckpointService {
  const token = { payload: { sessionId: SESSION }, signature: 'sig', keyId: 'k' } as unknown as AnySessionToken;
  const service = new SignedCheckpointService({
    apiUrl: 'http://localhost:9999',
    spec: 'typing-proof@1',
    sessionId: SESSION,
    tabId: tab.id,
    getInitialEventChainHash: () => tab.typingProof.getInitialEventChainHash(),
    getSessionStartToken: () => token,
    attachSignature: (eventIndex: number, envelope: AnySignedCheckpointEnvelope) =>
      tab.typingProof.attachSignedCheckpointV1(eventIndex, envelope as SignedCheckpointEnvelopeV1),
    isOnline,
    fetchImpl,
    // export の間だけ Date を fake にするので、その時々の Date.now を読む
    now: () => Date.now(),
  });
  tab.typingProof.setOnCheckpointCreated((cp) => service.handleNewCheckpoint(cp));
  tab.signedCheckpointService = service;
  return service;
}

/** 提出時の署名待ちの始まりと終わりを fake の時計で測る (待機の間に進むのは fake の時計だけ) */
function recordWaits(services: SignedCheckpointService[]): Array<{ startedAt: number; endedAt: number }> {
  const waits: Array<{ startedAt: number; endedAt: number }> = [];
  for (const service of services) {
    const waitForFlush = service.waitForFlush.bind(service);
    service.waitForFlush = async (...limits) => {
      const startedAt = Date.now();
      const result = await waitForFlush(...limits);
      waits.push({ startedAt, endedAt: Date.now() });
      return result;
    };
  }
  return waits;
}

/**
 * 1 回目の export で最終 cp に署名が付き、その後に打った分の 2 回目の export では署名の要求が応答を返さない。
 * 2 回目の ZIP は、最初の署名 cp より後のイベントが未署名の末尾になる
 */
async function exportWithHangingSignature() {
  let content = '';
  const tab = await makeV1Tab(() => content);
  const worker = await createSigningWorker();
  const service = connectSigning(tab, worker.fetchImpl);
  const { exporter, downloads } = createExporter([tab]);

  let at = await typeText(tab.typingProof, 'int', 0);
  content = 'int';
  await exporter.exportAllTabsAsZip();
  const signedEventIndex = tab.typingProof.events.length - 1;

  at = await typeText(tab.typingProof, ' x;', at);
  content = 'int x;';
  worker.phase.hang = true;
  const waits = recordWaits([service]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  await drive(exporter.exportAllTabsAsZip());
  vi.useRealTimers();

  return { tab, service, worker, downloads, signedEventIndex, waitMs: waits[0]!.endedAt - waits[0]!.startedAt };
}

function trust(keyEntry: CheckpointPublicKey): SpecVerificationContext['trust'] {
  return {
    label: 'signing-shortfall-test',
    checkpointKeys: [keyEntry],
    checkpointKeyEnvironments: ['production'],
    examAuthorityKeys: [],
  };
}

describe('ProofExporter when a sign request never returns (#1009)', () => {
  it('downloads the ZIP once the signing wait reaches its deadline', async () => {
    const { downloads, waitMs, service } = await exportWithHangingSignature();

    expect({ downloads: downloads.length, waitMs }).toEqual({ downloads: 2, waitMs: SIGNING_FLUSH_TIMEOUT_MS });
    service.dispose();
  });

  it('keeps the downloaded proof unsigned at the tail when the late signature arrives after the export without resending it', async () => {
    const { tab, service, worker, downloads } = await exportWithHangingSignature();
    const exported = await proofInZip(downloads[1]!);
    const requestsAtExport = worker.requests();

    worker.release();
    await vi.waitFor(() => expect(service.pendingCount()).toBe(0));
    const lastLive = tab.typingProof.checkpoints.at(-1);
    const reread = await proofInZip(downloads[1]!);

    expect({
      liveSigned: lastLive?.signature !== undefined,
      exportedUnchanged: JSON.stringify(reread) === JSON.stringify(exported),
      exportedTailSigned: (exported.checkpoints as Array<{ signature?: unknown }>).at(-1)?.signature !== undefined,
      requests: worker.requests(),
    }).toEqual({ liveSigned: true, exportedUnchanged: true, exportedTailSigned: false, requests: requestsAtExport });
    service.dispose();
  });

  it('verifies the ZIP with an unsigned tail without integrity failure and no violation under the default acceptance policy', async () => {
    const { downloads, worker, service } = await exportWithHangingSignature();
    const proof = await proofInZip(downloads[1]!);

    const result = await verifyProofBySpec(proof, {
      mode: 'fast',
      evaluationTime: '2026-12-10T00:00:00.000Z',
      trust: trust(worker.keyEntry),
    });

    expect({
      integrity: result.integrity,
      signed: result.checks.signedCheckpoints.status,
      violations: result.acceptance.violations,
    }).toEqual({
      integrity: 'partial',
      signed: 'pass',
      violations: [],
    });
    service.dispose();
  });

  it('reports terminal-anchor-missing with the unsigned tail size when the acceptance policy requires a final anchor', async () => {
    const { downloads, worker, service, signedEventIndex } = await exportWithHangingSignature();
    const proof = await proofInZip(downloads[1]!);
    const events = (proof.proof as { events: unknown[] }).events;

    const result = await verifyProofBySpec(proof, {
      mode: 'fast',
      evaluationTime: '2026-12-10T00:00:00.000Z',
      trust: trust(worker.keyEntry),
      policy: { requireTerminalAnchor: true },
    });

    expect(result.acceptance.violations).toEqual([
      expect.objectContaining({
        code: 'terminal-anchor-missing',
        unsignedTailEvents: events.length - 1 - signedEventIndex,
      }),
    ]);
    service.dispose();
  });
});

describe('ProofExporter while signatures keep arriving (#1058)', () => {
  it('puts a tail signature that arrives after the base timeout into the ZIP when an earlier signature arrived before it', async () => {
    let content = '';
    let online = false;
    const tab = await makeV1Tab(() => content);
    const worker = await createSigningWorker();
    const service = connectSigning(tab, worker.fetchImpl, () => online);
    const { exporter, downloads } = createExporter([tab]);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });

    // オフラインの提出で、1 つ目の最終 cp が未署名のまま残る
    const at = await typeText(tab.typingProof, 'int', 0);
    content = 'int';
    await drive(exporter.exportAllTabsAsZip());
    await typeText(tab.typingProof, ' x;', at);
    content = 'int x;';

    // オンラインに戻ってから提出し直す。残っていた cp は 4 秒後、新しい最終 cp は 8 秒後に署名が届く
    online = true;
    worker.phase.hang = true;
    const waitForFlush = service.waitForFlush.bind(service);
    service.waitForFlush = (...limits) => {
      setTimeout(() => worker.release(), 4000);
      setTimeout(() => worker.release(), 8000);
      return waitForFlush(...limits);
    };
    await drive(exporter.exportAllTabsAsZip());
    vi.useRealTimers();

    const { proofs } = await readZip(downloads[1]!);
    expect(proofs['main.c']!.checkpoints.at(-1)?.signature).toBeDefined();
    service.dispose();
  });
});

/** 全タブの提出 (#1186)。1 文字ずつ打った `a.c` / `b.c` / `c.c` の、それぞれに署名 Worker をつなぐ */
describe('ProofExporter sharing one signing deadline across tabs (#1186)', () => {
  interface SigningTab {
    tab: TabState;
    /** 記録と本文の両方に足す (`at` は足す位置) */
    type: (text: string, at: number) => Promise<void>;
    worker: Awaited<ReturnType<typeof createSigningWorker>>;
    service: SignedCheckpointService;
  }

  async function makeSigningTabs(count: number, isOnline: () => boolean = () => true): Promise<SigningTab[]> {
    return Promise.all(
      ['a', 'b', 'c'].slice(0, count).map(async (text) => {
        let content = '';
        const tab = await makeV1Tab(() => content, `tab-${text}`, `${text}.c`);
        const worker = await createSigningWorker(`signing-${text}`);
        const service = connectSigning(tab, worker.fetchImpl, isOnline);
        const type = async (added: string, at: number): Promise<void> => {
          await typeText(tab.typingProof, added, at);
          content += added;
        };
        await type(text, 0);
        return { tab, type, worker, service };
      })
    );
  }

  /** 仮想時計で全タブを書き出す。待ちの長さは、最初の署名待ちの始まりから最後の署名待ちの終わりまで */
  async function exportTabs(
    signingTabs: SigningTab[],
    screenshotTracker: Pick<ScreenshotTracker, 'getScreenshotsForExport'> | null = null
  ) {
    const { exporter, downloads } = createExporter(signingTabs.map(({ tab }) => tab));
    exporter.setScreenshotTracker(screenshotTracker as ScreenshotTracker | null);
    const waits = recordWaits(signingTabs.map(({ service }) => service));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    await drive(exporter.exportAllTabsAsZip());
    vi.useRealTimers();
    for (const { service } of signingTabs) service.dispose();
    return {
      ...(await readZip(downloads[0]!)),
      waitedMs: Math.max(...waits.map((w) => w.endedAt)) - Math.min(...waits.map((w) => w.startedAt)),
      warnings: exporterWarnings(warn),
    };
  }

  const tailSigned = (proofs: Record<string, ExportedV1>) =>
    Object.fromEntries(
      Object.entries(proofs).map(([name, proof]) => [name, proof.checkpoints.at(-1)?.signature !== undefined])
    );

  async function integrityOf(proofs: Record<string, ExportedV1>, signingTabs: SigningTab[]) {
    const context = {
      mode: 'fast',
      evaluationTime: '2026-12-10T00:00:00.000Z',
      trust: { ...trust(signingTabs[0]!.worker.keyEntry), checkpointKeys: signingTabs.map((t) => t.worker.keyEntry) },
    } as const;
    const results = await Promise.all(
      Object.entries(proofs).map(
        async ([name, proof]) => [name, (await verifyProofBySpec(proof, context)).integrity] as const
      )
    );
    return Object.fromEntries(results);
  }

  it.each([1, 3])('waits one signing deadline in total for %i tab(s) that stay offline', async (count) => {
    const { waitedMs } = await exportTabs(await makeSigningTabs(count, () => false));

    expect(waitedMs).toBe(SIGNING_FLUSH_TIMEOUT_MS);
  });

  it.each([
    [1, { 'a.c': 'a' }, { 'a.c': 'partial' }],
    [3, { 'a.c': 'a', 'b.c': 'b', 'c.c': 'c' }, { 'a.c': 'partial', 'b.c': 'partial', 'c.c': 'partial' }],
  ])('keeps the source and a consistent proof of all %i offline tab(s) in the ZIP', async (count, texts, integrity) => {
    const signingTabs = await makeSigningTabs(count, () => false);

    const { sources, proofs } = await exportTabs(signingTabs);

    expect({ sources, integrity: await integrityOf(proofs, signingTabs) }).toEqual({ sources: texts, integrity });
  });

  /** a は待ち始めて 3 秒後に、c はすぐに署名が届き、b は応答が返らない */
  async function exportWithMixedSignatures() {
    const signingTabs = await makeSigningTabs(3);
    const [a, b] = signingTabs as [SigningTab, SigningTab, SigningTab];
    a.worker.phase.hang = true;
    b.worker.phase.hang = true;
    const waitForFlush = a.service.waitForFlush.bind(a.service);
    a.service.waitForFlush = (...limits) => {
      setTimeout(() => a.worker.release(), 3000);
      return waitForFlush(...limits);
    };
    return exportTabs(signingTabs);
  }

  it('puts every signature that arrives before the shared deadline into the ZIP', async () => {
    const { proofs } = await exportWithMixedSignatures();

    expect(tailSigned(proofs)).toEqual({ 'a.c': true, 'b.c': false, 'c.c': true });
  });

  it('warns about missing signatures only for the tab whose signature did not arrive', async () => {
    const { warnings } = await exportWithMixedSignatures();

    expect(warnings).toEqual([expect.stringContaining('tab tab-b: signing timeout at export time')]);
  });

  it('leaves the ZIP unsigned when the signatures arrive after the deadline while the ZIP is still being built', async () => {
    const signingTabs = await makeSigningTabs(3);
    for (const { worker } of signingTabs) worker.phase.hang = true;
    const liveTailSigned = () =>
      signingTabs.map(({ tab }) => tab.typingProof.checkpoints.at(-1)?.signature !== undefined);
    let signedWhileBuilding: boolean[] = [];

    const { proofs } = await exportTabs(signingTabs, {
      getScreenshotsForExport: async () => {
        for (const { worker } of signingTabs) worker.release();
        while (signingTabs.some(({ service }) => service.pendingCount() > 0)) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        signedWhileBuilding = liveTailSigned();
        return [];
      },
    });

    expect({ signedWhileBuilding, exported: tailSigned(proofs) }).toEqual({
      signedWhileBuilding: [true, true, true],
      exported: { 'a.c': false, 'b.c': false, 'c.c': false },
    });
  });

  it('keeps the proof of a finished tab consistent when that tab records more while the next tab is prepared', async () => {
    // CheckpointManager は作成時の Date.now を使い続ける。前の cp から 10 秒進めて、次のイベントに cp を作らせる
    const checkpointClock = vi.spyOn(Date, 'now');
    const startedAt = Date.now();
    const signingTabs = await makeSigningTabs(2);
    const [a, b] = signingTabs as [SigningTab, SigningTab];
    const drain = b.tab.typingProof.waitForQueueDrain.bind(b.tab.typingProof);
    let exportedTail = -1;
    b.tab.typingProof.waitForQueueDrain = async (options) => {
      exportedTail = a.tab.typingProof.events.length - 1;
      checkpointClock.mockImplementation(() => startedAt + 11_000);
      await a.type('!', 1);
      return drain(options);
    };

    const { sources, proofs } = await exportTabs(signingTabs);

    expect(a.tab.typingProof.checkpoints.at(-1)?.eventIndex).toBe(exportedTail + 1);
    expect({
      source: sources['a.c'],
      lastCheckpoint: proofs['a.c']!.checkpoints.at(-1)?.eventIndex,
      integrity: await integrityOf(proofs, signingTabs),
    }).toEqual({
      source: 'a',
      lastCheckpoint: exportedTail,
      integrity: { 'a.c': 'partial', 'b.c': 'partial' },
    });
  });

  it('shows the tab count instead of the last drain count while the signatures are awaited', async () => {
    const tab = await makeV1Tab(() => '');
    tab.typingProof.waitForQueueDrain = async (options) => {
      options?.onProgress?.(3);
      return { drained: true, remaining: 0, reason: 'drained', waitedMs: 0 };
    };
    let shownWhileWaiting = '';
    tab.signedCheckpointService = {
      waitForFlush: async (): Promise<SigningFlushResult> => {
        shownWhileWaiting = shownProgress.last;
        return { outcome: 'complete', flushed: true, remaining: 0, attached: 1, abandoned: 0 };
      },
    } as unknown as SignedCheckpointService;

    await createExporter([tab]).exporter.exportAllTabsAsZip();

    expect(shownWhileWaiting).toBe('preparing 1/1');
  });
});
