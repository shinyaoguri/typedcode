/**
 * sessionStorage の控えに載る前にページが無くなったタブも、次の起動で開いているタブとして戻る (#1270)。
 *
 * 開き直し・作成・閉じる操作は、IndexedDB の行と sessionStorage の控えを別の時に書く。その間でページが無くなると、
 * 「行は開いているのに控えに無い」タブが残り、控えの一覧だけを戻すと、開いているタブにも閉じたタブの一覧にも出ない。
 *
 * TabManager・TypingProof・保存層 (fake-indexeddb)・保存のデバウンスは本物で、Monaco・Turnstile・PoSW Worker・
 * 署名サービスの生成だけをスタブする。
 */

import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { typingProofV1, type FingerprintComponents, type HumanAttestationEventData } from '@typedcode/shared';
import { setStorageNamespace, tabsKey } from '../../../core/storageKeys.js';
import { unknownEdit } from '../../../editor/unknownEdit.js';
import { initSessionStorageService, type SessionStorageService } from '../../../services/SessionStorageService.js';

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
  isTurnstileConfigured: () => false,
  performTurnstileVerification: vi.fn(),
}));

vi.mock('../TabVerificationUI.js', () => ({ performVerificationWithUI: vi.fn() }));

vi.mock('../../../i18n/index.js', () => ({ t: (key: string) => key }));

/** 未署名のチェックポイントの送り直しを頼まれたタブ */
const signing = vi.hoisted(() => ({ onRetry: (_tabId: string): void => {} }));
vi.mock('../../../services/SignedCheckpointService.js', () => ({
  createSignedCheckpointServiceIfEnabled: ({ tabId }: { tabId: string }) => ({
    restore: async () => {},
    handleNewCheckpoint: () => {},
    retryPendingSignatures: () => signing.onRetry(tabId),
    dispose: () => {},
  }),
}));

/** 新しいタブの仕様。null なら既定のまま。記録を計算中のままにするテストだけ、PoSW を計算する仕様にする */
const recording = vi.hoisted(() => ({ spec: null as 'typing-proof@1' | null }));
vi.mock('../../../config/proofSpec.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../config/proofSpec.js')>();
  return { ...actual, resolveNewTabProofSpec: () => recording.spec ?? actual.resolveNewTabProofSpec() };
});

const { TabManager } = await import('../TabManager.js');
type Manager = InstanceType<typeof TabManager>;
type Tab = NonNullable<ReturnType<Manager['getTab']>>;
type CreateTabOptions = NonNullable<Parameters<Manager['createTab']>[3]>;

const components = { userAgent: 'restore unlisted test', language: 'en' } as unknown as FingerprintComponents;

const sharedAttestation: HumanAttestationEventData = {
  verified: true,
  score: 1,
  action: 'create_tab',
  timestamp: '2026-01-01T00:00:00.000Z',
  hostname: 'localhost',
  signature: 'mock-signature',
  success: true,
};

/** PoSW Web Worker のスタブ。`hold` の間は返答せず、記録を計算中のままにする */
class MockPoswWorker {
  static hold = false;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  addEventListener(): void {}
  postMessage(message: Record<string, unknown>): void {
    if (MockPoswWorker.hold) return;
    const { requestId, iterations } = message;
    const data = { type: 'posw-result', requestId, iterations, nonce: 'n', intermediateHash: 'h', computeTimeMs: 1 };
    queueMicrotask(() => this.onmessage?.({ data } as MessageEvent));
  }
  terminate(): void {}
}

let storage: SessionStorageService;
/** sessionStorage にタブの控えを書いた回数 */
let tabStateWrites = 0;
const pages: Manager[] = [];

/** 新しく開いたページの TabManager */
function openPage(): Manager {
  const editor = { setModel: vi.fn(), saveViewState: vi.fn(() => null), restoreViewState: vi.fn() };
  const page = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  // initialize() は復元まで行うので、fingerprint だけ直接入れる
  Object.assign(page as unknown as { fingerprint: string; fingerprintComponents: FingerprintComponents }, {
    fingerprint: typingProofV1.computeFingerprintHashV1(components),
    fingerprintComponents: components,
  });
  pages.push(page);
  return page;
}

/** 起動し直したページ (同じブラウザのタブなので、sessionStorage の控えから戻す) */
async function restart(): Promise<Manager> {
  const page = openPage();
  expect(await page.loadFromStorage()).toBe(true);
  return page;
}

async function openTab(page: Manager, filename: string, text = '', options?: CreateTabOptions): Promise<Tab> {
  const tab = (await page.createTab(filename, 'c', '', { sharedAttestation, ...options }))!;
  if (text) await type(tab, text);
  await page.whenEventsAppended(tab.id);
  return tab;
}

function type(tab: Tab, data: string): Promise<unknown> {
  const rangeOffset = tab.model.getValue().length;
  tab.model.setValue(tab.model.getValue() + data);
  const edit = unknownEdit(tab.typingProof.nextEditGroup());
  return tab.typingProof.recordEvent({
    type: 'contentChange',
    inputType: 'insertText',
    data,
    rangeOffset,
    rangeLength: 0,
    edit,
  });
}

/** 頼まれた保存 (デバウンスの待ちと、その書き込み) が片付くまで待つ */
const savesSettled = (page: Manager): Promise<void> =>
  vi.waitFor(() => {
    const { saveDebounceTimer, currentSavePromise } = (page as unknown as { persistence: Record<string, unknown> })
      .persistence;
    expect(saveDebounceTimer).toBeNull();
    expect(currentSavePromise).toBeNull();
  });

async function close(page: Manager, tabId: string): Promise<void> {
  page.deleteTab(tabId);
  await page.whenTabsRetired();
  await savesSettled(page);
}

/** ページが落ちる: beforeunload の同期の保存も、待っているデバウンスの保存も走らない */
const crash = (page: Manager): void => page.suspendPersistence();

/** ふつうに離れる: beforeunload が同期で控えを書く */
function leave(page: Manager): void {
  page.saveToStorageSync();
  crash(page);
}

const ids = (page: Manager): string[] => page.getAllTabs().map((tab) => tab.id);
const savedState = () => JSON.parse(sessionStorage.getItem(tabsKey())!);

/** 閉じたタブ a と、開いているタブ b があるページで a を開き直し、デバウンスの保存の前に落ちる */
async function crashRightAfterReopening(): Promise<{ a: string; b: string }> {
  const page = openPage();
  const a = await openTab(page, 'a.c', 'reopened');
  const b = await openTab(page, 'b.c', 'kept');
  await close(page, a.id);

  expect(await page.reopenArchivedTab(a.id)).not.toBeNull();
  crash(page);

  // 塞ぎたい窓に居る: 行は開いているのに、控えには無い
  expect((await storage.getTab(a.id))?.archived).toBeUndefined();
  expect(savedState().tabOrder).toEqual([b.id]);
  tabStateWrites = 0;
  return { a: a.id, b: b.id };
}

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  setStorageNamespace('');
  MockPoswWorker.hold = false;
  recording.spec = null;
  signing.onRetry = () => {};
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
  vi.stubGlobal('Worker', MockPoswWorker);
  for (const method of ['log', 'warn'] as const) vi.spyOn(console, method).mockImplementation(() => {});
  storage = await initSessionStorageService();
  await storage.createSession();
});

afterEach(async () => {
  for (const page of pages.splice(0)) {
    await savesSettled(page);
    page.suspendPersistence();
  }
  storage.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a page that ends right after a closed tab is reopened (#1270)', () => {
  it('brings the reopened tab back once, after the saved tabs, with its code', async () => {
    const { a, b } = await crashRightAfterReopening();

    const page = await restart();

    expect(ids(page)).toEqual([b, a]);
    expect(page.getTab(a)!.model.getValue()).toBe('reopened');
  });

  it('keeps the saved active tab active', async () => {
    const { b } = await crashRightAfterReopening();

    const page = await restart();

    expect(page.getActiveTab()?.id).toBe(b);
  });

  it('saves the list with the reopened tab once, after the restore, so that the next restart has it too', async () => {
    const { a, b } = await crashRightAfterReopening();

    const page = await restart();
    expect(tabStateWrites).toBe(0);
    await savesSettled(page);

    expect(tabStateWrites).toBe(1);
    expect(savedState().tabOrder).toEqual([b, a]);
    crash(page);
    expect(ids(await restart())).toEqual([b, a]);
  });

  it('asks for the unsigned checkpoints of the reopened tab once it is in the list (#1197)', async () => {
    const { a, b } = await crashRightAfterReopening();
    const listedAtRetry = new Map<string, string[]>();
    signing.onRetry = (tabId) => listedAtRetry.set(tabId, ids(pages.at(-1)!));

    await restart();

    expect(listedAtRetry).toEqual(
      new Map([
        [b, [b, a]],
        [a, [b, a]],
      ])
    );
  });

  it('brings the reopened tab back when the page is left normally while its row is being written', async () => {
    const page = openPage();
    const a = await openTab(page, 'a.c', 'reopened');
    const b = await openTab(page, 'b.c');
    await close(page, a.id);
    const saveTab = storage.saveTab.bind(storage);
    vi.spyOn(storage, 'saveTab').mockImplementationOnce(async (row) => {
      page.saveToStorageSync();
      await saveTab(row);
    });
    await page.reopenArchivedTab(a.id);
    crash(page);

    expect(ids(await restart())).toEqual([b.id, a.id]);
  });
});

describe('a page that ends between the two saves of another tab operation', () => {
  it('brings back a new tab whose row was written but not the list', async () => {
    const page = openPage();
    const a = await openTab(page, 'a.c');
    await savesSettled(page);
    const saved = sessionStorage.getItem(tabsKey())!;
    const created = await openTab(page, 'new.c', 'new');
    await savesSettled(page);
    crash(page);
    sessionStorage.setItem(tabsKey(), saved);

    const restarted = await restart();

    expect(ids(restarted)).toEqual([a.id, created.id]);
    expect(restarted.getTab(created.id)!.model.getValue()).toBe('new');
  });

  it('adds several new tabs in the order they were created', async () => {
    const page = openPage();
    const a = await openTab(page, 'a.c');
    await savesSettled(page);
    const saved = sessionStorage.getItem(tabsKey())!;
    const created = [await openTab(page, 'b.c'), await openTab(page, 'c.c'), await openTab(page, 'd.c')];
    await savesSettled(page);
    crash(page);
    sessionStorage.setItem(tabsKey(), saved);
    // 行は id の順に読まれるので、作った順をその逆にする
    const newestFirst = created.map((tab) => tab.id).sort();
    for (const [age, id] of newestFirst.entries()) {
      await storage.saveTab({ ...(await storage.getTab(id))!, createdAt: a.createdAt + 10 - age });
    }

    expect(ids(await restart())).toEqual([a.id, ...newestFirst.reverse()]);
  });

  it('brings back a tab whose closing never finished, because it is not in the closed tabs either', async () => {
    recording.spec = 'typing-proof@1';
    const page = openPage();
    const a = await openTab(page, 'a.c', 'closing');
    const b = await openTab(page, 'b.c');
    await savesSettled(page);
    MockPoswWorker.hold = true;
    void type(a, '!');
    page.deleteTab(a.id);
    leave(page);
    MockPoswWorker.hold = false;
    expect(await page.listArchivedTabs()).toEqual([]);

    const restarted = await restart();

    expect(ids(restarted)).toEqual([b.id, a.id]);
    expect(restarted.getTab(a.id)!.model.getValue()).toBe('closing');
  });
});

describe('the tabs that a restart does not add', () => {
  it('leaves a tab that finished closing in the closed tabs', async () => {
    const page = openPage();
    const a = await openTab(page, 'a.c');
    const b = await openTab(page, 'b.c');
    await close(page, a.id);
    leave(page);

    const restarted = await restart();

    expect(ids(restarted)).toEqual([b.id]);
    expect((await restarted.listArchivedTabs()).map((tab) => tab.id)).toEqual([a.id]);
  });

  it('brings the tabs of an exam back as they were left, with none added', async () => {
    const page = openPage();
    page.setClosedTabPolicy('delete');
    const binding = {
      examId: 'midterm',
      variant: null,
      packageHash: 'a'.repeat(64),
      startToken: 'START',
      problemContentHash: 'b'.repeat(64),
    };
    const problems = [];
    for (const problemId of ['p1', 'p2', 'p3']) {
      problems.push(await openTab(page, `${problemId}.c`, problemId, { examV1: { ...binding, problemId } }));
    }
    page.setExamLock(true);
    await savesSettled(page);
    leave(page);

    const restarted = await restart();

    expect(ids(restarted)).toEqual(problems.map((tab) => tab.id));
    expect(restarted.getAllTabs().map((tab) => tab.model.getValue())).toEqual(['p1', 'p2', 'p3']);
  });

  it('adds no tab to a list that was saved in another session', async () => {
    const { b } = await crashRightAfterReopening();
    sessionStorage.setItem(tabsKey(), JSON.stringify({ ...savedState(), sessionId: 'another-session' }));

    expect(ids(await restart())).toEqual([b]);
  });
});

describe('a restart that cannot read what it would add', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('still brings back every other tab when one row cannot be assembled', async () => {
    const page = openPage();
    const a = await openTab(page, 'a.c');
    await savesSettled(page);
    const saved = sessionStorage.getItem(tabsKey())!;
    const broken = await openTab(page, 'broken.c');
    const c = await openTab(page, 'c.c');
    await savesSettled(page);
    crash(page);
    sessionStorage.setItem(tabsKey(), saved);
    await storage.saveTab({ ...(await storage.getTab(broken.id))!, createdAt: 0, typingProofV2: null });

    const restarted = await restart();

    expect(ids(restarted)).toEqual([a.id, c.id]);
    expect(restarted.getActiveTab()?.id).toBe(a.id);
  });

  it('brings back the saved tabs when the rows of the session cannot be read', async () => {
    const { b } = await crashRightAfterReopening();
    vi.spyOn(storage, 'loadTabs').mockRejectedValue(new Error('read failed'));

    const page = await restart();

    expect(ids(page)).toEqual([b]);
    expect(page.getActiveTab()?.id).toBe(b);
  });
});
