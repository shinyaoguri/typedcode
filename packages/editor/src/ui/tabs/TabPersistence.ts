/**
 * TabPersistence - 開いているタブの保存と再試行 (#1343)
 *
 * 答案を失わないための保存の状態 (デバウンス待ち・実行中・再試行・縮退) と、同期状態・保存の完了の待ち手を持つ。
 * タブの一覧・行への変換・保存層は `TabPersistenceHost` で受け取り、Monaco・Turnstile・署名トークンには依存しない。
 * いつ保存を頼むか・復元・閉じたタブの後始末は TabManager が持つ。
 *
 * IndexedDB の書き込みは、transaction を作る順 = 保存層を呼んだ順に並ぶ (不変条件 5)。保存の手順に await を
 * 足す・並べ替えると、確定の通知の append (`CommittedEventAppender`) や閉じたタブの後始末との前後が変わる。
 *
 * ログの接頭辞は、切り出す前と同じ `[TabManager]` のまま (E2E の `storage-low.spec.ts` が読む)。
 */

import type {
  LightweightMultiTabStorage,
  LightweightTabState,
  SerializedProofState,
  StoredTabData,
  TabSwitchEvent,
  TypingProof,
  VerificationDetails,
  VerificationState,
} from '@typedcode/shared';
import { tabsKey } from '../../core/storageKeys.js';
import { EventChainConflictError, type SessionStorageService } from '../../services/SessionStorageService.js';
import { isStorageFullError } from '../../services/StorageCapacityProbe.js';
import { debugLog } from '../../utils/logger.js';
import { type PersistOutcome, type SyncStatus, isPersistFailure, resolveSyncStatus } from './syncStatus.js';

/** デバウンス待ち時間（ミリ秒） */
const SAVE_DEBOUNCE_MS = 100;
/** 保存に失敗したときの再試行間隔の初期値 (#543)。失敗が続くと倍々に延ばす */
const SAVE_RETRY_INITIAL_MS = 2_000;
/** 保存の再試行間隔の上限 (#543) */
const SAVE_RETRY_MAX_MS = 60_000;

/** 永続化の現況 (救出ファイルの manifest に載せる。#544) */
export interface PersistenceReport {
  /**
   * タブ id → IndexedDB への保存を確かめたイベント数 (メモリ上の配列の先頭からの個数)。
   * まだ一度も確かめていないタブ (起動・復元の直後で保存が走っていない) は `null`
   */
  persistedEventCounts: ReadonlyMap<string, number | null>;
  /** 直近の永続化 (IndexedDB → sessionStorage) の結果。まだ一度も保存していなければ `null` */
  lastSave: PersistOutcome | null;
}

/** 同期状態変更コールバック */
export type OnSyncStatusChangeCallback = (status: SyncStatus) => void;

/** 保存するときに読むタブの面 (`TabState` はこれを満たす) */
export interface PersistableTab {
  filename: string;
  language: string;
  createdAt: number;
  verificationState: VerificationState;
  verificationDetails?: VerificationDetails;
  model: { getValue(): string };
  typingProof: Pick<TypingProof, 'serializeState' | 'serializeLightweightState' | 'getPendingEvents'>;
  /** タブの列に無い (#1311) */
  closed?: boolean;
}

/** 保存に要るもの。一覧などは保存のたびに読み直すので、値ではなく関数で渡す */
export interface TabPersistenceHost {
  session: Pick<
    SessionStorageService,
    | 'isInitialized'
    | 'getCurrentSessionId'
    | 'getEvents'
    | 'appendEvent'
    | 'saveTab'
    | 'updateActiveTabId'
    | 'updateTabOrder'
  >;
  /** 開いているタブ */
  tabs(): ReadonlyMap<string, PersistableTab>;
  tabOrder(): string[];
  activeTabId(): string | null;
  tabSwitches(): TabSwitchEvent[];
  /** 保存先からの復元中か (#1263)。true の間は書かず、要求だけを覚える */
  isRestoring(): boolean;
  /** tabs 行に書く形にする */
  buildRow(
    id: string,
    tab: PersistableTab,
    sessionId: string,
    content: string,
    proofState: SerializedProofState
  ): StoredTabData;
}

type SaveTimer = ReturnType<typeof setTimeout>;

/** デバウンスと再試行のタイマー */
export interface SaveTimers {
  set(callback: () => void, delayMs: number): SaveTimer;
  clear(timer: SaveTimer): void;
}

const realTimers: SaveTimers = {
  set: (callback, delayMs) => setTimeout(callback, delayMs),
  clear: (timer) => clearTimeout(timer),
};

/** タブの保存の完了を待っている人 (`whenTabSaved`) */
interface SaveWaiter {
  tabId: string;
  settle: (saved: boolean) => void;
}

export class TabPersistence {
  /** 現在実行中の保存処理 */
  private currentSavePromise: Promise<void> | null = null;
  /**
   * flushToIndexedDB が直接走らせている保存 (#833)。currentSavePromise には載せない (載せると
   * デバウンス・再試行がそれを見て何もせずに戻り、flush 中に来た保存要求が走らなくなる。flush 末尾の
   * 同期状態の確定の条件も変わる)。閉じたタブの削除はこちらも待つ
   */
  private flushPersists = new Set<Promise<PersistOutcome>>();
  /** タブの保存の完了を待っている人 (`whenTabSaved`。#1147)。次に始まる `persistAll` が、状態を読む前に取り出す */
  private saveWaiters: SaveWaiter[] = [];
  /** 次の保存が必要かどうか */
  private needsSave: boolean = false;
  /** デバウンス用タイマー */
  private saveDebounceTimer: SaveTimer | null = null;
  /** リセット確定後 (#323)。true の間は sessionStorage への保存と新しい保存要求を受け付けない */
  private persistenceSuspended = false;
  /** 保存の再試行タイマー (#543)。失敗した保存の後にだけ張る */
  private saveRetryTimer: SaveTimer | null = null;
  /** 次に失敗したときの再試行間隔。成功で初期値に戻す */
  private saveRetryDelayMs = SAVE_RETRY_INITIAL_MS;
  /** 直近の永続化の結果 (#544。救出ファイルの manifest が読む) */
  private lastPersistOutcome: PersistOutcome | null = null;
  /** 現在の同期状態 */
  private currentSyncStatus: SyncStatus = 'synced';
  /**
   * IndexedDB へ保存済みのイベント数 (タブ毎、メモリ内配列先頭からの個数)。
   * 保存のたびに全イベントを IDB から読み直して差分計算すると長セッションで保存が
   * 線形に重くなる (#144) ため、初回だけ IDB と突合してカーソルを確定し、以降は
   * カーソル以降のみを append する。重複は events store の unique index が弾くので
   * カーソルが遅れていても二重保存にはならない。
   */
  private savedEventCursor: Map<string, number> = new Map();
  /** 復元中に保存を求められたか (#1263)。復元が終わったら (例外で抜けても) 1 回だけ保存する */
  private saveRequestedWhileRestoring = false;
  private onSyncStatusChangeCallback: OnSyncStatusChangeCallback | null = null;
  /** 保存が容量切れで失敗したときの通知 (#626)。セッション中 1 回だけ呼ぶ */
  private onStorageFullCallback: (() => void) | null = null;
  private storageFullNotified = false;

  constructor(
    private readonly host: TabPersistenceHost,
    private readonly timers: SaveTimers = realTimers
  ) {}

  setOnSyncStatusChange(callback: OnSyncStatusChangeCallback): void {
    this.onSyncStatusChangeCallback = callback;
  }

  /** 通知する失敗の範囲は `isStorageFullError` */
  setOnStorageFull(callback: (() => void) | null): void {
    this.onStorageFullCallback = callback;
  }

  getSyncStatus(): SyncStatus {
    return this.currentSyncStatus;
  }

  /** 永続化の現況を返す (#544)。読むだけで、保存も待機もしない */
  getReport(): PersistenceReport {
    const persistedEventCounts = new Map<string, number | null>();
    for (const id of this.host.tabs().keys()) {
      persistedEventCounts.set(id, this.savedEventCursor.get(id) ?? null);
    }
    return { persistedEventCounts, lastSave: this.lastPersistOutcome };
  }

  /**
   * 同期状態を更新し、コールバックを呼び出す
   */
  private updateSyncStatus(status: SyncStatus): void {
    if (this.currentSyncStatus !== status) {
      this.currentSyncStatus = status;
      this.onSyncStatusChangeCallback?.(status);
    }
  }

  /**
   * 保存を止める (リセット確定用、#323)
   *
   * リセットは DB の削除の完了を待ってからリロードする。その間にデバウンス中・実行中の保存が
   * sessionStorage へ書くと、消したタブ状態がリロードで復元されてしまう。以後 sessionStorage への保存は
   * すべて無効にする (リロードで解除される。再開は無い)。
   */
  suspend(): void {
    this.persistenceSuspended = true;
    if (this.saveDebounceTimer) {
      this.timers.clear(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }
    this.cancelSaveRetry();
    this.needsSave = false;
    this.abandonSaveWaiters();
  }

  /**
   * タブのいまの状態の保存を頼み、その保存が済むまで待つ (#1147)。`saveToStorage` は完了を返さないので、保存が済んで
   * いることを条件にする処理 (署名 cp の受領の記録) はここで待つ。
   *
   * `true` は、この呼び出しより後に始まった保存が、タブの行を IndexedDB と sessionStorage の両方に書けたとき。どちらかに
   * 書けない・このタブの行だけ書けなかった (二重インスタンスの拒否)・IndexedDB を使えない・保存を止めた・タブを閉じた
   * ときは `false`。reject しない。作成の途中でまだ一覧に無いタブは、一覧に入った後の保存まで待つ。
   */
  whenTabSaved(tabId: string): Promise<boolean> {
    if (this.persistenceSuspended) return Promise.resolve(false);
    return new Promise((settle) => {
      this.saveWaiters.push({ tabId, settle });
      this.saveToStorage();
    });
  }

  /** 条件に合うタブを待っている人を一覧から外して、渡す */
  private takeSaveWaiters(matches: (tabId: string) => boolean): SaveWaiter[] {
    const taken = this.saveWaiters.filter(({ tabId }) => matches(tabId));
    this.saveWaiters = this.saveWaiters.filter(({ tabId }) => !matches(tabId));
    return taken;
  }

  /** そのタブ (省けば全タブ) の保存を待っている人に、保存されないことを知らせる (タブを閉じた・保存を止めた) */
  abandonSaveWaiters(tabId?: string): void {
    for (const { settle } of this.takeSaveWaiters((id) => tabId === undefined || id === tabId)) settle(false);
  }

  /** そのタブ (省けば全タブ) の保存済みのイベント数を忘れる (タブを閉じた) */
  forgetSavedEvents(tabId?: string): void {
    if (tabId === undefined) this.savedEventCursor.clear();
    else this.savedEventCursor.delete(tabId);
  }

  /**
   * いま走っている保存 (デバウンスの保存と `flushToIndexedDB` の保存) が終わるまで待つ (#833)。閉じたタブの行を
   * 書く・消す前に呼ぶ。この呼び出しより後に始まる保存は待たない
   */
  whenRunningSavesSettled(): Promise<unknown> {
    const running: Promise<unknown>[] = [this.currentSavePromise ?? Promise.resolve(), ...this.flushPersists];
    return Promise.all(running.map((p) => p.catch(() => undefined)));
  }

  /** 復元の途中に保存を求められていたら、1 回だけ頼み直す (#1263)。復元が終わったら (例外で抜けても) 呼ぶ */
  saveIfRequestedWhileRestoring(): void {
    if (!this.saveRequestedWhileRestoring) return;
    this.saveRequestedWhileRestoring = false;
    this.saveToStorage();
  }

  /**
   * sessionStorageに同期的に保存（beforeunload用）
   *
   * beforeunloadではasync処理が完了しないため、
   * sessionStorageのみに同期的に保存する。
   * IndexedDBとの整合性はリロード時にsessionStorageを優先して復元することで保証。
   */
  saveToStorageSync(): void {
    debugLog('[TabManager] saveToStorageSync called');

    // 復元の途中に離れるときは書かない (#1263)。書くと、途中までのタブの並びで次の復元が始まる。sessionStorage には
    // 復元を始める前の状態が残っている。離脱をやめたときのために、要求は覚えておく
    if (this.host.isRestoring()) {
      this.saveRequestedWhileRestoring = true;
      return;
    }

    // デバウンスタイマーがあればキャンセル
    if (this.saveDebounceTimer) {
      this.timers.clear(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }

    // sessionStorageに即座に保存 (成否はページを離れる直前なので表示に使わない)
    this.saveToSessionStorage();

    // needsSaveをクリア（この保存で最新状態が保存された）
    this.needsSave = false;

    debugLog('[TabManager] saveToStorageSync complete');
  }

  /**
   * ストレージに保存
   * - IndexedDB: 先に保存（完了を待機）
   * - sessionStorage: IndexedDB保存後に更新
   *
   * 重要:
   * 1. IndexedDBへの保存が完了してからsessionStorageを更新する（データ整合性保証）
   * 2. 高頻度呼び出し時はデバウンスして最新の状態のみを保存
   * 3. beforeunloadではsaveToStorageSync()を使用して同期的にsessionStorageに保存
   */
  saveToStorage(): void {
    if (this.persistenceSuspended) return;
    // 復元の途中は書かずに覚えておく (#1263)。全タブを一覧に入れ終えたら `saveIfRequestedWhileRestoring` が 1 回だけ頼み直す
    if (this.host.isRestoring()) {
      this.saveRequestedWhileRestoring = true;
      return;
    }

    // 次の保存が必要であることをマーク
    this.needsSave = true;

    // 保存待ち状態を通知。保存の失敗を表示している間は上書きしない (#543。打鍵のたびに
    // 失敗表示を点滅させない。状態を変えるのは次の永続化の結果だけ)
    if (!isPersistFailure(this.currentSyncStatus)) {
      this.updateSyncStatus('pending');
    }

    // デバウンス：短時間に複数回呼ばれた場合は最後の呼び出しのみ実行
    if (this.saveDebounceTimer) {
      this.timers.clear(this.saveDebounceTimer);
    }

    this.saveDebounceTimer = this.timers.set(() => {
      this.saveDebounceTimer = null;

      // 既に保存処理が実行中なら、完了後に再度保存される
      if (this.currentSavePromise) {
        return;
      }

      // 保存処理を開始
      this.executeSave();
    }, SAVE_DEBOUNCE_MS);
  }

  /**
   * 実際の保存処理を実行
   * @private
   */
  private executeSave(): void {
    // needsSaveをクリアしてから保存開始
    // 保存中に新しいsaveToStorage()が呼ばれたらneedsSaveが再度trueになる
    this.needsSave = false;
    // この保存が再試行を兼ねる (#543)
    this.cancelSaveRetry();

    // 同期中状態を通知 (保存の失敗を表示している間は上書きしない。#543)
    if (!isPersistFailure(this.currentSyncStatus)) {
      this.updateSyncStatus('syncing');
    }

    // persistAll は reject しない (失敗は結果で返る)
    const save = this.persistAll();
    this.currentSavePromise = save.then(() => undefined);

    void save.then((outcome) => {
      this.currentSavePromise = null;

      // 保存中に新しい保存要求があった場合、最新状態で再保存
      if (this.needsSave) {
        this.executeSave();
      } else {
        this.settleSyncStatus(outcome);
      }
    });
  }

  /**
   * IndexedDB → sessionStorage の順に保存し、それぞれの成否を返す (#543)。reject しない。
   *
   * IndexedDB への保存が完了してから sessionStorage を更新する (データ整合性)。IndexedDB が
   * 失敗しても sessionStorage には保存する (リロードで復元できる最後の砦)。
   */
  private async persistAll(): Promise<PersistOutcome> {
    const waiters = this.takeSaveWaiters((tabId) => this.host.tabs().has(tabId));
    let savedTabs: ReadonlySet<string> = new Set();
    let idbOk = true;
    let error: unknown;
    try {
      savedTabs = await this.saveToIndexedDB();
    } catch (e) {
      idbOk = false;
      error = e;
      console.error('[TabManager] Failed to save to IndexedDB:', e);
      if (isStorageFullError(e)) this.notifyStorageFull();
    }

    let sessionStorageOk: boolean;
    try {
      sessionStorageOk = this.saveToSessionStorage();
    } catch (e) {
      sessionStorageOk = false;
      console.error('[TabManager] Failed to save to sessionStorage:', e);
    }

    const outcome: PersistOutcome = idbOk ? { idbOk, sessionStorageOk } : { idbOk, sessionStorageOk, error };
    this.lastPersistOutcome = outcome;
    const durable = idbOk && sessionStorageOk && !this.persistenceSuspended;
    for (const { tabId, settle } of waiters) settle(durable && savedTabs.has(tabId));
    return outcome;
  }

  /** 容量切れの通知をセッション中 1 回だけ出す (#626) */
  private notifyStorageFull(): void {
    if (this.storageFullNotified || !this.onStorageFullCallback) return;
    this.storageFullNotified = true;
    this.onStorageFullCallback();
  }

  /**
   * 保存の結果から同期状態を確定させる (#543)。失敗なら再試行を張り、成功なら再試行の間隔を戻す。
   */
  private settleSyncStatus(outcome: PersistOutcome): void {
    const status = resolveSyncStatus({
      idbOk: outcome.idbOk,
      sessionStorageOk: outcome.sessionStorageOk,
      hasPendingEvents: this.hasPendingEvents(),
    });
    this.updateSyncStatus(status);
    if (isPersistFailure(status)) {
      this.scheduleSaveRetry();
    } else {
      this.saveRetryDelayMs = SAVE_RETRY_INITIAL_MS;
    }
  }

  /**
   * 失敗した保存の再試行を張る (#543)。間隔は SAVE_RETRY_INITIAL_MS から倍々で SAVE_RETRY_MAX_MS まで。
   * 待っている間に新しい保存要求が来たら、そのデバウンス保存 (executeSave) が取り消して自分で試す。
   */
  private scheduleSaveRetry(): void {
    if (this.persistenceSuspended) return;
    this.cancelSaveRetry();
    const delay = this.saveRetryDelayMs;
    this.saveRetryDelayMs = Math.min(delay * 2, SAVE_RETRY_MAX_MS);
    this.saveRetryTimer = this.timers.set(() => {
      this.saveRetryTimer = null;
      // 実行中・デバウンス中の保存があれば、その結果が状態を決める
      if (this.currentSavePromise || this.saveDebounceTimer) return;
      this.executeSave();
    }, delay);
  }

  private cancelSaveRetry(): void {
    if (this.saveRetryTimer) {
      this.timers.clear(this.saveRetryTimer);
      this.saveRetryTimer = null;
    }
  }

  /**
   * いずれかのタブにpendingEventsがあるかチェック
   */
  private hasPendingEvents(): boolean {
    for (const [, tab] of this.host.tabs()) {
      if (tab.typingProof.getPendingEvents().length > 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * sessionStorageに軽量版を保存
   * @returns 保存できたか (リセット確定後で書かなかった場合は true。#543)
   * @private
   */
  private saveToSessionStorage(): boolean {
    // リセット確定後に保存が走ると、消したはずのタブ状態が sessionStorage に戻ってリロードで復元される (#323)
    if (this.persistenceSuspended) return true;

    const sessionId = this.host.session.getCurrentSessionId() ?? '';

    // V2フォーマット: 軽量版（eventsなし）
    const storage: LightweightMultiTabStorage = {
      version: 2,
      activeTabId: this.host.activeTabId() ?? '',
      tabs: {},
      tabOrder: this.host.tabOrder(),
      tabSwitches: this.host.tabSwitches(),
      sessionId,
    };

    for (const [id, tab] of this.host.tabs()) {
      const lightweightTab: LightweightTabState = {
        id,
        filename: tab.filename,
        language: tab.language,
        content: tab.model.getValue(),
        proofState: tab.typingProof.serializeLightweightState(),
        createdAt: tab.createdAt,
        verificationState: tab.verificationState,
        verificationDetails: tab.verificationDetails,
        ...(tab.closed ? { closed: true } : {}),
      };
      storage.tabs[id] = lightweightTab;
    }

    // sessionStorageに保存（リロード用、軽量版）
    try {
      sessionStorage.setItem(tabsKey(), JSON.stringify(storage));
      return true;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'QuotaExceededError') {
        console.warn('[TabManager] sessionStorage quota exceeded - content may be too large');
      } else {
        console.error('[TabManager] Failed to save to sessionStorage:', e);
      }
      return false;
    }
  }

  /**
   * IndexedDBに保存（永続化用）
   * @returns 行を書けたタブの id (二重インスタンスに拒否されて飛ばしたタブと、使えないときは含まない)
   */
  private async saveToIndexedDB(): Promise<ReadonlySet<string>> {
    const savedTabs = new Set<string>();
    if (!this.host.session.isInitialized()) return savedTabs;

    const sessionId = this.host.session.getCurrentSessionId();
    if (!sessionId) return savedTabs;

    // タブデータを保存
    for (const [id, tab] of this.host.tabs()) {
      const proofState = tab.typingProof.serializeState();

      // メモリ内イベントの整合性チェック
      if (proofState.events.length > 0) {
        const firstEvent = proofState.events[0];
        if (firstEvent && firstEvent.sequence !== 0) {
          console.error(
            `[TabManager] SAVE: Memory event chain broken for tab ${id}: first event has sequence ${firstEvent.sequence}`
          );
        }
      }

      try {
        // 未保存のイベントを IndexedDB に追加 (#144)。
        // 初回のみ既存イベントを全読みして欠落込みで突合し、以降はカーソル以降だけを
        // append する (保存は 100ms デバウンスで頻発するため、毎回の全読みは長セッションで
        // 保存を線形に重くする)。
        let newEventsCount = 0;
        const cursor = this.savedEventCursor.get(id);
        if (cursor === undefined) {
          // 初回 (リロード復旧直後など): 既存シーケンスと突合して欠落も補修する (従来挙動)
          const existingEvents = await this.host.session.getEvents(id);
          const existingSequences = new Set(existingEvents.map((e) => e.sequence));
          for (const event of proofState.events) {
            if (event && !existingSequences.has(event.sequence)) {
              await this.host.session.appendEvent(id, event);
              newEventsCount++;
            }
          }
        } else {
          for (let i = cursor; i < proofState.events.length; i++) {
            const event = proofState.events[i];
            if (event) {
              await this.host.session.appendEvent(id, event);
              newEventsCount++;
            }
          }
        }
        this.savedEventCursor.set(id, proofState.events.length);

        if (newEventsCount > 0) {
          debugLog(
            `[TabManager] SAVE: Tab ${id}: saved ${newEventsCount} new events (total: ${proofState.events.length})`
          );
        }
      } catch (e) {
        if (e instanceof EventChainConflictError) {
          // 同じセッションに別インスタンスが先に違う hash のイベントを書いていた (#484 / #237)。
          // 保存層は events も tabs も変えずに拒否したので、ここで自分のスナップショットを
          // saveTab で上書きして汚さない。cursor も進めず、他のタブと sessionStorage の保存は続ける。
          // 検出時の read-only 化・UI は #237 PR-3
          console.error(`[TabManager] SAVE: skipped tab ${id}: ${e.message}`);
          continue;
        }
        throw e;
      }

      const tabData = this.host.buildRow(id, tab, sessionId, tab.model.getValue(), proofState);
      await this.host.session.saveTab(tabData);
      savedTabs.add(id);
    }

    // アクティブタブとタブ順序を更新
    const activeTabId = this.host.activeTabId();
    if (activeTabId) {
      await this.host.session.updateActiveTabId(activeTabId);
    }
    await this.host.session.updateTabOrder(this.host.tabOrder());
    return savedTabs;
  }

  /**
   * IndexedDBへの保存を完了させる（エクスポート前やbeforeunloadで呼び出す）
   *
   * 以下の処理を行う：
   * 1. デバウンスタイマー・再試行タイマーが動作中ならキャンセル
   * 2. 現在実行中の保存処理があれば完了を待機
   * 3. needsSaveがtrueなら（保存待ちの変更があれば）最新状態を保存
   * 4. 最新の状態を確実にIndexedDBに保存
   *
   * reject しない (#543)。保存の成否は戻り値で返す。export は proof をメモリ上のチェーンから
   * 作るので、保存先の障害で止めない (失敗の扱いは呼び出し側が決める)。
   */
  async flushToIndexedDB(): Promise<PersistOutcome> {
    debugLog('[TabManager] Flushing to IndexedDB...');

    // 1. デバウンスタイマーがあればキャンセル（即座に保存するため）
    if (this.saveDebounceTimer) {
      this.timers.clear(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }

    // 2. 現在実行中の保存処理があれば完了を待機 (reject しない)
    if (this.currentSavePromise) {
      debugLog('[TabManager] Waiting for current save to complete...');
      await this.currentSavePromise;
    }

    // この flush が再試行を兼ねる (待っている間に張られた再試行も含めて取り消す。#543)
    this.cancelSaveRetry();

    // 3. needsSaveがtrue（デバウンス中に変更があった）、または
    //    念のため最新状態を保存
    // executeSave と同じく保存の前に needsSave をクリアする。保存の await 中に来た
    // saveToStorage() は needsSave を立て直すので、その要求を握りつぶさずに残せる
    this.needsSave = false;
    debugLog('[TabManager] Saving latest state to IndexedDB...');
    // 閉じたタブの削除がこの保存を待てるように登録する (#833)
    const persisting = this.persistAll();
    this.flushPersists.add(persisting);
    let outcome: PersistOutcome;
    try {
      outcome = await persisting;
    } finally {
      this.flushPersists.delete(persisting);
    }

    // 4. 同期状態を確定する (#456)
    // 1. でデバウンスタイマーを取り消したので、状態を決める executeSave の完了処理は走らない。
    // flush の間に新しい保存要求が来ていれば (needsSave・タイマー・実行中の保存)、その保存が決める
    if (!this.needsSave && !this.saveDebounceTimer && !this.currentSavePromise) {
      this.settleSyncStatus(outcome);
    }

    debugLog('[TabManager] IndexedDB flush complete');
    return outcome;
  }
}
