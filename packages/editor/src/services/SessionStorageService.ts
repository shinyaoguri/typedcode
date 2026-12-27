/**
 * SessionStorageService - IndexedDBを使用したセッション永続化
 * タブデータ、イベント、セッションメタデータのCRUD操作を提供
 */

import type {
  StoredEvent,
  TabSwitchEvent,
  SessionMetadata,
  StoredTabData,
  StoredTabProgressData,
  StoredEventData,
  StoredTabSwitchData,
  SessionSummary,
  TabSummary,
  StoredScreenshotData,
  StoredUnprovenContentData,
  UnprovenContentReason,
} from '@typedcode/shared';
import { IndexedDBHelper, settleOnCommit } from './IndexedDBHelper.js';
import { sessionDbName } from '../core/storageKeys.js';
import { sortTabSwitchesByAppendOrder } from './tabSwitchOrder.js';
import { mergeTabProgress } from './tabProgress.js';

// Re-export types for convenience
export type { SessionMetadata, StoredTabData, StoredEventData, StoredTabSwitchData, SessionSummary, TabSummary };

/** 記録を切り詰めて、外したイベントを元の content と一緒に残す理由 (`preserveTruncatedEvents`) */
export type TruncationReason = Exclude<UnprovenContentReason, 'pending-events'>;

/** 閉じたタブ 1 つ分の要約 (#317。エクスプローラーの「削除したファイル」の一覧) */
export interface ArchivedTabSummary {
  id: string;
  /** 閉じたときに属していたセッション (前のセッションのタブも開き直せる) */
  sessionId: string;
  filename: string;
  language: string;
  /** 閉じた時刻 (epoch ms) */
  archivedAt: number;
  /** IndexedDB にある events の件数 */
  eventCount: number;
}

// DB 名は入口のモード・配布物の作業スペースごとに名前空間化する (ADR-0011 PR3 / ADR-0062): casual=typedcode-session、他は接尾辞付き。
// storageKeys.sessionDbName() を使用時 (initialize) に呼ぶ — main.ts が最初期に NS を確定する。
// 2 → 3: unprovenContents ストアを追加 (#413。既存のストアと行は変えない)
// 3 → 4: tabProgress ストアを追加 (#627。既存のストアと行は変えない。旧版の tabs 行の位置はそのまま読む)
const DB_VERSION = 4;

// Object Store Names
const STORE_SESSIONS = 'sessions';
const STORE_TABS = 'tabs';
const STORE_EVENTS = 'events';
const STORE_TAB_SWITCHES = 'tabSwitches';
const STORE_SCREENSHOTS = 'screenshots';
/** 復元時に証明と食い違った元の content (追記のみ。#413) */
const STORE_UNPROVEN_CONTENTS = 'unprovenContents';
/**
 * タブのチェーンの書き込み位置 (`StoredTabProgressData`。#627)。append のたびに変わる小さな状態を
 * 全文入りの tabs 行から分け、append ごとに tabs 行を書き直さない
 */
const STORE_TAB_PROGRESS = 'tabProgress';

// Schema version for data format (use the shared constant)
export const SESSION_STORAGE_VERSION = 1;

// ============================================================================
// Errors (#484 / #237)
// ============================================================================

/**
 * 同じタブ・同じ seq に、保存済みとは別の hash のイベントを書こうとした (二重インスタンスの乖離)。
 * 呼び出し側は「保存層が拒否した」と他のストレージ失敗 (quota 等) から区別できる。
 */
export class EventChainConflictError extends Error {
  constructor(
    readonly tabId: string,
    readonly eventIndex: number,
    readonly storedHash: string,
    readonly attemptedHash: string
  ) {
    super(
      `Event chain conflict on tab ${tabId} at sequence ${eventIndex}: ` +
        `stored hash differs from the attempted one (another instance wrote this session)`
    );
    this.name = 'EventChainConflictError';
  }
}

/** このインスタンスが握っていたセッションを、別のインスタンスが resumeSession した (別インスタンスに再開された)。 */
export class SessionOwnershipError extends Error {
  constructor(readonly sessionId: string) {
    super(`Session ${sessionId} was resumed by another instance`);
    this.name = 'SessionOwnershipError';
  }
}

/**
 * open が `blocked` を受けた (#325)。別のタブが旧版の接続を握ったまま閉じないので、スキーマを上げられない。
 * 待ち続けると起動が止まるので即 reject する。呼び出し側は「他の TypedCode のタブを閉じて再読み込み」を案内できる。
 */
export class SessionStorageBlockedError extends Error {
  constructor() {
    super('IndexedDB open was blocked by another connection that did not close (another TypedCode tab may be open)');
    this.name = 'SessionStorageBlockedError';
  }
}

/**
 * 所有者確認 (`verifyOwnership`) の結果 (#237)。`owner` = sessions 行の instanceId が自分、
 * `lost` = 別インスタンスが再開した (または行が消えた) ので譲る、`unknown` = 比べる相手が無い・読めない (譲らない)
 */
export type OwnershipCheck = 'owner' | 'lost' | 'unknown';

/** 接続を失った理由。`versionchange` = 新しい版が別のタブで開かれた、`closed` = 強制 close の後の再オープンに失敗した */
export type SessionStorageLostReason = 'versionchange' | 'closed';

/** 接続を失った後の操作 (#325)。再読み込みするまで保存先は使えない。 */
export class SessionStorageUnavailableError extends Error {
  constructor(readonly reason: SessionStorageLostReason) {
    super(`IndexedDB connection is unavailable (${reason}); reload the page to reconnect`);
    this.name = 'SessionStorageUnavailableError';
  }
}

// ============================================================================
// Service Implementation
// ============================================================================

export class SessionStorageService {
  private db: IDBDatabase | null = null;
  /**
   * 接続を失っても (versionchange / 再オープンの失敗) 落とさない (#325)。`TabPersistence.saveToIndexedDB` は
   * 未初期化なら黙って成功扱いにするので、ここを落とすと保存の失敗が `synced` に見える。
   */
  private initialized = false;
  private sessionId: string | null = null;
  private instanceId: string;
  /** 接続を失った理由。立つと以後の操作は `SessionStorageUnavailableError` で reject する */
  private lost: SessionStorageLostReason | null = null;
  /**
   * 全メソッドが db を受け取る前に待つ Promise (reject しない)。普段は解決済みで、強制 close の後は
   * 再オープンの試みに差し替わる。全メソッドがこの 1 本に `.then` を連ねるので、呼び出し順が
   * transaction の作成順として保たれる (IndexedDB の書き込みは逐次 = 不変条件 5)
   */
  private connectionReady: Promise<void> = Promise.resolve();
  /** `close()` のたびに進める。close 後に終わった再オープンの結果を採用しないため */
  private generation = 0;
  private onConnectionLost: ((reason: SessionStorageLostReason) => void) | null = null;
  /**
   * 所有権を失った (別インスタンスがこのセッションを再開した) とラッチする (#237)。立つと以後の書き込みを
   * `SessionOwnershipError` で拒否する (再読み込みまで戻らない)。読み出しと元のコードの保全は止めない
   */
  private ownershipLost = false;
  private onOwnershipLost: (() => void) | null = null;

  constructor() {
    this.instanceId = crypto.randomUUID();
  }

  /**
   * IndexedDBを初期化
   *
   * open が `blocked` を受けたら `SessionStorageBlockedError` で即 reject する (#325)。
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;

    const db = await this.openDatabase();
    this.db = db;
    this.attachConnectionHandlers(db);
    this.initialized = true;
    console.log('[SessionStorage] Database initialized');
  }

  /**
   * 接続を失ったとき (versionchange / 強制 close の後の再オープン失敗) に呼ぶリスナーを設定する (#325)。
   * 保存の失敗表示は呼び出し側の既存の経路 (書き込みの reject) に任せ、ここは再読み込みの案内に使う。
   */
  setOnConnectionLost(callback: ((reason: SessionStorageLostReason) => void) | null): void {
    this.onConnectionLost = callback;
  }

  /** 所有権を失ったと分かったときに 1 回だけ呼ぶ (#237) */
  setOnOwnershipLost(callback: (() => void) | null): void {
    this.onOwnershipLost = callback;
  }

  /** 所有権を失ってラッチしたか (#237) */
  isOwnershipLost(): boolean {
    return this.ownershipLost;
  }

  /**
   * session DB を開く。`blocked` は待たずに reject し、その後に遅れて success した接続は close して握らない
   * (握ると、待たせていた側の旧接続と同じく次の版の open を塞ぐ)。
   */
  private openDatabase(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const request = indexedDB.open(sessionDbName(), DB_VERSION);

      request.onerror = () => {
        if (settled) return;
        settled = true;
        console.error('[SessionStorage] Failed to open database:', request.error);
        reject(new Error('Failed to open IndexedDB'));
      };

      request.onblocked = () => {
        if (settled) return;
        settled = true;
        const error = new SessionStorageBlockedError();
        console.error('[SessionStorage]', error.message);
        reject(error);
      };

      request.onsuccess = () => {
        const db = request.result;
        if (settled) {
          // blocked で reject 済み: 遅れて開いた接続は使わない
          db.close();
          return;
        }
        settled = true;
        resolve(db);
      };

      request.onupgradeneeded = (event) => {
        const db = (event.target as IDBOpenDBRequest).result;
        const oldVersion = event.oldVersion;

        // Version 0 → 1: 初期構造作成
        if (oldVersion < 1) {
          this.createObjectStores(db);
        }

        // Version 1 → 2: Screenshots ストア追加
        if (oldVersion >= 1 && oldVersion < 2) {
          this.createScreenshotsStore(db);
        }

        // Version 2 → 3: unprovenContents ストア追加 (#413)。既存のストアと行には触らない
        if (oldVersion >= 1 && oldVersion < 3) {
          this.createUnprovenContentsStore(db);
        }

        // Version 3 → 4: tabProgress ストア追加 (#627)。tabs 行は書き換えない (位置は読み出しで tabs 行と重ねる)。
        // ここで throw すると upgrade の transaction ごと abort し、DB は旧版のまま残る (open は onerror で reject)
        if (oldVersion >= 1 && oldVersion < 4) {
          this.createTabProgressStore(db);
        }
      };
    });
  }

  /**
   * 開いた接続に、接続を失う 2 つの経路のハンドラを張る (#325)。
   * - `versionchange`: 別のタブが新しい版を開こうとしている (か DB を消そうとしている)。閉じないと相手が
   *   blocked で止まるので閉じ、以後の操作は `SessionStorageUnavailableError('versionchange')` にする
   * - `close`: サイトデータの削除などで強制的に閉じられた (自分の `close()` では発火しない)。
   *   再オープンを 1 回だけ試み、失敗したら `SessionStorageUnavailableError('closed')` にする
   */
  private attachConnectionHandlers(db: IDBDatabase): void {
    db.onversionchange = () => {
      if (this.db !== db) return;
      this.detachConnectionHandlers(db);
      db.close();
      this.db = null;
      console.warn('[SessionStorage] Database closed for a newer version opened elsewhere');
      this.markLost('versionchange');
    };
    db.onclose = () => {
      if (this.db !== db) return;
      this.detachConnectionHandlers(db);
      this.db = null;
      console.warn('[SessionStorage] Database connection was closed unexpectedly; reopening once');
      this.reopen();
    };
  }

  private detachConnectionHandlers(db: IDBDatabase): void {
    db.onversionchange = null;
    db.onclose = null;
  }

  /** 強制 close の後に 1 回だけ開き直す。待っている操作は `connectionReady` 経由でこの結果を待つ */
  private reopen(): void {
    const generation = this.generation;
    this.connectionReady = this.openDatabase().then(
      (db) => {
        if (generation !== this.generation) {
          // 再オープン中に close() された: 採用しない
          db.close();
          return;
        }
        this.db = db;
        this.attachConnectionHandlers(db);
        console.log('[SessionStorage] Database reopened');
      },
      (error: unknown) => {
        if (generation !== this.generation) return;
        console.error('[SessionStorage] Failed to reopen database:', error);
        this.markLost('closed');
      }
    );
  }

  private markLost(reason: SessionStorageLostReason): void {
    if (this.lost) return;
    this.lost = reason;
    this.onConnectionLost?.(reason);
  }

  /**
   * 操作に使う接続を返す。再オープン中ならその結果を待ち、接続を失った後は `SessionStorageUnavailableError`、
   * 未初期化なら `Database not initialized` で reject する。
   *
   * 全メソッドが同じ深さでここを経てから transaction を作る (呼び出し順 = 作成順。不変条件 5)。
   */
  private getDb(): Promise<IDBDatabase> {
    return this.connectionReady.then(() => {
      if (this.lost) throw new SessionStorageUnavailableError(this.lost);
      if (!this.db) throw new Error('Database not initialized');
      return this.db;
    });
  }

  /**
   * セッションの記録 (sessions / tabs / events / tabSwitches / screenshots) を書き換える操作の db (#237)。
   * 所有権を失った後は `SessionOwnershipError` で拒否する。`connectionReady` を待った後に見るので、
   * 所有者確認の後ろに並んだ書き込みは確認の結果で拒否される
   */
  private getWritableDb(): Promise<IDBDatabase> {
    return this.getDb().then((db) => {
      if (this.ownershipLost) throw new SessionOwnershipError(this.sessionId ?? '');
      return db;
    });
  }

  /**
   * Object Storeを作成
   */
  private createObjectStores(db: IDBDatabase): void {
    // Sessions store
    if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
      const sessionsStore = db.createObjectStore(STORE_SESSIONS, { keyPath: 'sessionId' });
      sessionsStore.createIndex('createdAt', 'createdAt', { unique: false });
      sessionsStore.createIndex('isActive', 'isActive', { unique: false });
      console.log('[SessionStorage] Sessions store created');
    }

    // Tabs store
    if (!db.objectStoreNames.contains(STORE_TABS)) {
      const tabsStore = db.createObjectStore(STORE_TABS, { keyPath: 'id' });
      tabsStore.createIndex('sessionId', 'sessionId', { unique: false });
      tabsStore.createIndex('lastModifiedAt', 'lastModifiedAt', { unique: false });
      console.log('[SessionStorage] Tabs store created');
    }

    // Events store
    if (!db.objectStoreNames.contains(STORE_EVENTS)) {
      const eventsStore = db.createObjectStore(STORE_EVENTS, { keyPath: 'id', autoIncrement: true });
      eventsStore.createIndex('tabId', 'tabId', { unique: false });
      eventsStore.createIndex('sessionId', 'sessionId', { unique: false });
      eventsStore.createIndex('tabId_eventIndex', ['tabId', 'eventIndex'], { unique: true });
      eventsStore.createIndex('writtenAt', 'writtenAt', { unique: false });
      console.log('[SessionStorage] Events store created');
    }

    // Tab switches store
    if (!db.objectStoreNames.contains(STORE_TAB_SWITCHES)) {
      const switchesStore = db.createObjectStore(STORE_TAB_SWITCHES, { keyPath: 'id', autoIncrement: true });
      switchesStore.createIndex('sessionId', 'sessionId', { unique: false });
      switchesStore.createIndex('timestamp', 'switchEvent.timestamp', { unique: false });
      console.log('[SessionStorage] Tab switches store created');
    }

    // Screenshots store (Version 2で追加、新規DBでも作成)
    this.createScreenshotsStore(db);

    // Unproven contents store (Version 3で追加、新規DBでも作成)
    this.createUnprovenContentsStore(db);

    // Tab progress store (Version 4で追加、新規DBでも作成)
    this.createTabProgressStore(db);
  }

  /**
   * Screenshots Object Storeを作成（マイグレーション用）
   */
  private createScreenshotsStore(db: IDBDatabase): void {
    if (!db.objectStoreNames.contains(STORE_SCREENSHOTS)) {
      const screenshotsStore = db.createObjectStore(STORE_SCREENSHOTS, { keyPath: 'id' });
      screenshotsStore.createIndex('sessionId', 'sessionId', { unique: false });
      screenshotsStore.createIndex('timestamp', 'timestamp', { unique: false });
      screenshotsStore.createIndex('eventSequence', 'eventSequence', { unique: false });
      console.log('[SessionStorage] Screenshots store created');
    }
  }

  /**
   * Unproven contents Object Storeを作成（マイグレーション用。#413）
   */
  private createUnprovenContentsStore(db: IDBDatabase): void {
    if (!db.objectStoreNames.contains(STORE_UNPROVEN_CONTENTS)) {
      const store = db.createObjectStore(STORE_UNPROVEN_CONTENTS, { keyPath: 'id', autoIncrement: true });
      store.createIndex('tabId', 'tabId', { unique: false });
      console.log('[SessionStorage] Unproven contents store created');
    }
  }

  /**
   * Tab progress Object Storeを作成（マイグレーション用。#627）
   */
  private createTabProgressStore(db: IDBDatabase): void {
    if (!db.objectStoreNames.contains(STORE_TAB_PROGRESS)) {
      const store = db.createObjectStore(STORE_TAB_PROGRESS, { keyPath: 'tabId' });
      store.createIndex('sessionId', 'sessionId', { unique: false });
      console.log('[SessionStorage] Tab progress store created');
    }
  }

  // ============================================================================
  // Session Operations
  // ============================================================================

  /**
   * 既存のセッションが存在するかチェック
   */
  async hasExistingSession(): Promise<boolean> {
    const session = await this.getLatestSession();
    if (!session) return false;

    // 開いているタブが存在するかチェック (閉じたタブ = archived は数えない。#317)
    const tabs = await this.loadTabs(session.sessionId);
    return tabs.length > 0;
  }

  /**
   * 最新のセッションを取得
   */
  async getLatestSession(): Promise<SessionMetadata | null> {
    const db = await this.getDb();
    return IndexedDBHelper.getLatestByIndex<SessionMetadata>(db, STORE_SESSIONS, 'createdAt');
  }

  /**
   * セッションサマリーを取得（復旧ダイアログ用）
   */
  async getSessionSummary(): Promise<SessionSummary | null> {
    const session = await this.getLatestSession();
    if (!session) return null;

    const tabs = await this.loadTabs(session.sessionId);
    const tabSummaries: TabSummary[] = [];

    for (const tab of tabs) {
      const eventCount = await this.getEventCount(tab.id);
      tabSummaries.push({
        id: tab.id,
        filename: tab.filename,
        language: tab.language,
        eventCount,
        lastModifiedAt: tab.lastModifiedAt,
      });
    }

    return {
      sessionId: session.sessionId,
      lastActiveAt: session.lastActiveAt,
      createdAt: session.createdAt,
      tabs: tabSummaries,
    };
  }

  /**
   * 新しいセッションを作成
   */
  async createSession(): Promise<SessionMetadata> {
    const db = await this.getDb();

    const now = Date.now();
    const session: SessionMetadata = {
      sessionId: crypto.randomUUID(),
      createdAt: now,
      lastActiveAt: now,
      version: SESSION_STORAGE_VERSION,
      isActive: true,
      instanceId: this.instanceId,
      activeTabId: '',
      tabOrder: [],
    };

    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_SESSIONS], 'readwrite');
      settleOnCommit(
        transaction,
        'Failed to create session',
        () => {
          this.sessionId = session.sessionId;
          console.log('[SessionStorage] Session created:', session.sessionId);
          resolve(session);
        },
        (error) => {
          console.error('[SessionStorage]', error);
          reject(error);
        }
      );
      transaction.objectStore(STORE_SESSIONS).add(session);
    });
  }

  /**
   * 既存のセッションを再開
   */
  async resumeSession(sessionId: string): Promise<SessionMetadata> {
    const session = await this.getSessionById(sessionId);
    if (!session) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    // セッションをアクティブに更新
    session.isActive = true;
    session.instanceId = this.instanceId;
    session.lastActiveAt = Date.now();

    await this.updateSession(session);
    this.sessionId = sessionId;

    console.log('[SessionStorage] Session resumed:', sessionId);
    return session;
  }

  /**
   * セッションIDでセッションを取得
   */
  private async getSessionById(sessionId: string): Promise<SessionMetadata | null> {
    const db = await this.getDb();
    return IndexedDBHelper.get<SessionMetadata>(db, STORE_SESSIONS, sessionId);
  }

  /**
   * セッションを更新
   */
  async updateSession(session: SessionMetadata): Promise<void> {
    const db = await this.getWritableDb();
    await IndexedDBHelper.put(db, STORE_SESSIONS, session);
  }

  /**
   * アクティブタブIDを更新
   */
  async updateActiveTabId(activeTabId: string): Promise<void> {
    // 未初期化なら黙って戻る (従来どおり)。接続を失った後は getSessionById が reject する (#325)
    if (!this.sessionId || !this.initialized) return;

    const session = await this.getSessionById(this.sessionId);
    if (!session) return;

    session.activeTabId = activeTabId;
    session.lastActiveAt = Date.now();
    await this.updateSession(session);
  }

  /**
   * タブ順序を更新
   */
  async updateTabOrder(tabOrder: string[]): Promise<void> {
    // 未初期化なら黙って戻る (従来どおり)。接続を失った後は getSessionById が reject する (#325)
    if (!this.sessionId || !this.initialized) return;

    const session = await this.getSessionById(this.sessionId);
    if (!session) return;

    session.tabOrder = tabOrder;
    session.lastActiveAt = Date.now();
    await this.updateSession(session);
  }

  /**
   * セッションを完全にクリア
   */
  async clearSession(): Promise<void> {
    const db = await this.getDb();

    return new Promise((resolve, reject) => {
      const transaction = db.transaction(
        [STORE_SESSIONS, STORE_TABS, STORE_TAB_PROGRESS, STORE_EVENTS, STORE_TAB_SWITCHES, STORE_SCREENSHOTS],
        'readwrite'
      );

      settleOnCommit(
        transaction,
        'Failed to clear session',
        () => {
          this.sessionId = null;
          console.log('[SessionStorage] All session data cleared');
          resolve();
        },
        (error) => {
          console.error('[SessionStorage]', error);
          reject(error);
        }
      );

      // 全てのstoreをクリア
      transaction.objectStore(STORE_SESSIONS).clear();
      transaction.objectStore(STORE_TABS).clear();
      transaction.objectStore(STORE_TAB_PROGRESS).clear();
      transaction.objectStore(STORE_EVENTS).clear();
      transaction.objectStore(STORE_TAB_SWITCHES).clear();
      transaction.objectStore(STORE_SCREENSHOTS).clear();
    });
  }

  /**
   * 現在のセッションIDを取得
   */
  getCurrentSessionId(): string | null {
    return this.sessionId;
  }

  /**
   * 現在のインスタンスIDを取得
   */
  getInstanceId(): string {
    return this.instanceId;
  }

  /**
   * 所有者を確かめ、失っていたら以後の書き込みを止める (#237 PR-3)。
   *
   * sessions 行の instanceId は最後に `createSession` / `resumeSession` した 1 インスタンスだけを指すので、
   * 2 インスタンスが確かめても `owner` はたかだか 1 つ (両方が譲る・両方が譲らないは起きない)。時刻は見ない。
   * 行が無い (別インスタンスが新しいセッションを作り直した) ときも `lost` とする。
   *
   * 確認は接続の待ち行列 (`connectionReady`) に差し込むので、**この呼び出しより後に呼ばれた操作は確認が
   * 終わってから transaction を作る**。凍結を解かれた直後 (`resume` / `visibilitychange`) に呼べば、
   * 同じ契機で走る記録の書き込みが確認より先に入らない。`lost` ならラッチして `setOnOwnershipLost` に知らせ、
   * 以後の書き込みを拒否する。未初期化・セッション未確定・接続が使えない・読み出しの失敗・確認の途中で
   * 自分のセッションが替わった (自分の `clearSession` と重なった) ときは `unknown` でラッチしない
   * (判定できないときに譲ると、両方が譲って誰も記録しなくなりうる。ラッチは再読み込みまで戻らない)。
   * この Promise は reject しない (呼び出し側は結果を待たずに呼び捨ててよい)。
   */
  verifyOwnership(): Promise<OwnershipCheck> {
    const prior = this.connectionReady;
    // 待ち行列が既に reject していれば判定できない (unknown)。readOwnership 自体は reject しない
    const check = prior.then(
      () => this.readOwnership(),
      (): OwnershipCheck => 'unknown'
    );
    // 待ち行列の成否は変えない: prior が reject していれば後続も同じ理由で reject し続け (確認を挟んだことで
    // 接続の無いまま成功に変えない)、resolve していれば確認が終わるまで後続の transaction を待たせる
    this.connectionReady = prior.then(() => check.then(() => undefined));
    return check;
  }

  private async readOwnership(): Promise<OwnershipCheck> {
    if (this.ownershipLost) return 'lost';
    const sessionId = this.sessionId;
    if (!this.initialized || !sessionId || this.lost || !this.db) return 'unknown';

    let session: SessionMetadata | null;
    try {
      session = await IndexedDBHelper.get<SessionMetadata>(this.db, STORE_SESSIONS, sessionId);
    } catch (e) {
      console.error('[SessionStorage] Could not read the session to verify ownership:', e);
      return 'unknown';
    }
    // 読んでいる間に自分のセッションが替わった・消えた (自分の clearSession など): 行が無いのは自分の操作の
    // 結果かもしれないので、他インスタンスに再開されたとは言えない
    if (this.sessionId !== sessionId) return 'unknown';
    if (session && session.instanceId === this.instanceId) return 'owner';

    this.ownershipLost = true;
    console.error('[SessionStorage] Session was resumed by another instance; writes are stopped:', sessionId);
    try {
      this.onOwnershipLost?.();
    } catch (e) {
      console.error('[SessionStorage] onOwnershipLost listener failed:', e);
    }
    return 'lost';
  }

  /**
   * このインスタンスがセッションの所有者かを確かめる (#484)。
   * 別インスタンスが `resumeSession` すると sessions の instanceId が上書きされるので、
   * 後から再開された側が呼ぶと `SessionOwnershipError` で reject する。
   * appendEvent は所有者を見ない (先に書いた側のイベントは有効のまま。拒否は hash の食い違いだけ)。
   */
  async assertOwner(): Promise<void> {
    if (!this.initialized || !this.sessionId) throw new Error('Database or session not initialized');

    const session = await this.getSessionById(this.sessionId);
    if (!session) throw new Error(`Session not found: ${this.sessionId}`);
    if (session.instanceId !== this.instanceId) {
      throw new SessionOwnershipError(this.sessionId);
    }
  }

  // ============================================================================
  // Tab Operations
  // ============================================================================

  /**
   * タブを保存
   *
   * tabs 行は全文とチェックポイントを持つ大きな行なので、ここ (定期保存・明示の保存) でだけ書く。
   * イベントの append では書かない (位置は `tabProgress` に分ける。#627)
   */
  async saveTab(tab: StoredTabData): Promise<void> {
    const db = await this.getWritableDb();
    await IndexedDBHelper.put(db, STORE_TABS, tab);
    console.log('[SessionStorage] Tab saved:', tab.id);
  }

  /**
   * タブを取得 (チェーンの書き込み位置は `tabProgress` と重ねる。#627)
   */
  async getTab(tabId: string): Promise<StoredTabData | null> {
    const db = await this.getDb();
    const [tab] = await this.readTabsWithProgress(db, (tabsStore) => tabsStore.get(tabId));
    return tab ?? null;
  }

  /**
   * セッションの開いているタブを読み込み (チェーンの書き込み位置は `tabProgress` と重ねる。#627)。
   * 閉じたタブ (`archived`) は復元の対象でないので外す (#317。#145 の「閉じたタブが蘇る」を起こさない)
   */
  async loadTabs(sessionId: string): Promise<StoredTabData[]> {
    const db = await this.getDb();
    const tabs = await this.readTabsWithProgress(db, (tabsStore) => tabsStore.index('sessionId').getAll(sessionId));
    return tabs.filter((tab) => !tab.archived);
  }

  /**
   * tabs 行と、その位置 (`tabProgress`) を 1 つの readonly transaction で読んで重ねる (#627)。
   * 同じ transaction なので、append の途中の片方だけを読むことはない
   */
  private readTabsWithProgress(
    db: IDBDatabase,
    readTabs: (tabsStore: IDBObjectStore) => IDBRequest
  ): Promise<StoredTabData[]> {
    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_TABS, STORE_TAB_PROGRESS], 'readonly');
      const progressStore = transaction.objectStore(STORE_TAB_PROGRESS);
      const merged: StoredTabData[] = [];

      transaction.oncomplete = () => resolve(merged);
      transaction.onerror = () => reject(new Error(`Failed to read tabs: ${transaction.error?.message}`));
      transaction.onabort = () => reject(new Error(`Failed to read tabs: ${transaction.error?.message ?? 'aborted'}`));

      const tabsRequest = readTabs(transaction.objectStore(STORE_TABS));
      tabsRequest.onsuccess = () => {
        const result = tabsRequest.result as StoredTabData | StoredTabData[] | undefined;
        const tabs = result === undefined ? [] : Array.isArray(result) ? result : [result];
        tabs.forEach((tab, i) => {
          const progressRequest = progressStore.get(tab.id);
          progressRequest.onsuccess = () => {
            merged[i] = mergeTabProgress(tab, progressRequest.result as StoredTabProgressData | undefined);
          };
        });
      };
    });
  }

  /**
   * タブを削除 (tabs 行・events・位置 (`tabProgress`) を 1 つの transaction で消す)
   */
  async deleteTab(tabId: string): Promise<void> {
    const db = await this.getWritableDb();

    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_TABS, STORE_EVENTS, STORE_TAB_PROGRESS], 'readwrite');

      settleOnCommit(
        transaction,
        'Failed to delete tab',
        () => {
          console.log('[SessionStorage] Tab deleted:', tabId);
          resolve();
        },
        (error) => {
          console.error('[SessionStorage]', error);
          reject(error);
        }
      );

      // タブを削除
      transaction.objectStore(STORE_TABS).delete(tabId);
      transaction.objectStore(STORE_TAB_PROGRESS).delete(tabId);

      // 関連するイベントを削除
      const eventsStore = transaction.objectStore(STORE_EVENTS);
      const index = eventsStore.index('tabId');
      const request = index.openCursor(tabId);

      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
    });
  }

  /**
   * 閉じたタブを残す (#317)。`deleteTab` の代わりに、exam 以外でファイルを削除したとき・テンプレートで置き換えたときに呼ぶ。
   *
   * 1 つの readwrite transaction で、(1) `events` のうち IndexedDB にまだ無いものを add し、(2) tabs 行を
   * `archived: true` で put し、(3) 位置 (`tabProgress`) を events 末尾に揃える。どれかが失敗・中断すれば
   * 全部が巻き戻るので、「events だけ増えて tabs 行は閉じる前のまま」「tabs 行だけ archived で events が
   * 欠けている」のどちらも残らない (失敗したら閉じる前の行と events がそのまま残る = 削除へは倒れない)。
   *
   * 同じ seq に別の hash のイベントが既にあれば (二重インスタンスの乖離。#484 / #237)、何も書かずに
   * `EventChainConflictError` で reject する。所有権を失ったインスタンスの書き込みは `getWritableDb` が
   * `SessionOwnershipError` で拒否する (#237 PR-3)。events・位置は消さない。
   */
  async archiveTab(tab: StoredTabData, events: readonly StoredEvent[]): Promise<void> {
    if (!tab.archived) throw new Error('archiveTab requires a row with archived: true');
    const db = await this.getWritableDb();

    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_EVENTS, STORE_TABS, STORE_TAB_PROGRESS], 'readwrite');
      let conflict: EventChainConflictError | null = null;

      settleOnCommit(
        transaction,
        'Failed to archive tab',
        () => {
          console.log('[SessionStorage] Tab archived:', tab.id);
          resolve();
        },
        (error) => {
          // 乖離で自分から abort したときは、その理由で返す
          if (conflict) {
            reject(conflict);
            return;
          }
          console.error('[SessionStorage]', error);
          reject(error);
        }
      );

      const eventsStore = transaction.objectStore(STORE_EVENTS);
      const existingRequest = eventsStore.index('tabId').getAll(tab.id);
      existingRequest.onsuccess = () => {
        const stored = new Map<number, string>();
        for (const row of existingRequest.result as StoredEventData[]) {
          stored.set(row.eventIndex, row.eventData.hash);
        }
        const writtenAt = Date.now();
        for (const event of events) {
          const storedHash = stored.get(event.sequence);
          if (storedHash === undefined) {
            const eventData: StoredEventData = {
              tabId: tab.id,
              sessionId: tab.sessionId,
              eventIndex: event.sequence,
              eventData: event,
              writtenAt,
            };
            eventsStore.add(eventData);
          } else if (storedHash !== event.hash) {
            conflict = new EventChainConflictError(tab.id, event.sequence, storedHash, event.hash);
            transaction.abort();
            return;
          }
        }

        transaction.objectStore(STORE_TABS).put(tab);
        const last = events[events.length - 1];
        if (last) {
          const progress: StoredTabProgressData = {
            tabId: tab.id,
            sessionId: tab.sessionId,
            lastWrittenEventIndex: last.sequence,
            currentHash: last.hash,
            lastModifiedAt: writtenAt,
          };
          transaction.objectStore(STORE_TAB_PROGRESS).put(progress);
        }
      };
    });
  }

  /**
   * セッションの開いているタブをすべて閉じたタブにする (#317。復旧ダイアログの「新規」→「前のセッションを残す」)。
   * tabs 行に `archived: true` と `archivedAt` を足すだけで、events・位置・スクリーンショットには触らない。
   * 1 つの transaction で書くので、一部のタブだけが閉じたタブになることはない。閉じたタブにした件数を返す
   */
  async archiveSessionTabs(sessionId: string, archivedAt: number): Promise<number> {
    const db = await this.getWritableDb();

    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_TABS], 'readwrite');
      let archived = 0;

      settleOnCommit(
        transaction,
        'Failed to archive session tabs',
        () => resolve(archived),
        (error) => {
          console.error('[SessionStorage]', error);
          reject(error);
        }
      );

      const tabsStore = transaction.objectStore(STORE_TABS);
      const request = tabsStore.index('sessionId').getAll(sessionId);
      request.onsuccess = () => {
        for (const tab of request.result as StoredTabData[]) {
          if (tab.archived) continue;
          tabsStore.put({ ...tab, archived: true, archivedAt });
          archived++;
        }
      };
    });
  }

  /**
   * 閉じたタブの一覧 (#317。エクスプローラーの「削除したファイル」)。どのセッションのものも含め、閉じた時刻の新しい順。
   * 読むだけ (所有権を失った後も読める)
   */
  async listArchivedTabs(): Promise<ArchivedTabSummary[]> {
    const db = await this.getDb();

    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_TABS, STORE_EVENTS], 'readonly');
      const summaries: ArchivedTabSummary[] = [];

      transaction.oncomplete = () => resolve(summaries.sort((a, b) => b.archivedAt - a.archivedAt));
      transaction.onerror = () => reject(new Error(`Failed to list archived tabs: ${transaction.error?.message}`));
      transaction.onabort = () =>
        reject(new Error(`Failed to list archived tabs: ${transaction.error?.message ?? 'aborted'}`));

      const eventsIndex = transaction.objectStore(STORE_EVENTS).index('tabId');
      const tabsRequest = transaction.objectStore(STORE_TABS).getAll();
      tabsRequest.onsuccess = () => {
        for (const tab of tabsRequest.result as StoredTabData[]) {
          if (!tab.archived) continue;
          const countRequest = eventsIndex.count(tab.id);
          countRequest.onsuccess = () => {
            summaries.push({
              id: tab.id,
              sessionId: tab.sessionId,
              filename: tab.filename,
              language: tab.language,
              archivedAt: tab.archivedAt ?? 0,
              eventCount: countRequest.result,
            });
          };
        }
      };
    });
  }

  // ============================================================================
  // Event Operations
  // ============================================================================

  /**
   * イベントを追加（インクリメンタル書き込み）
   *
   * 同じ (tabId, sequence) が既にある場合 (ConstraintError) は、同じトランザクション内で
   * 保存済みイベントを読み hash を比べる (#484 / #237):
   * - hash が同じ: 冪等に成功扱い。保存の再試行や、確定の通知の append (CommittedEventAppender。#877) と
   *   後ろ盾の TabPersistence.saveToIndexedDB の二重書き込みはここに入る。位置は書き換えない (古いイベントで currentHash を巻き戻さない)
   * - hash が違う: 同じセッションに別のチェーンを書こうとした二重インスタンスの乖離。
   *   `EventChainConflictError` で reject し、events も位置も tabs 行も変更しない
   *
   * 新規に追加できたときだけ、同じトランザクションでタブの最終書き込み位置と currentHash を進める。
   * 位置は全文入りの tabs 行ではなく小さな `tabProgress` 行に put する (#627: tabs 行を毎回書き直すと、
   * 1 件の append の書き込み量が全文とチェックポイントの大きさに比例する)。tabs 行の無いタブ (閉じた後に
   * 届いた append など) には位置を作らない (tabs 行は値を読まず、キーの有無だけを数える)。
   */
  async appendEvent(tabId: string, event: StoredEvent): Promise<void> {
    const sessionId = this.sessionId;
    if (!this.initialized || !sessionId) throw new Error('Database or session not initialized');
    const db = await this.getWritableDb();

    const eventData: StoredEventData = {
      tabId,
      sessionId,
      eventIndex: event.sequence,
      eventData: event,
      writtenAt: Date.now(),
    };

    return new Promise((resolve, reject) => {
      // tabs は行の有無を数えるだけで、値を読まず書きもしない (scope に入れるのは同じ transaction で数えるため)
      const transaction = db.transaction([STORE_EVENTS, STORE_TABS, STORE_TAB_PROGRESS], 'readwrite');
      const eventsStore = transaction.objectStore(STORE_EVENTS);

      // トランザクション完了時にどう終えるか。ConstraintError は preventDefault で中止を防ぐので、
      // 結果は oncomplete で確定させる。request の success の後に transaction が abort されても
      // (容量切れの commit 失敗など) 成功にせず reject する (#543)
      let conflict: EventChainConflictError | null = null;
      let unexpected: Error | null = null;

      settleOnCommit(
        transaction,
        'Failed to append event',
        () => {
          if (conflict) reject(conflict);
          else if (unexpected) reject(unexpected);
          else resolve();
        },
        (error) => {
          console.error('[SessionStorage]', error);
          reject(error);
        }
      );

      const addRequest = eventsStore.add(eventData);

      addRequest.onsuccess = () => {
        // 新規に書けたので、タブの最終書き込み位置を進める (tabs 行が在るタブだけ)
        const countRequest = transaction.objectStore(STORE_TABS).count(tabId);
        countRequest.onsuccess = () => {
          if (countRequest.result === 0) return;
          const progress: StoredTabProgressData = {
            tabId,
            sessionId,
            lastWrittenEventIndex: event.sequence,
            currentHash: event.hash,
            lastModifiedAt: Date.now(),
          };
          transaction.objectStore(STORE_TAB_PROGRESS).put(progress);
        };
      };

      addRequest.onerror = (e) => {
        const error = (e.target as IDBRequest).error;
        if (error?.name !== 'ConstraintError') return; // それ以外はトランザクションごと失敗させる

        e.preventDefault(); // トランザクションの中止を防ぐ
        e.stopPropagation();

        // 保存済みイベントを同じトランザクションで読んで hash を比べる
        const getExisting = eventsStore.index('tabId_eventIndex').get([tabId, event.sequence]);
        getExisting.onsuccess = () => {
          const stored = getExisting.result as StoredEventData | undefined;
          if (!stored) {
            unexpected = new Error('Failed to append event: constraint violated but no stored event found');
          } else if (stored.eventData.hash !== event.hash) {
            conflict = new EventChainConflictError(tabId, event.sequence, stored.eventData.hash, event.hash);
          }
          // hash が同じなら何もしない (冪等。tabs は書き換えない)
        };
      };
    });
  }

  /**
   * タブの全イベントを取得
   */
  async getEvents(tabId: string): Promise<StoredEvent[]> {
    const db = await this.getDb();
    const storedEvents = await IndexedDBHelper.getAllByIndex<StoredEventData>(db, STORE_EVENTS, 'tabId', tabId);
    // eventIndexでソートしてeventDataを抽出
    return storedEvents.sort((a, b) => a.eventIndex - b.eventIndex).map((e) => e.eventData);
  }

  /**
   * イベント数を取得
   */
  async getEventCount(tabId: string): Promise<number> {
    const db = await this.getDb();
    return IndexedDBHelper.countByIndex(db, STORE_EVENTS, 'tabId', tabId);
  }

  // ============================================================================
  // Tab Switch Operations
  // ============================================================================

  /**
   * タブ切り替えイベントを保存
   */
  async saveTabSwitch(switchEvent: TabSwitchEvent): Promise<void> {
    const sessionId = this.sessionId;
    if (!this.initialized || !sessionId) throw new Error('Database or session not initialized');
    const db = await this.getWritableDb();

    const data: StoredTabSwitchData = {
      sessionId,
      switchEvent,
    };

    await IndexedDBHelper.add(db, STORE_TAB_SWITCHES, data);
  }

  /**
   * セッションのタブ切り替え履歴を取得
   */
  async getTabSwitches(sessionId: string): Promise<TabSwitchEvent[]> {
    const db = await this.getDb();
    const stored = await IndexedDBHelper.getAllByIndex<StoredTabSwitchData>(
      db,
      STORE_TAB_SWITCHES,
      'sessionId',
      sessionId
    );
    // timestamp はロードごとに 0 起点でリロードをまたぐと単調でないので、追記順 (id) で並べる (#385)
    return sortTabSwitchesByAppendOrder(stored);
  }

  // ============================================================================
  // Unproven Content Operations (#413)
  // ============================================================================

  /**
   * 復元時に証明と食い違った元の content を残す。
   *
   * **追記のみ**: 既存の行を書き換えず、消す操作も持たない (`clearSession` / `deleteTab` も触らない)。
   * tabs の `saveTab` (put) とは別のストアなので、その後の保存やリロードで上書きされない。
   * 消えるのはモードのリセットで DB ごと消すときだけ。保持期間と容量の管理は #317 で扱う。
   */
  async appendUnprovenContent(record: Omit<StoredUnprovenContentData, 'id'>): Promise<void> {
    const db = await this.getDb();
    // id は autoIncrement に任せ、add で書く (put にしない = 既存の行を上書きする経路を持たない)
    await IndexedDBHelper.add(db, STORE_UNPROVEN_CONTENTS, record);
    console.log('[SessionStorage] Unproven content preserved for tab:', record.tabId);
  }

  /**
   * 記録を切り詰める (ADR-0058)。`sequence-gap` は保存済みのイベント列の飛び (#878)、`retired-spec` は読むのをやめた仕様の
   * タブで、`fromEventIndex` は 0 (#1403)。
   *
   * 1 つの readwrite transaction で、(1) そのタブの `eventIndex >= fromEventIndex` のイベントを
   * 読み、(2) 元の content とそのイベント (`truncatedEvents`) を `unprovenContents` に add し、(3) そのイベントを
   * events ストアから、書き込み位置を `tabProgress` から消す。どれかが失敗すれば全部が巻き戻る (元の content も
   * イベントも失わない)。消すのは `fromEventIndex` 以降のイベントだけで、`unprovenContents` に写したものに限る。
   *
   * 消さないと、切り詰めた記録の続きの入力が同じ `(tabId, eventIndex)` の古い行と hash で食い違い
   * (`EventChainConflictError`)、保存も閉じたタブの保存 (`archiveTab`) も通らない。位置を残すと、古い末尾が
   * 位置として読まれ続ける。所有権を失ったインスタンスは `getWritableDb` が拒否する (#237)。
   *
   * @returns 外したイベント数
   */
  async preserveTruncatedEvents(
    record: Omit<StoredUnprovenContentData, 'id' | 'reason' | 'truncatedEvents'>,
    fromEventIndex: number,
    reason: TruncationReason
  ): Promise<number> {
    const db = await this.getWritableDb();
    const tabId = record.tabId;

    return new Promise((resolve, reject) => {
      const transaction = db.transaction([STORE_EVENTS, STORE_TAB_PROGRESS, STORE_UNPROVEN_CONTENTS], 'readwrite');
      let truncatedCount = 0;

      settleOnCommit(
        transaction,
        `Failed to truncate events (${reason})`,
        () => {
          console.log(`[SessionStorage] Truncated ${truncatedCount} events (${reason}) for tab:`, tabId);
          resolve(truncatedCount);
        },
        (error) => {
          console.error('[SessionStorage]', error);
          reject(error);
        }
      );

      const eventsStore = transaction.objectStore(STORE_EVENTS);
      const request = eventsStore.index('tabId').getAll(tabId);
      request.onsuccess = () => {
        const rows = (request.result as StoredEventData[])
          .filter((row) => row.eventIndex >= fromEventIndex)
          .sort((a, b) => a.eventIndex - b.eventIndex);
        truncatedCount = rows.length;
        const preserved: Omit<StoredUnprovenContentData, 'id'> = {
          ...record,
          reason,
          truncatedEvents: rows.map((row) => row.eventData),
        };
        // add (put にしない = 既存の保全を上書きする経路を持たない。不変条件 8)
        transaction.objectStore(STORE_UNPROVEN_CONTENTS).add(preserved);
        for (const row of rows) {
          if (row.id !== undefined) eventsStore.delete(row.id);
        }
        transaction.objectStore(STORE_TAB_PROGRESS).delete(tabId);
      };
    });
  }

  /**
   * タブの元の content を、残した順 (古い順) に返す。
   */
  async getUnprovenContents(tabId: string): Promise<StoredUnprovenContentData[]> {
    const db = await this.getDb();
    const rows = await IndexedDBHelper.getAllByIndex<StoredUnprovenContentData>(
      db,
      STORE_UNPROVEN_CONTENTS,
      'tabId',
      tabId
    );
    return rows.sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
  }

  // ============================================================================
  // Screenshot Operations
  // ============================================================================

  /**
   * スクリーンショットを保存
   */
  async saveScreenshot(screenshot: StoredScreenshotData): Promise<void> {
    const db = await this.getWritableDb();
    await IndexedDBHelper.put(db, STORE_SCREENSHOTS, screenshot);
    console.log('[SessionStorage] Screenshot saved:', screenshot.id);
  }

  /**
   * IDでスクリーンショットを取得
   */
  async getScreenshotById(id: string): Promise<StoredScreenshotData | null> {
    const db = await this.getDb();
    return IndexedDBHelper.get<StoredScreenshotData>(db, STORE_SCREENSHOTS, id);
  }

  /**
   * 指定した ID のスクリーンショットを、どのセッションのものでも取得する。無い ID は結果に入らない
   */
  async getScreenshotsByIds(ids: readonly string[]): Promise<StoredScreenshotData[]> {
    const db = await this.getDb();
    return IndexedDBHelper.getMany<StoredScreenshotData>(db, STORE_SCREENSHOTS, ids);
  }

  /**
   * セッションの全スクリーンショットを取得
   */
  async getScreenshotsBySession(sessionId: string): Promise<StoredScreenshotData[]> {
    const db = await this.getDb();
    const screenshots = await IndexedDBHelper.getAllByIndex<StoredScreenshotData>(
      db,
      STORE_SCREENSHOTS,
      'sessionId',
      sessionId
    );
    // タイムスタンプでソート
    screenshots.sort((a, b) => a.timestamp - b.timestamp);
    return screenshots;
  }

  /**
   * スクリーンショットを削除
   */
  async deleteScreenshot(id: string): Promise<void> {
    const db = await this.getDb();
    await IndexedDBHelper.delete(db, STORE_SCREENSHOTS, id);
    console.log('[SessionStorage] Screenshot deleted:', id);
  }

  /**
   * セッションの全スクリーンショットを削除
   */
  async clearScreenshotsBySession(sessionId: string): Promise<void> {
    const db = await this.getDb();
    await IndexedDBHelper.deleteByIndex(db, STORE_SCREENSHOTS, 'sessionId', sessionId);
    console.log('[SessionStorage] Screenshots cleared for session:', sessionId);
  }

  /**
   * スクリーンショット数を取得
   */
  async getScreenshotCount(sessionId?: string): Promise<number> {
    const db = await this.getDb();
    if (sessionId) {
      return IndexedDBHelper.countByIndex(db, STORE_SCREENSHOTS, 'sessionId', sessionId);
    }
    return IndexedDBHelper.count(db, STORE_SCREENSHOTS);
  }

  // ============================================================================
  // Utility Operations
  // ============================================================================

  /**
   * データベース接続を閉じる (リセット用)。接続を失った状態と再オープン中の試みも片付ける。
   * 自分で閉じるので、再オープンもリスナーの通知も起こさない。
   */
  close(): void {
    const db = this.db;
    if (db) {
      this.detachConnectionHandlers(db);
      db.close();
      console.log('[SessionStorage] Database closed');
    }
    this.generation += 1;
    this.db = null;
    this.initialized = false;
    this.sessionId = null;
    this.lost = null;
    this.connectionReady = Promise.resolve();
  }

  /**
   * 初期化済みかどうか
   */
  isInitialized(): boolean {
    return this.initialized;
  }
}

// Singleton instance
let sessionStorageServiceInstance: SessionStorageService | null = null;

/**
 * SessionStorageServiceのシングルトンインスタンスを取得
 */
export function getSessionStorageService(): SessionStorageService {
  if (!sessionStorageServiceInstance) {
    sessionStorageServiceInstance = new SessionStorageService();
  }
  return sessionStorageServiceInstance;
}

/**
 * SessionStorageServiceを初期化してシングルトンインスタンスを返す
 */
export async function initSessionStorageService(): Promise<SessionStorageService> {
  const service = getSessionStorageService();
  if (!service.isInitialized()) {
    await service.initialize();
  }
  return service;
}
