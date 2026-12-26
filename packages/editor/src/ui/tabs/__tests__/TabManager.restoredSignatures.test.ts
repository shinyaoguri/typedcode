/**
 * 復元したタブの未署名のチェックポイントは、何も操作しなくても署名に送られる (#1197)。
 *
 * 通信が切れたまま残ったチェックポイントを、再読み込み (sessionStorage V2)・IndexedDB からの再開・閉じたタブの
 * 開き直し・旧形式 (V1) の復元の 4 通りで戻し、署名の要求が 1 件につき 1 回だけ、直前の署名からつながって届くことを見る。
 * 保存内容は、同じ TabManager で打って・書き出して・保存したものをそのまま使う (手で組み立てない)。
 *
 * TabManager・SignedCheckpointService・TypingProof・保存層 (fake-indexeddb) は本物で、Monaco・Turnstile・PoSW Worker・
 * 署名サーバの境界だけをスタブする。デバウンス保存は止め、保存は `flushToIndexedDB` を呼んだときだけ走らせる。
 */

import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  issueSessionTokenV1,
  issueSessionTokenV2,
  signCheckpointV1,
  signCheckpointV2,
  type SessionStartSigner,
} from '@typedcode/shared/checkpoint';
import {
  typingProofV1,
  typingProofV2,
  type FingerprintComponents,
  type ProofWriterSpec,
  type SignedCheckpointInput,
  type TypingProof,
} from '@typedcode/shared';
import { setStorageNamespace, tabsKey } from '../../../core/storageKeys.js';
import { unknownEdit } from '../../../editor/unknownEdit.js';
import { initSessionStorageService, type SessionStorageService } from '../../../services/SessionStorageService.js';
import type {
  SignedCheckpointEnvelopeV1,
  SignedCheckpointEnvelopeV2,
} from '../../../services/SignedCheckpointService.js';
import type { VerificationUIResult } from '../TabVerificationUI.js';

vi.mock('monaco-editor', () => ({
  editor: {
    createModel: (content: string) => {
      let value = content;
      return {
        getValue: () => value,
        setValue: (next: string) => {
          value = next;
        },
        dispose: () => {},
      };
    },
    setModelLanguage: () => {},
  },
}));

vi.mock('../../../services/TurnstileService.js', () => ({
  isTurnstileConfigured: () => true,
  performTurnstileVerification: vi.fn(),
}));

const ui = vi.hoisted(() => ({ performVerificationWithUI: vi.fn() }));
vi.mock('../TabVerificationUI.js', () => ui);

vi.mock('../../../i18n/index.js', () => ({ t: (key: string) => key }));

const spec = vi.hoisted(() => ({ next: 'typing-proof@1' as ProofWriterSpec }));
vi.mock('../../../config/proofSpec.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../config/proofSpec.js')>()),
  resolveNewTabProofSpec: () => spec.next,
}));

const { TabManager } = await import('../TabManager.js');
type Manager = InstanceType<typeof TabManager>;
type Tab = NonNullable<ReturnType<Manager['getTab']>>;
type SignedSpec = Exclude<ProofWriterSpec, 'legacy'>;
type Envelope = SignedCheckpointEnvelopeV1 | SignedCheckpointEnvelopeV2;

const PATHS = ['sessionStorage', 'sessionStorage V1', 'IndexedDB', 'closed tab'] as const;
type RestorePath = (typeof PATHS)[number];

const ISSUED_AT = '2026-12-20T00:00:00.000Z';
const components = { userAgent: 'restored signatures test', language: 'en' } as unknown as FingerprintComponents;
const FINGERPRINT_HASH = typingProofV1.computeFingerprintHashV1(components);

let signer: SessionStartSigner;
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  signer = { keyId: 'restored-signatures-key', privateKey: pair.privateKey };
});

/** 届いた要求をすべて覚えて署名する。重なりや番号の飛びは断らないので、要求の列を見れば editor の送り方が分かる */
class SigningServer {
  online = false;
  readonly requests: Array<SignedCheckpointInput & { proofSpec: SignedSpec }> = [];

  readonly fetch = async (_url: string, init: RequestInit): Promise<Response> => {
    const input = JSON.parse(String(init.body)) as SigningServer['requests'][number];
    this.requests.push(input);
    const serverTimestamp = new Date(Date.parse(ISSUED_AT) + this.requests.length * 1000).toISOString();
    const sign = input.proofSpec === 'typing-proof@2' ? signCheckpointV2 : signCheckpointV1;
    const envelope = await sign(input, { serverTimestamp, firstSeenAt: ISSUED_AT }, signer);
    return { ok: true, status: 200, json: async () => ({ envelope }) } as unknown as Response;
  };
}

/** PoSW Web Worker のスタブ (PoSW の値そのものは関心外) */
class MockPoswWorker {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  addEventListener(): void {}
  postMessage(message: Record<string, unknown>): void {
    const { requestId, iterations } = message;
    const data = { type: 'posw-result', requestId, iterations, nonce: 'n', intermediateHash: 'h', computeTimeMs: 1 };
    queueMicrotask(() => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}

let server: SigningServer;
let storage: SessionStorageService;
const pages: Manager[] = [];

/** 新しく開いたページの TabManager */
function openPage(): Manager {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  const page = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  // initialize() は復元まで行うので、fingerprint だけ直接入れる
  Object.assign(page as unknown as { fingerprint: string; fingerprintComponents: FingerprintComponents }, {
    fingerprint: FINGERPRINT_HASH,
    fingerprintComponents: components,
  });
  pages.push(page);
  return page;
}

/** サーバにアンカーしたタブ (root に署名用の token を持つ)。legacy は token を取らないので、どこにもアンカーしない */
async function createTab(page: Manager, tabSpec: ProofWriterSpec): Promise<Tab> {
  spec.next = tabSpec;
  const issue = tabSpec === 'typing-proof@2' ? issueSessionTokenV2 : issueSessionTokenV1;
  const sessionToken =
    tabSpec === 'legacy'
      ? null
      : await issue(
          { sessionId: storage.getCurrentSessionId()!, fingerprintHash: FINGERPRINT_HASH },
          { serverNonce: 'c'.repeat(64), issuedAt: ISSUED_AT, turnstileVerified: true, hostname: null, action: null },
          signer
        );
  ui.performVerificationWithUI.mockResolvedValue({
    verificationState: 'verified',
    verificationDetails: { timestamp: ISSUED_AT },
    attestationData: {
      verified: true,
      score: 1,
      action: 'create_tab',
      timestamp: ISSUED_AT,
      hostname: 'localhost',
      signature: 'unsigned',
    },
    result: { success: true },
    sessionToken,
    lateSessionToken: Promise.resolve(null),
  } as unknown as VerificationUIResult);
  return (await page.createTab('a.c', 'c', ''))!;
}

/** 1 文字打って書き出す。書き出しが、打った文字のイベントにチェックポイントを作る */
async function typeAndExport(tab: Tab, text: string): Promise<void> {
  const proof = tab.typingProof;
  const content = tab.model.getValue();
  tab.model.setValue(content + text);
  await proof.recordEvent({
    type: 'contentChange',
    inputType: 'insertText',
    data: text,
    rangeOffset: content.length,
    rangeLength: 0,
    edit: unknownEdit(proof.nextEditGroup()),
  });
  if (proof.spec === 'legacy') await proof.exportProof(content + text);
  else if (proof.spec === 'typing-proof@1') await proof.exportProofV1(content + text);
  else await proof.exportProofV2(content + text);
}

const allSigned = (tab: Tab): Promise<void> =>
  vi.waitFor(() => expect(tab.signedCheckpointService!.pendingCount()).toBe(0));

const unsignedEventIndexes = (proof: TypingProof): number[] =>
  proof.checkpoints.filter((cp) => !cp.signature).map((cp) => cp.eventIndex);

/** 通信が切れたまま、2 回書き出して未署名のチェックポイントを残す。`signedFirst` なら、その前に 1 回は署名まで済ませる */
async function leaveUnsigned(tab: Tab, { signedFirst = false } = {}): Promise<void> {
  if (signedFirst) {
    server.online = true;
    await typeAndExport(tab, 's');
    await allSigned(tab);
    server.online = false;
  }
  await typeAndExport(tab, 'a');
  await typeAndExport(tab, 'b');
}

const settled = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

/** 保存済みのイベントの行を 1 つだけ消す (書き込みが 1 件失われた保存内容にする) */
async function loseStoredEvent(tabId: string, sequence: number): Promise<void> {
  const [database] = await indexedDB.databases();
  const db = await settled(indexedDB.open(database!.name!));
  const events = db.transaction(['events'], 'readwrite').objectStore('events');
  const key = await settled(events.index('tabId_eventIndex').getKey([tabId, sequence]));
  await settled(events.delete(key!));
  db.close();
}

/** ページを保存して離れ、通信が戻ってから、別のページの TabManager で `path` から戻す。返すのは戻したページ */
async function leaveAndRestore(
  page: Manager,
  path: RestorePath,
  spoilSavedContent: () => Promise<void> = async () => {}
): Promise<Manager> {
  const tabs = page.getAllTabs();
  for (const tab of tabs) {
    await page.whenEventsAppended(tab.id);
    tab.signedCheckpointService!.dispose();
  }
  await page.flushToIndexedDB();
  if (path === 'sessionStorage V1') {
    const saved = JSON.parse(sessionStorage.getItem(tabsKey())!);
    for (const tab of tabs) saved.tabs[tab.id].proofState = tab.typingProof.serializeState();
    sessionStorage.setItem(tabsKey(), JSON.stringify({ ...saved, version: 1 }));
  } else if (path !== 'sessionStorage') {
    sessionStorage.clear();
  }
  if (path === 'closed tab') {
    for (const tab of tabs) page.deleteTab(tab.id);
    await page.whenTabsRetired();
  }
  await spoilSavedContent();

  server.online = true;
  server.requests.length = 0;
  const restored = openPage();
  if (path === 'closed tab') for (const tab of tabs) await restored.reopenArchivedTab(tab.id);
  else await restored.loadFromStorage();
  return restored;
}

const linkHashOf = (envelope: Envelope): string =>
  envelope.payload.specVersion === 2
    ? typingProofV2.computeCheckpointLinkHashV2(envelope.payload)
    : typingProofV1.computeCheckpointLinkHashV1(envelope.payload);

/** `proof` の署名が、先頭から順に 1 回ずつ送った要求で得たものなら、`signedBefore` 件目より後の要求はこうなる */
function chainedRequests(proof: TypingProof, signedBefore: number) {
  const envelopes = proof.checkpoints.map((cp) => cp.signature as unknown as Envelope);
  return envelopes.slice(signedBefore).map(({ payload }, offset) => {
    const checkpointIndex = signedBefore + offset;
    const previous = envelopes[checkpointIndex - 1];
    return {
      eventIndex: proof.checkpoints[checkpointIndex]!.eventIndex,
      checkpointIndex,
      previousSignedCheckpointHash: previous ? linkHashOf(previous) : null,
      totalEventsSincePrevious: payload.eventIndex - (previous?.payload.eventIndex ?? -1),
    };
  });
}

const sentRequests = () =>
  server.requests.map(({ eventIndex, checkpointIndex, previousSignedCheckpointHash, totalEventsSincePrevious }) => ({
    eventIndex,
    checkpointIndex,
    previousSignedCheckpointHash,
    totalEventsSincePrevious,
  }));

/** 送れるものがあれば、もう送り始めている所まで進める */
const letRequestsStart = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(async () => {
  server = new SigningServer();
  globalThis.indexedDB = new IDBFactory();
  setStorageNamespace('');
  const items = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  });
  vi.stubGlobal('navigator', {
    userAgent: 'restored signatures test',
    get onLine() {
      return server.online;
    },
  });
  vi.stubGlobal('Worker', MockPoswWorker);
  vi.stubGlobal('fetch', server.fetch);
  vi.stubEnv('VITE_API_URL', 'http://api.test');
  vi.spyOn(TabManager.prototype, 'saveToStorage').mockImplementation(() => {});
  for (const method of ['log', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  storage = await initSessionStorageService();
  await storage.createSession();
});

afterEach(() => {
  for (const page of pages.splice(0)) for (const tab of page.getAllTabs()) tab.signedCheckpointService?.dispose();
  storage.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe.each(['typing-proof@1', 'typing-proof@2'] as const)('the unsigned checkpoints of a %s tab', (tabSpec) => {
  it.each(PATHS)('are each sent for signing once when the tab comes back from %s, with no operation', async (path) => {
    const page = openPage();
    const tab = await createTab(page, tabSpec);
    await leaveUnsigned(tab);
    const unsigned = unsignedEventIndexes(tab.typingProof);

    const restored = (await leaveAndRestore(page, path)).getTab(tab.id)!;
    await allSigned(restored);

    expect(server.requests.map((request) => request.eventIndex)).toEqual(unsigned);
    expect(sentRequests()).toEqual(chainedRequests(restored.typingProof, 0));
  });

  it.each(PATHS)('continue the chain of the ones signed before the tab came back from %s', async (path) => {
    const page = openPage();
    const tab = await createTab(page, tabSpec);
    await leaveUnsigned(tab, { signedFirst: true });
    const unsigned = unsignedEventIndexes(tab.typingProof);
    const signedBefore = tab.typingProof.checkpoints.length - unsigned.length;

    const restored = (await leaveAndRestore(page, path)).getTab(tab.id)!;
    await allSigned(restored);

    expect(signedBefore).toBeGreaterThan(0);
    expect(server.requests.map((request) => request.eventIndex)).toEqual(unsigned);
    expect(sentRequests()).toEqual(chainedRequests(restored.typingProof, signedBefore));
  });

  // V1 はイベントも sessionStorage に持つので、IndexedDB の行が欠けても切り詰めない
  it.each(PATHS.filter((path) => path !== 'sessionStorage V1'))(
    'are never sent when the record was cut at a missing event on the way back from %s (#900)',
    async (path) => {
      const page = openPage();
      const tab = await createTab(page, tabSpec);
      await leaveUnsigned(tab, { signedFirst: true });
      const lost = tab.typingProof.events.length;
      await typeAndExport(tab, 'c');
      await typeAndExport(tab, 'd');

      const restored = (await leaveAndRestore(page, path, () => loseStoredEvent(tab.id, lost))).getTab(tab.id)!;
      await letRequestsStart();

      expect(server.requests).toEqual([]);
      expect(restored.typingProof.events).toHaveLength(lost);
      expect(unsignedEventIndexes(restored.typingProof).length).toBeGreaterThan(0);
    }
  );
});

describe('the unsigned checkpoints of a tab that holds no token', () => {
  // 署名の token はセッション単位 (ADR-0027)。テンプレートのタブは token を持たず、同じセッションのタブの token で署名する
  it.each(PATHS.filter((path) => path !== 'closed tab'))(
    'are sent once after the session comes back from %s, even when the tab with the token is restored later',
    async (path) => {
      const page = openPage();
      spec.next = 'typing-proof@1';
      const template = (await page.createTabFromTemplate('b.c', 'c', '', null))!;
      const anchored = await createTab(page, 'typing-proof@1');
      await leaveUnsigned(template);
      await leaveUnsigned(anchored);
      const unsigned = [template, anchored].map(({ id, typingProof }) => [id, unsignedEventIndexes(typingProof)]);

      const restored = await leaveAndRestore(page, path);
      for (const tab of restored.getAllTabs()) await allSigned(tab);

      const sent = [template, anchored].map(({ id }) => [
        id,
        server.requests.filter((request) => request.tabId === id).map((request) => request.eventIndex),
      ]);
      expect(restored.getAllTabs().map((tab) => tab.id)).toEqual([template.id, anchored.id]);
      expect(sent).toEqual(unsigned);
    }
  );

  // editor は legacy の token を取らない。同じセッションにある別の仕様の token も使わない
  it.each(PATHS)('stay unsigned in a legacy tab that comes back from %s (#963)', async (path) => {
    const page = openPage();
    await createTab(page, 'typing-proof@1');
    const legacy = await createTab(page, 'legacy');
    await leaveUnsigned(legacy);
    const unsigned = unsignedEventIndexes(legacy.typingProof);

    const restored = (await leaveAndRestore(page, path)).getTab(legacy.id)!;
    await letRequestsStart();

    expect(server.requests).toEqual([]);
    expect(unsigned.length).toBeGreaterThan(0);
    expect(unsignedEventIndexes(restored.typingProof)).toEqual(unsigned);
  });
});
