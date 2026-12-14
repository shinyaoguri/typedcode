/**
 * export 時の署名待ちと署名不足の判別 (#1009)。
 *
 * - 署名待ち (`waitForFlush`) の結果の区分で警告する: 待ち行列が空でも試行を断念した cp があれば署名不足として
 *   警告し、全件署名なら警告しない
 * - 署名の要求が応答を返さなくても、待機の期限で ZIP を書き出す。後から届いた署名は書き出した ZIP を変えない
 * - 未署名の末尾を含む ZIP の検証結果は、既存の受理ポリシー (ADR-0043 / system-spec §6.3) と一致する:
 *   整合性は落ちず、既定の方針では違反なし、`requireTerminalAnchor` では未署名の末尾の件数つきで
 *   `terminal-anchor-missing`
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

async function makeV1Tab(content: () => string): Promise<TabState> {
  const typingProof = new TypingProof();
  await typingProof.initializeV1({
    mode: 'casual',
    fingerprintComponents: components,
    anchor: { type: 'none' },
    externalWorker: new InProcessPoswWorker() as unknown as Worker,
  });
  await typingProof.recordLanguageSet('c');
  return {
    id: 'tab-1',
    filename: 'main.c',
    language: 'c',
    typingProof,
    model: { getValue: content } as unknown as TabState['model'],
    createdAt: Date.now(),
    verificationState: 'skipped',
  } as unknown as TabState;
}

function createExporter(tab: TabState) {
  const exporter = new ProofExporter();
  const downloads: Blob[] = [];
  exporter.setCallbacks({ onNotification: () => {} });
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
  // 自己検証は registry の鍵で見るので、このテストの鍵の署名 cp は扱えない (ここで見るのは書き出しの成否と ZIP の中身)
  (exporter as unknown as { verifyAfterDownload: () => Promise<void> }).verifyAfterDownload = async () => {};
  return { exporter, downloads };
}

async function proofInZip(blob: Blob): Promise<Record<string, unknown>> {
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  const name = Object.keys(zip.files).find((file) => file.endsWith('_proof.json'))!;
  return JSON.parse(await zip.file(name)!.async('string')) as Record<string, unknown>;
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
    const { exporter } = createExporter(tab);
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

/** 署名 Worker のスタブ: `phase.hang` が偽の間はテスト鍵で signed-checkpoint@1 に署名し、真の間は応答を返さない */
async function createSigningWorker() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const keyEntry: CheckpointPublicKey = {
    keyId: 'signing-shortfall-test',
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
    const envelope = await typingProofV1.signCheckpointV1(
      body,
      { serverTimestamp: '2026-12-01T00:00:01.000Z', firstSeenAt: '2026-12-01T00:00:00.000Z' },
      { keyId: keyEntry.keyId, privateKey: pair.privateKey }
    );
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
    await new Promise((resolve) => setImmediate(resolve));
  }
  return promise;
}

/**
 * 1 回目の export で最終 cp に署名が付き、その後に打った分の 2 回目の export では署名の要求が応答を返さない。
 * 2 回目の ZIP は、最初の署名 cp より後のイベントが未署名の末尾になる
 */
async function exportWithHangingSignature() {
  let content = '';
  const tab = await makeV1Tab(() => content);
  const worker = await createSigningWorker();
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
    isOnline: () => true,
    fetchImpl: worker.fetchImpl,
    // 2 回目の export の間だけ Date を fake にするので、その時々の Date.now を読む
    now: () => Date.now(),
  });
  tab.typingProof.setOnCheckpointCreated((cp) => service.handleNewCheckpoint(cp));
  tab.signedCheckpointService = service;
  const { exporter, downloads } = createExporter(tab);

  let at = await typeText(tab.typingProof, 'int', 0);
  content = 'int';
  await exporter.exportAllTabsAsZip();
  const signedEventIndex = tab.typingProof.events.length - 1;

  at = await typeText(tab.typingProof, ' x;', at);
  content = 'int x;';
  worker.phase.hang = true;
  // 提出時の署名待ちが返るまでの時間を fake の時計で測る (待機の間に進むのは fake の時計だけ)
  const waits: number[] = [];
  const waitForFlush = service.waitForFlush.bind(service);
  service.waitForFlush = async (timeoutMs) => {
    const startedAt = Date.now();
    const result = await waitForFlush(timeoutMs);
    waits.push(Date.now() - startedAt);
    return result;
  };
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  await drive(exporter.exportAllTabsAsZip());
  vi.useRealTimers();

  return { tab, service, worker, downloads, signedEventIndex, waitMs: waits[0] };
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
