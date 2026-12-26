/**
 * タブを閉じる・開き直すのテスト (#1311 / ADR-1311)。
 *
 * 閉じるとタブの列 (`getOpenTabs`) から外れるだけで、ファイル (`getAllTabs`) と記録は残り、同じ証明の続きに記録できる。
 * 開いていたか閉じていたかは、再読み込み (sessionStorage) とブラウザを閉じた後 (IndexedDB) のどちらでも戻る。
 * ファイルごと外す `deleteTab` は `TabManager.deleteTab.test.ts`。
 *
 * TabManager・TypingProof・保存層 (fake-indexeddb) は本物で、Monaco と Turnstile だけスタブする。
 */

import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { computeHash } from '@typedcode/shared';
import type { FingerprintComponents, HumanAttestationEventData } from '@typedcode/shared';
import { setStorageNamespace } from '../../../core/storageKeys.js';
import { unknownEdit } from '../../../editor/unknownEdit.js';
import { initSessionStorageService, type SessionStorageService } from '../../../services/SessionStorageService.js';

vi.mock('monaco-editor', () => ({
  editor: {
    createModel: (content: string) => ({ getValue: () => content, dispose: () => {} }),
    setModelLanguage: () => {},
  },
}));
vi.mock('../../../services/TurnstileService.js', () => ({
  isTurnstileConfigured: () => false,
  performTurnstileVerification: vi.fn(),
}));
vi.mock('../TabVerificationUI.js', () => ({ performVerificationWithUI: vi.fn() }));
vi.mock('../../../i18n/index.js', () => ({ t: (key: string) => key }));

const { TabManager } = await import('../TabManager.js');

const components = { userAgent: 'close tab test', language: 'en', timezone: 'UTC' } as FingerprintComponents;
const sharedAttestation: HumanAttestationEventData = {
  verified: true,
  score: 1,
  action: 'create_tab',
  timestamp: '2026-01-01T00:00:00.000Z',
  hostname: 'localhost',
  signature: 'mock-signature',
  success: true,
};

/** 開いているページ。次のページを開くときとテストの終わりに保存を止める (遅れて動く保存が、別のテストの DB に書かないように) */
let live: InstanceType<typeof TabManager> | null = null;

/** 1 回のページ読み込み分の TabManager。エディタは表示中のモデルと、戻された表示位置を控える */
async function newPage() {
  live?.suspendPersistence();
  const editor = {
    model: null as unknown,
    setModel: vi.fn((model: unknown) => {
      editor.model = model;
    }),
    saveViewState: vi.fn(() => ({ viewOf: editor.model })),
    restoreViewState: vi.fn(),
  };
  const tabManager = new TabManager(editor as unknown as ConstructorParameters<typeof TabManager>[0]);
  live = tabManager;
  const internals = tabManager as unknown as { fingerprint: string; fingerprintComponents: FingerprintComponents };
  internals.fingerprint = await computeHash(JSON.stringify(components));
  internals.fingerprintComponents = components;
  const onAllTabsClosed = vi.fn();
  const onNoOpenTab = vi.fn();
  tabManager.setOnAllTabsClosed(onAllTabsClosed);
  tabManager.setOnNoOpenTab(onNoOpenTab);
  const open = () => tabManager.getOpenTabs().map((tab) => tab.filename);
  const files = () => tabManager.getAllTabs().map((tab) => tab.filename);
  const create = async (name: string) => (await tabManager.createTab(name, 'c', '', { sharedAttestation }))!;
  return { editor, tabManager, onAllTabsClosed, onNoOpenTab, open, files, create };
}
type Page = Awaited<ReturnType<typeof newPage>>;

async function type(tab: { typingProof: import('@typedcode/shared').TypingProof }, data: string): Promise<void> {
  const proof = tab.typingProof;
  await proof.recordEvent({
    type: 'contentChange',
    inputType: 'insertText',
    data,
    rangeOffset: 0,
    rangeLength: 0,
    edit: unknownEdit(proof.nextEditGroup()),
  });
}

let service: SessionStorageService;

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory();
  setStorageNamespace('');
  const items = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
    clear: () => items.clear(),
  });
  service = await initSessionStorageService();
  await service.createSession();
});

afterEach(() => {
  live?.suspendPersistence();
  live = null;
  service.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('TabManager.closeTab (#1311)', () => {
  let page: Page;
  beforeEach(async () => {
    page = await newPage();
  });

  it('takes the tab out of the strip and keeps the file, then shows another open tab', async () => {
    const [a, b] = [await page.create('a'), await page.create('b')];
    await page.tabManager.switchTab(b.id);

    expect(page.tabManager.closeTab(b.id)).toBe(true);

    expect([page.open(), page.files()]).toEqual([['a'], ['a', 'b']]);
    expect(page.tabManager.getActiveTab()?.id).toBe(a.id);
    expect(page.tabManager.closeTab(b.id)).toBe(false);
  });

  it('opens the same file again where the reader left it, and records on the same chain', async () => {
    const [a, b] = [await page.create('a'), await page.create('b')];
    await page.tabManager.switchTab(b.id);
    await type(b, 'x');
    const hashes = b.typingProof.events.map((event) => event.hash);
    page.tabManager.closeTab(b.id);

    await page.tabManager.switchTab(b.id);
    await type(b, 'y');

    expect(page.open()).toEqual(['a', 'b']);
    expect(page.editor.model).toBe(b.model);
    expect(page.editor.restoreViewState).toHaveBeenLastCalledWith({ viewOf: b.model });
    expect(b.typingProof.events.map((event) => event.hash).slice(0, hashes.length)).toEqual(hashes);
    expect(b.typingProof.events.length).toBeGreaterThan(hashes.length);
    await page.tabManager.switchTab(a.id);
    expect(page.editor.restoreViewState).toHaveBeenLastCalledWith({ viewOf: a.model });
  });

  it('shows no file when the last open tab is closed, without treating the files as gone', async () => {
    const [a, b] = [await page.create('a'), await page.create('b')];

    page.tabManager.closeTab(a.id);
    page.tabManager.closeTab(b.id);

    expect([page.tabManager.getActiveTab(), page.editor.model]).toEqual([null, null]);
    expect([page.open(), page.files()]).toEqual([[], ['a', 'b']]);
    expect([page.onNoOpenTab.mock.calls.length, page.onAllTabsClosed.mock.calls.length]).toEqual([1, 0]);

    page.tabManager.deleteTab(a.id);
    expect(page.onAllTabsClosed).not.toHaveBeenCalled();
    page.tabManager.deleteTab(b.id);
    expect(page.onAllTabsClosed).toHaveBeenCalledOnce();
    await page.tabManager.whenTabsRetired();
  });

  it('shows no file when the open tab is deleted and only closed files are left', async () => {
    const [a, b] = [await page.create('a'), await page.create('b')];
    page.tabManager.closeTab(a.id);

    page.tabManager.deleteTab(b.id);

    expect([page.tabManager.getActiveTab(), page.files()]).toEqual([null, ['a']]);
    expect([page.onNoOpenTab.mock.calls.length, page.onAllTabsClosed.mock.calls.length]).toEqual([1, 0]);
    await page.tabManager.whenTabsRetired();
  });

  it('refuses to close or delete while the tabs are locked for an exam', async () => {
    const a = await page.create('a');
    page.tabManager.setExamLock(true);

    expect([page.tabManager.closeTab(a.id), page.tabManager.deleteTab(a.id)]).toEqual([false, false]);
    expect(page.open()).toEqual(['a']);
  });

  it('moves a tab among the open ones, and leaves the closed files where they are', async () => {
    for (const name of ['a', 'b', 'c', 'd']) await page.create(name);
    page.tabManager.closeTab(page.tabManager.getAllTabs()[1]!.id);

    expect(page.tabManager.reorderTab(0, 2)).toBe(true);

    expect([page.open(), page.files()]).toEqual([
      ['c', 'd', 'a'],
      ['c', 'b', 'd', 'a'],
    ]);
    expect(page.tabManager.reorderTab(0, 3)).toBe(false);
  });
});

/** 次のページ読み込みで、同じ保存内容から戻す。`browserClosed` なら sessionStorage は残っていない */
async function reload(browserClosed: boolean): Promise<Page> {
  if (browserClosed) sessionStorage.clear();
  const page = await newPage();
  expect(await page.tabManager.loadFromStorage()).toBe(true);
  return page;
}

describe.each([
  ['a reload (sessionStorage)', false],
  ['closing the browser (IndexedDB)', true],
])('files after %s', (_label, browserClosed) => {
  it('keeps which files were open, and the code and record of the closed ones', async () => {
    const page = await newPage();
    const [a, b] = [await page.create('a'), await page.create('b')];
    await type(a, 'x');
    const hashes = a.typingProof.events.map((event) => event.hash);
    page.tabManager.closeTab(a.id);
    await page.tabManager.flushToIndexedDB();

    const next = await reload(browserClosed);

    expect([next.open(), next.files()]).toEqual([['b'], ['a', 'b']]);
    expect(next.tabManager.getActiveTab()?.id).toBe(b.id);
    const restored = next.tabManager.getTab(a.id)!;
    expect(restored.typingProof.events.map((event) => event.hash)).toEqual(hashes);

    // 開き直して保存すると、次は開いたまま戻る
    await next.tabManager.switchTab(a.id);
    await next.tabManager.flushToIndexedDB();
    expect((await reload(browserClosed)).open()).toEqual(['a', 'b']);
  });

  it('comes back with no file shown when every tab was closed', async () => {
    const page = await newPage();
    const a = await page.create('a');
    page.tabManager.closeTab(a.id);
    await page.tabManager.flushToIndexedDB();

    const next = await reload(browserClosed);

    expect([next.open(), next.files(), next.tabManager.getActiveTab()]).toEqual([[], ['a'], null]);
  });
});
