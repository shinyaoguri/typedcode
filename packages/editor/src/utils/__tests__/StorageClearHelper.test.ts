/**
 * StorageClearHelper のテスト (#323)。
 *
 * fake-indexeddb 上で、リセットが「現在のモードの session DB と、そのモードのキーだけ」を消し、
 * 自分の接続を閉じて削除の完了を待つことを固定する。vitest は node 環境なので、`indexedDB` と
 * `localStorage` / `sessionStorage` はテストごとに差す。
 *
 * 削除の `blocked` は猶予まで待つ (#524)。fake-indexeddb は close pending の接続では blocked を出さないので、
 * 別の接続を開いたままにして blocked を起こし、猶予のタイマーは setTimeout だけを偽にして進める
 * (fake-indexeddb 自身の進行は setImmediate なので止めない)。
 *
 * 同じモードの別タブが `SessionStorageService` の接続を握っていても、その接続は `versionchange` で閉じるので
 * 削除は猶予の内に通り、DB とキーが食い違わない (#556)。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { modeNamespace } from '../../core/mode.js';
import { setStorageNamespace } from '../../core/storageKeys.js';
import { workspaceNamespace } from '../../core/workspace.js';
import {
  SessionStorageService,
  getSessionStorageService,
  type SessionStorageLostReason,
} from '../../services/SessionStorageService.js';
import { DELETE_BLOCKED_GRACE_MS, clearCurrentModeData, deleteDatabaseAndWait } from '../StorageClearHelper.js';

function makeStorage(initial: Record<string, string>): Storage {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
}

/** 空の DB を作って閉じる (別モードのセッション DB の代役)。 */
async function createDb(name: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      req.result.close();
      resolve();
    };
  });
}

async function dbNames(): Promise<string[]> {
  return (await indexedDB.databases()).map((d) => d.name ?? '').sort();
}

/** DB を開いたままの接続を返す (別タブなど、削除を blocked にする相手の代役)。 */
async function openConnection(name: string): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => resolve(req.result);
  });
}

/** 次の `deleteDatabase` の request に `blocked` が来たら resolve する。 */
function nextDeletionBlocked(): Promise<void> {
  const original = indexedDB.deleteDatabase.bind(indexedDB);
  return new Promise<void>((resolve) => {
    vi.spyOn(indexedDB, 'deleteDatabase').mockImplementation((name: string) => {
      const request = original(name);
      request.addEventListener('blocked', () => resolve(), { once: true });
      return request;
    });
  });
}

/** 次の `deleteDatabase` の request に最初に来たイベント (`blocked` か `success` か `error`) で resolve する。 */
function nextDeletionFirstEvent(): Promise<'blocked' | 'success' | 'error'> {
  const original = indexedDB.deleteDatabase.bind(indexedDB);
  return new Promise((resolve) => {
    vi.spyOn(indexedDB, 'deleteDatabase').mockImplementation((name: string) => {
      const request = original(name);
      for (const type of ['blocked', 'success', 'error'] as const) {
        request.addEventListener(type, () => resolve(type), { once: true });
      }
      return request;
    });
  });
}

/** settle したかを同期的に読めるようにする (reject は値として受ける)。 */
function track<T>(promise: Promise<T>): { readonly settled: boolean; readonly outcome: Promise<T | unknown> } {
  let settled = false;
  const outcome = promise.then(
    (v) => v,
    (e: unknown) => e
  );
  void outcome.then(() => {
    settled = true;
  });
  return {
    get settled() {
      return settled;
    },
    outcome,
  };
}

describe('clearCurrentModeData', () => {
  beforeEach(() => {
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal(
      'localStorage',
      makeStorage({
        'typedcode-terms-accepted': 'yes',
        'typedcode-locale': 'ja',
        'typedcode-theme': 'dark',
        'typedcode-exam-packages': 'casual-exam-cache',
        'typedcode-class-problems': 'casual-class-cache',
        'typedcode-exam-packages-exam': 'exam-cache',
        'typedcode-class-problems-assignment': 'assignment-cache',
      })
    );
    vi.stubGlobal(
      'sessionStorage',
      makeStorage({
        'typedcode-tabs': 'casual-tabs',
        'typedcode-session-active': 'true',
        'typedcode-tabs-assignment': 'assignment-tabs',
        'typedcode-session-active-exam': 'true',
      })
    );
    setStorageNamespace('');
  });

  afterEach(() => {
    getSessionStorageService().close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('deletes only the current mode session db and leaves the other modes dbs', async () => {
    await createDb('typedcode-session-assignment');
    await createDb('typedcode-session-exam');
    await getSessionStorageService().initialize(); // typedcode-session (casual) を開いたままにする
    expect(await dbNames()).toEqual(['typedcode-session', 'typedcode-session-assignment', 'typedcode-session-exam']);

    await clearCurrentModeData();

    expect(await dbNames()).toEqual(['typedcode-session-assignment', 'typedcode-session-exam']);
  });

  it('deletes the class materials db of the current workspace and leaves those of the other workspaces (ADR-0715)', async () => {
    const here = workspaceNamespace('class', 'week-5', 'classroom');
    const other = workspaceNamespace('class', 'week-6', 'classroom');
    await createDb(`typedcode-class-materials${here}`);
    await createDb(`typedcode-class-materials${other}`);
    setStorageNamespace(here);

    await clearCurrentModeData();

    expect(await dbNames()).toEqual([`typedcode-class-materials${other}`]);
  });

  it.each(['casual', 'class', 'assignment', 'exam'] as const)(
    'resetting the %s mode keeps the /author material-folder db (typedcode-author-workspace)',
    async (mode) => {
      // /author (packages/author) が教材フォルダのハンドルを覚える DB。名前は author の folderHandleStore.ts の
      // WORKSPACE_DB_NAME と同じ文字列で、editor は author を import できないのでここに書く (#795 / #807)
      await createDb('typedcode-author-workspace');
      setStorageNamespace(modeNamespace(mode));

      await clearCurrentModeData();

      expect(await dbNames()).toContain('typedcode-author-workspace');
    }
  );

  it('removes only the current mode keys and keeps the other modes and the mode-independent keys', async () => {
    await clearCurrentModeData();

    expect(localStorage.getItem('typedcode-exam-packages')).toBeNull();
    expect(localStorage.getItem('typedcode-class-problems')).toBeNull();
    expect(sessionStorage.getItem('typedcode-tabs')).toBeNull();
    expect(sessionStorage.getItem('typedcode-session-active')).toBeNull();

    expect(localStorage.getItem('typedcode-exam-packages-exam')).toBe('exam-cache');
    expect(localStorage.getItem('typedcode-class-problems-assignment')).toBe('assignment-cache');
    expect(sessionStorage.getItem('typedcode-tabs-assignment')).toBe('assignment-tabs');
    expect(sessionStorage.getItem('typedcode-session-active-exam')).toBe('true');
    expect(localStorage.getItem('typedcode-terms-accepted')).toBe('yes');
    expect(localStorage.getItem('typedcode-locale')).toBe('ja');
    expect(localStorage.getItem('typedcode-theme')).toBe('dark');
  });

  it('targets the suffixed db and keys when the current mode is not casual', async () => {
    setStorageNamespace('-exam');
    await createDb('typedcode-session');
    await createDb('typedcode-session-exam');

    await clearCurrentModeData();

    expect(await dbNames()).toEqual(['typedcode-session']);
    expect(localStorage.getItem('typedcode-exam-packages-exam')).toBeNull();
    expect(sessionStorage.getItem('typedcode-session-active-exam')).toBeNull();
    expect(localStorage.getItem('typedcode-exam-packages')).toBe('casual-exam-cache');
    expect(sessionStorage.getItem('typedcode-tabs')).toBe('casual-tabs');
  });

  it('closes its own connection first so the deletion is not blocked by itself', async () => {
    const service = getSessionStorageService();
    await service.initialize();
    expect(service.isInitialized()).toBe(true);

    await expect(clearCurrentModeData()).resolves.toBeUndefined();

    expect(service.isInitialized()).toBe(false);
    expect(await dbNames()).toEqual([]);
  });

  it('rejects and keeps the keys when another open connection still blocks the deletion after the grace period', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const other = await openConnection('typedcode-session');
    const blocked = nextDeletionBlocked();

    const result = track(clearCurrentModeData());
    await blocked;
    await vi.advanceTimersByTimeAsync(DELETE_BLOCKED_GRACE_MS - 1);
    expect(result.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await result.outcome).toMatchObject({ message: expect.stringMatching(/blocked/) });
    expect(sessionStorage.getItem('typedcode-tabs')).toBe('casual-tabs');
    expect(localStorage.getItem('typedcode-exam-packages')).toBe('casual-exam-cache');
    other.close();
  });

  it('deletes the db and the keys within the grace period when another tab of the same mode holds a connection, which it closes on versionchange', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await getSessionStorageService().initialize(); // このタブの接続
    const otherTab = new SessionStorageService(); // 同じモードを開いている別タブの接続 (#556)
    const lost: SessionStorageLostReason[] = [];
    otherTab.setOnConnectionLost((reason) => lost.push(reason));
    await otherTab.initialize();

    const firstEvent = nextDeletionFirstEvent();

    const result = track(clearCurrentModeData());
    // 猶予のタイマーは偽で進めない。別タブの接続が閉じなければ blocked が先に来て、削除は猶予の後の失敗になる
    expect(await firstEvent).toBe('success');
    expect(await result.outcome).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
    expect(await dbNames()).toEqual([]);
    expect(sessionStorage.getItem('typedcode-tabs')).toBeNull();
    expect(localStorage.getItem('typedcode-exam-packages')).toBeNull();
    expect(lost).toEqual(['versionchange']);
    otherTab.close();
  });
});

describe('deleteDatabaseAndWait', () => {
  beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()));
  afterEach(() => vi.unstubAllGlobals());

  it('resolves only after the database is actually gone', async () => {
    await createDb('typedcode-session');
    await deleteDatabaseAndWait('typedcode-session');
    expect(await dbNames()).toEqual([]);
  });

  it('resolves for a database that does not exist', async () => {
    await expect(deleteDatabaseAndWait('typedcode-session-never-created')).resolves.toBeUndefined();
  });

  it('resolves and removes the database when the blocking connection closes after blocked', async () => {
    const other = await openConnection('typedcode-session');
    const blocked = nextDeletionBlocked();

    const deletion = deleteDatabaseAndWait('typedcode-session');
    await blocked;
    other.close();

    await expect(deletion).resolves.toBeUndefined();
    expect(await dbNames()).toEqual([]);
  });

  describe('with fake timers', () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
    afterEach(() => vi.useRealTimers());

    it('still resolves when the blocking connection closes just before the grace period ends', async () => {
      const other = await openConnection('typedcode-session');
      const blocked = nextDeletionBlocked();

      const deletion = deleteDatabaseAndWait('typedcode-session', { blockedGraceMs: 100 });
      await blocked;
      await vi.advanceTimersByTimeAsync(99);
      other.close();

      await expect(deletion).resolves.toBeUndefined();
      expect(await dbNames()).toEqual([]);
    });

    it('leaves no grace timer behind once the deletion has settled', async () => {
      const other = await openConnection('typedcode-session');
      const blocked = nextDeletionBlocked();

      const deletion = deleteDatabaseAndWait('typedcode-session', { blockedGraceMs: 100 });
      await blocked;
      other.close();
      await deletion;

      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
