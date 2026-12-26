/**
 * 復元の途中に求められた保存は、全タブを一覧に入れ終えるまで書かない (#1263)。
 *
 * 3 つのタブを保存して離れ、別のページの TabManager で戻す。その途中 (2 つ目のタブの IndexedDB の読み込みを待つ間) に、
 * 1 つ目のタブの署名が通る。署名の付与は保存を求める (#654) が、そのとき書くと sessionStorage と IndexedDB に
 * 1 つ目のタブだけの並びが残り、その後の再読み込みで残りのタブが出なくなる。戻し方は sessionStorage V2・V1・IndexedDB の
 * 3 通り (閉じたタブの開き直しは、1 タブを組み立て終えてから一覧に入れるので、途中までの一覧ができない)。
 *
 * TabManager・SignedCheckpointService・CheckpointReceiptRecorder・TypingProof・保存層 (fake-indexeddb)・保存のデバウンスは
 * 本物で、Monaco・Turnstile・PoSW Worker・署名サーバの境界だけをスタブする。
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
  type FingerprintComponents,
  type ProofWriterSpec,
  type SignedCheckpointInput,
  type TypingProof,
} from '@typedcode/shared';
import { setStorageNamespace, tabsKey } from '../../../core/storageKeys.js';
import { unknownEdit } from '../../../editor/unknownEdit.js';
import { initSessionStorageService, type SessionStorageService } from '../../../services/SessionStorageService.js';
import type { VerificationUIResult } from '../TabVerificationUI.js';

/** 次に作るモデルを作れなくする (復元を例外で抜けさせる) */
const models = vi.hoisted(() => ({ failNext: false }));
vi.mock('monaco-editor', () => ({
  editor: {
    createModel: (content: string) => {
      if (models.failNext) {
        models.failNext = false;
        throw new Error('the model could not be created');
      }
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

/** 保存の待ちと実行中の書き込みは `TabPersistence` が持つ (#1343) */
interface SaveInternals {
  persistence: {
    saveDebounceTimer: ReturnType<typeof setTimeout> | null;
    currentSavePromise: Promise<void> | null;
  };
}

const PATHS = ['sessionStorage', 'sessionStorage V1', 'IndexedDB'] as const;
type RestorePath = (typeof PATHS)[number];

const ISSUED_AT = '2026-12-21T00:00:00.000Z';
const components = { userAgent: 'restore save test', language: 'en' } as unknown as FingerprintComponents;
const FINGERPRINT_HASH = typingProofV1.computeFingerprintHashV1(components);

let signer: SessionStartSigner;
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  signer = { keyId: 'restore-save-key', privateKey: pair.privateKey };
});

/** 届いた要求に署名する。通信が切れている間は、署名サービスが送らない (`navigator.onLine`) */
class SigningServer {
  online = false;
  private signed = 0;

  readonly fetch = async (_url: string, init: RequestInit): Promise<Response> => {
    const input = JSON.parse(String(init.body)) as SignedCheckpointInput & { proofSpec: SignedSpec };
    this.signed++;
    const serverTimestamp = new Date(Date.parse(ISSUED_AT) + this.signed * 1000).toISOString();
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
/** sessionStorage にタブの状態を書いた回数 */
let tabStateWrites: number;
const pages: Manager[] = [];
/** 止めてある読み込みと、その間に走っている復元 (後片付けで流し切る) */
const heldRestores: Array<{ release: () => void; restoring: Promise<boolean> }> = [];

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

/** サーバにアンカーしたタブ (root に署名用の token を持つ) */
async function createTab(page: Manager, tabSpec: SignedSpec, filename: string): Promise<Tab> {
  spec.next = tabSpec;
  const issue = tabSpec === 'typing-proof@2' ? issueSessionTokenV2 : issueSessionTokenV1;
  const sessionToken = await issue(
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
  return (await page.createTab(filename, 'c', ''))!;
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
  if (proof.spec === 'typing-proof@2') await proof.exportProofV2(content + text);
  else await proof.exportProofV1(content + text);
}

const unsignedCount = (tab: Tab): number => tab.typingProof.checkpoints.filter((cp) => !cp.signature).length;

/** 頼まれた保存 (デバウンスの待ちと、その書き込み) が片付くまで待つ */
const savesSettled = (page: Manager): Promise<void> =>
  vi.waitFor(() => {
    const { saveDebounceTimer, currentSavePromise } = (page as unknown as SaveInternals).persistence;
    expect(saveDebounceTimer).toBeNull();
    expect(currentSavePromise).toBeNull();
  });

/**
 * 通信が切れたまま 3 つのタブを作り、1 つ目のタブにだけ未署名のチェックポイントを残して離れる。返すのはタブの id (作った順)。
 * typing-proof@2 のタブは最初のイベントにチェックポイントを作るので、打たずに残る
 */
async function leaveThreeTabs(path: RestorePath, firstSpec: SignedSpec = 'typing-proof@1'): Promise<string[]> {
  const page = openPage();
  const first = await createTab(page, firstSpec, 'a.c');
  if (firstSpec === 'typing-proof@1') await typeAndExport(first, 'a');
  const tabs = [first, await createTab(page, 'typing-proof@1', 'b.c'), await createTab(page, 'typing-proof@1', 'c.c')];
  expect(unsignedCount(first)).toBeGreaterThan(0);

  for (const tab of tabs) {
    await page.whenEventsAppended(tab.id);
    tab.signedCheckpointService!.dispose();
  }
  await page.flushToIndexedDB();
  page.suspendPersistence();
  if (path === 'sessionStorage V1') {
    const saved = JSON.parse(sessionStorage.getItem(tabsKey())!);
    for (const tab of tabs) saved.tabs[tab.id].proofState = tab.typingProof.serializeState();
    sessionStorage.setItem(tabsKey(), JSON.stringify({ ...saved, version: 1 }));
  } else if (path === 'IndexedDB') {
    sessionStorage.clear();
  }
  tabStateWrites = 0;
  return tabs.map((tab) => tab.id);
}

/** 別のページで戻し始め、`heldTabId` のタブの IndexedDB の読み込み (保全した元のコード) で止めておく */
async function restoreUntilReading(
  heldTabId: string
): Promise<{ page: Manager; restoring: Promise<boolean>; release: () => void }> {
  const read = storage.getUnprovenContents.bind(storage);
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let reached!: () => void;
  const reading = new Promise<void>((resolve) => {
    reached = resolve;
  });
  let held = false;
  vi.spyOn(storage, 'getUnprovenContents').mockImplementation(async (tabId) => {
    if (tabId === heldTabId && !held) {
      held = true;
      reached();
      await released;
    }
    return read(tabId);
  });

  const page = openPage();
  const restoring = page.loadFromStorage();
  heldRestores.push({ release, restoring });
  await reading;
  return { page, restoring, release };
}

/** 通信が戻り、待っていた署名が通る (ブラウザの `online` の代わりに、待っている署名を送り直させる) */
async function signatureArrives(page: Manager, tabId: string): Promise<void> {
  const tab = page.getTab(tabId)!;
  server.online = true;
  tab.signedCheckpointService!.retryPendingSignatures();
  await vi.waitFor(() => expect(tab.signedCheckpointService!.pendingCount()).toBe(0));
  await savesSettled(page);
}

/** 再読み込みが読む所にある、開いているタブの並び (sessionStorage は並びと中身の両方) */
async function savedTabLists(): Promise<{
  sessionStorage: { tabOrder: string[]; tabs: string[] } | null;
  indexedDB: string[] | undefined;
}> {
  const raw = sessionStorage.getItem(tabsKey());
  const saved = raw ? JSON.parse(raw) : null;
  return {
    sessionStorage: saved && { tabOrder: saved.tabOrder, tabs: Object.keys(saved.tabs) },
    indexedDB: (await storage.getLatestSession())?.tabOrder,
  };
}

const expectedLists = (path: RestorePath, ids: string[]) => ({
  sessionStorage: path === 'IndexedDB' ? null : { tabOrder: ids, tabs: ids },
  indexedDB: ids,
});

/** sessionStorage と IndexedDB の tabs 行にある、そのタブの署名済みのチェックポイントの数 */
async function savedSignatureCounts(tabId: string): Promise<{ sessionStorage: number; indexedDB: number }> {
  const saved = JSON.parse(sessionStorage.getItem(tabsKey()) ?? '{"tabs":{}}');
  const signed = (checkpoints: Array<{ signature?: unknown }> | undefined): number =>
    (checkpoints ?? []).filter((cp) => cp.signature).length;
  return {
    sessionStorage: signed(saved.tabs[tabId]?.proofState.checkpoints),
    indexedDB: signed((await storage.getTab(tabId))?.checkpoints),
  };
}

/** 再読み込みしたページに戻ったタブの id */
async function reloadedTabIds(): Promise<string[]> {
  const reloaded = openPage();
  await reloaded.loadFromStorage();
  return reloaded.getAllTabs().map((tab) => tab.id);
}

beforeEach(async () => {
  server = new SigningServer();
  globalThis.indexedDB = new IDBFactory();
  setStorageNamespace('');
  models.failNext = false;
  tabStateWrites = 0;
  const items = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (key === tabsKey()) tabStateWrites++;
      items.set(key, value);
    },
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
  });
  vi.stubGlobal('navigator', {
    userAgent: 'restore save test',
    get onLine() {
      return server.online;
    },
  });
  vi.stubGlobal('Worker', MockPoswWorker);
  vi.stubGlobal('fetch', server.fetch);
  vi.stubEnv('VITE_API_URL', 'http://api.test');
  for (const method of ['log', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  storage = await initSessionStorageService();
  await storage.createSession();
});

afterEach(async () => {
  for (const { release, restoring } of heldRestores.splice(0)) {
    release();
    await restoring;
  }
  for (const page of pages.splice(0)) {
    for (const tab of page.getAllTabs()) tab.signedCheckpointService?.dispose();
    await savesSettled(page);
    page.suspendPersistence();
  }
  storage.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a save requested while three tabs are restored', () => {
  it.each(PATHS)(
    'leaves the list of all three tabs in sessionStorage and IndexedDB when a signature arrives while the second tab is read back from %s',
    async (path) => {
      const ids = await leaveThreeTabs(path);
      const { page } = await restoreUntilReading(ids[1]!);

      await signatureArrives(page, ids[0]!);

      expect(page.getAllTabs().map((tab) => tab.id)).toEqual([ids[0]]);
      expect(await savedTabLists()).toEqual(expectedLists(path, ids));
    }
  );

  it.each(PATHS)('lets a reload at that moment bring all three tabs back from %s in their order', async (path) => {
    const ids = await leaveThreeTabs(path);
    const { page } = await restoreUntilReading(ids[1]!);
    await signatureArrives(page, ids[0]!);

    expect(await reloadedTabIds()).toEqual(ids);
  });

  it.each(PATHS)(
    'lets a reload bring all three tabs back from %s when the page is left while the second tab is read back',
    async (path) => {
      const ids = await leaveThreeTabs(path);
      const { page } = await restoreUntilReading(ids[1]!);

      // beforeunload が同期で書く保存 (`saveToStorageSync`)
      page.saveToStorageSync();

      expect(await savedTabLists()).toEqual(expectedLists(path, ids));
      expect(await reloadedTabIds()).toEqual(ids);
    }
  );

  it.each(PATHS)(
    'is made exactly once after the restore from %s ends, with all three tabs and the signature',
    async (path) => {
      const ids = await leaveThreeTabs(path);
      const { page, restoring, release } = await restoreUntilReading(ids[1]!);
      await signatureArrives(page, ids[0]!);

      release();
      expect(await restoring).toBe(true);
      await savesSettled(page);

      expect(tabStateWrites).toBe(1);
      expect(await savedTabLists()).toEqual({ sessionStorage: { tabOrder: ids, tabs: ids }, indexedDB: ids });
      expect(await savedSignatureCounts(ids[0]!)).toEqual({ sessionStorage: 1, indexedDB: 1 });
    }
  );

  // IndexedDB からの復元は、例外を自分で捕まえて false を返す (ふつうに抜ける) ので、例外が復元の外へ出る 2 通りで見る
  it.each(PATHS.filter((path) => path !== 'IndexedDB'))(
    'is still made when the restore from %s throws after it was requested',
    async (path) => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const ids = await leaveThreeTabs(path);
      const { page, restoring, release } = await restoreUntilReading(ids[1]!);
      await signatureArrives(page, ids[0]!);

      models.failNext = true;
      release();
      expect(await restoring).toBe(false);
      await savesSettled(page);

      expect(await savedSignatureCounts(ids[0]!)).toEqual({ sessionStorage: 1, indexedDB: 1 });
    }
  );
});

describe('the receipt of a signature that arrives while the tabs are restored', () => {
  /** 受領を記録したときに、復元が終わっていたか */
  function watchReceipts(proof: TypingProof, restoreEnded: () => boolean): boolean[] {
    const record = proof.recordCheckpointReceived.bind(proof);
    const endedAtRecord: boolean[] = [];
    vi.spyOn(proof, 'recordCheckpointReceived').mockImplementation((envelope) => {
      endedAtRecord.push(restoreEnded());
      return record(envelope);
    });
    return endedAtRecord;
  }

  it.each(PATHS)(
    'is recorded in a typing-proof@2 tab after the restore from %s ends and saves the signature (#1147)',
    async (path) => {
      const ids = await leaveThreeTabs(path, 'typing-proof@2');
      const { page, restoring, release } = await restoreUntilReading(ids[1]!);
      let ended = false;
      void restoring.finally(() => {
        ended = true;
      });
      const first = page.getTab(ids[0]!)!;
      const recordedAfterRestore = watchReceipts(first.typingProof, () => ended);
      await signatureArrives(page, ids[0]!);

      release();
      await restoring;
      await vi.waitFor(() => expect(recordedAfterRestore).toHaveLength(1));

      expect(recordedAfterRestore).toEqual([true]);
      expect(await savedSignatureCounts(ids[0]!)).toEqual({ sessionStorage: 1, indexedDB: 1 });
    }
  );
});
