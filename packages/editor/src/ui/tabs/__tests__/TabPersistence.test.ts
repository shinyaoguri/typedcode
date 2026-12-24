/**
 * TabPersistence を TabManager なしで動かす (#1343)。
 *
 * Monaco・Turnstile はモックもしない (import していれば node 環境で落ちる)。タブ・保存層・タイマーは小さな偽物を渡し、
 * 答案を失わないための経路 (失敗の後の再試行・復元の途中・リセットの確定・閉じたタブの待ち) と、保存層を呼ぶ順を見る。
 * TabManager を通した振る舞いは `TabManager.syncStatus.test.ts` などが見る。
 */

import type { SerializedProofState, StoredEvent, StoredTabData } from '@typedcode/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { tabsKey } from '../../../core/storageKeys.js';
import type { SyncStatus } from '../syncStatus.js';
import { type PersistableTab, type SaveTimers, type TabPersistenceHost, TabPersistence } from '../TabPersistence.js';

/** 手で進めるタイマー。`delays` は、いま待っているタイマーの待ち時間 */
class ManualTimers implements SaveTimers {
  private readonly pending = new Map<number, { callback: () => void; delayMs: number }>();
  private nextId = 1;

  set(callback: () => void, delayMs: number): ReturnType<typeof setTimeout> {
    this.pending.set(this.nextId, { callback, delayMs });
    return this.nextId++ as unknown as ReturnType<typeof setTimeout>;
  }

  clear(timer: ReturnType<typeof setTimeout>): void {
    this.pending.delete(timer as unknown as number);
  }

  get delays(): number[] {
    return [...this.pending.values()].map(({ delayMs }) => delayMs);
  }

  /** 待っているタイマーを発火させ、始まった保存が片付くまで待つ */
  async fire(): Promise<void> {
    const due = [...this.pending.values()];
    this.pending.clear();
    for (const { callback } of due) callback();
    await settled();
  }
}

/** 偽の保存層は microtask だけで進むので、macrotask を 1 つ待てば片付く */
const settled = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

const event = (sequence: number): StoredEvent => ({ sequence, hash: `hash-${sequence}` }) as unknown as StoredEvent;

function fakeTab(content: string, events: StoredEvent[]): PersistableTab {
  return {
    filename: 'a.c',
    language: 'c',
    createdAt: 0,
    verificationState: 'verified',
    model: { getValue: () => content },
    typingProof: {
      serializeState: () => ({ events: [...events] }) as unknown as SerializedProofState,
      serializeLightweightState: () =>
        ({}) as unknown as ReturnType<PersistableTab['typingProof']['serializeLightweightState']>,
      getPendingEvents: () => [],
    },
  };
}

let calls: string[];
/** 次の書き込み (`appendEvent`) を失敗させる回数 */
let failures: number;
let tabs: Map<string, PersistableTab>;
let restoring: boolean;
let timers: ManualTimers;
let statuses: SyncStatus[];
let persistence: TabPersistence;
let page: Map<string, string>;
/** 置くと、`saveTab` がこれを待つ (保存を途中で止める) */
let gate: Promise<void> | null;

beforeEach(() => {
  calls = [];
  failures = 0;
  restoring = false;
  gate = null;
  tabs = new Map([['tab-1', fakeTab('int a;', [event(0), event(1)])]]);
  page = new Map();
  vi.stubGlobal('sessionStorage', {
    setItem: (key: string, value: string) => {
      calls.push('sessionStorage');
      page.set(key, value);
    },
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});

  const session: TabPersistenceHost['session'] = {
    isInitialized: () => true,
    getCurrentSessionId: () => 'session-1',
    getEvents: async () => [],
    appendEvent: async (tabId, { sequence }) => {
      calls.push(`append ${tabId}#${sequence}`);
      if (failures > 0) {
        failures--;
        throw new Error('Failed to append event');
      }
    },
    saveTab: async (row) => {
      calls.push(`row ${row.id} ${row.content}`);
      await gate;
    },
    updateActiveTabId: async (id) => void calls.push(`active ${id}`),
    updateTabOrder: async (order) => void calls.push(`order ${order.join()}`),
  };
  timers = new ManualTimers();
  persistence = new TabPersistence(
    {
      session,
      tabs: () => tabs,
      tabOrder: () => [...tabs.keys()],
      activeTabId: () => 'tab-1',
      tabSwitches: () => [],
      isRestoring: () => restoring,
      buildRow: (id, _tab, sessionId, content) => ({ id, sessionId, content }) as StoredTabData,
    },
    timers
  );
  statuses = [];
  persistence.setOnSyncStatusChange((status) => statuses.push(status));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const FULL_SAVE = [
  'append tab-1#0',
  'append tab-1#1',
  'row tab-1 int a;',
  'active tab-1',
  'order tab-1',
  'sessionStorage',
];
/** 途中で止められる保存を始める。返す関数で続きを通す */
function holdSaves(): () => void {
  let release = (): void => {};
  gate = new Promise((resolve) => (release = resolve));
  return () => {
    gate = null;
    release();
  };
}

describe('TabPersistence saving', () => {
  it('writes the events, the row, the active tab and the order to IndexedDB in turn, and only then sessionStorage', async () => {
    persistence.saveToStorage();
    await timers.fire();

    expect(calls).toEqual(FULL_SAVE);
    expect(statuses).toEqual(['pending', 'syncing', 'synced']);
  });

  it('finishes the save by retrying after one IndexedDB write failed', async () => {
    failures = 1;
    persistence.saveToStorage();
    await timers.fire();
    expect(persistence.getSyncStatus()).toBe('degraded');
    // 失敗しても sessionStorage には残る (リロードで復元できる最後の砦)
    expect(JSON.parse(page.get(tabsKey())!).tabs['tab-1'].content).toBe('int a;');
    expect(timers.delays).toEqual([2_000]);

    calls.length = 0;
    await timers.fire();

    expect(calls).toEqual(FULL_SAVE);
    expect(statuses).toEqual(['pending', 'syncing', 'degraded', 'synced']);
    expect(persistence.getReport()).toEqual({
      persistedEventCounts: new Map([['tab-1', 2]]),
      lastSave: { idbOk: true, sessionStorageOk: true },
    });
    expect(timers.delays).toEqual([]);
  });

  it('doubles the retry delay up to a minute, and starts over at two seconds once a save succeeded', async () => {
    failures = 7;
    persistence.saveToStorage();
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      await timers.fire();
      delays.push(...timers.delays);
    }
    expect(delays).toEqual([2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);

    await timers.fire();
    // 保存済みの続きが無いと append は呼ばれないので、イベントを 1 つ足して失敗させる
    tabs.set('tab-1', fakeTab('int ab;', [event(0), event(1), event(2)]));
    failures = 1;
    persistence.saveToStorage();
    await timers.fire();
    expect(timers.delays).toEqual([2_000]);
  });

  it('saves again with the latest content when a save is requested while another is being written', async () => {
    const release = holdSaves();
    persistence.saveToStorage();
    await timers.fire();
    tabs.set('tab-1', fakeTab('int ab;', [event(0), event(1)]));
    persistence.saveToStorage();
    await timers.fire(); // デバウンスは発火するが、実行中なので始めない
    expect(calls.filter((call) => call.startsWith('row'))).toEqual(['row tab-1 int a;']);

    release();
    await settled();

    expect(calls.filter((call) => call.startsWith('row'))).toEqual(['row tab-1 int a;', 'row tab-1 int ab;']);
    expect(persistence.getSyncStatus()).toBe('synced');
  });
});

describe('TabPersistence while the tabs are being restored (#1263)', () => {
  it('writes nothing, and saves once after the restore if a save was requested', async () => {
    restoring = true;
    persistence.saveToStorage();
    persistence.saveToStorageSync();
    expect(timers.delays).toEqual([]);
    expect(calls).toEqual([]);

    restoring = false;
    persistence.saveIfRequestedWhileRestoring();
    expect(timers.delays).toEqual([100]);
    await timers.fire();
    expect(calls).toEqual(FULL_SAVE);

    persistence.saveIfRequestedWhileRestoring();
    expect(timers.delays).toEqual([]);
  });

  it('does not save after the restore if no save was requested', () => {
    persistence.saveIfRequestedWhileRestoring();

    expect(timers.delays).toEqual([]);
  });
});

describe('TabPersistence after a reset is confirmed (#323)', () => {
  it('drops the pending save and never writes sessionStorage again', async () => {
    persistence.saveToStorage();
    const waiting = persistence.whenTabSaved('tab-1');

    persistence.suspend();
    expect(timers.delays).toEqual([]);
    persistence.saveToStorage();
    persistence.saveToStorageSync();

    expect(timers.delays).toEqual([]);
    expect(await waiting).toBe(false);
    expect(page.size).toBe(0);
  });

  it('does not write sessionStorage at the end of a save that was already running', async () => {
    const release = holdSaves();
    persistence.saveToStorage();
    await timers.fire();
    persistence.suspend();

    release();
    await settled();

    expect(page.size).toBe(0);
  });
});

describe('TabPersistence for a closed tab', () => {
  it.each([
    { name: 'debounced save', request: () => persistence.saveToStorage() },
    { name: 'flush', request: () => void persistence.flushToIndexedDB() },
  ])('lets the caller wait for a running $name before touching the rows (#833)', async ({ request }) => {
    const release = holdSaves();
    request();
    await timers.fire();
    let done = false;
    void persistence.whenRunningSavesSettled().then(() => (done = true));
    await settled();
    expect(done).toBe(false);

    release();
    await settled();
    expect(done).toBe(true);
  });

  it('tells only those waiting for that tab that it was not saved', async () => {
    tabs.set('tab-2', fakeTab('int b;', []));
    const closed = persistence.whenTabSaved('tab-1');
    const open = persistence.whenTabSaved('tab-2');

    persistence.abandonSaveWaiters('tab-1');
    await timers.fire();

    expect(await Promise.all([closed, open])).toEqual([false, true]);
  });

  it('forgets only the saved events of that tab', async () => {
    tabs.set('tab-2', fakeTab('int b;', [event(0)]));
    await persistence.flushToIndexedDB();

    persistence.forgetSavedEvents('tab-1');

    expect([...persistence.getReport().persistedEventCounts]).toEqual([
      ['tab-1', null],
      ['tab-2', 1],
    ]);
  });
});
