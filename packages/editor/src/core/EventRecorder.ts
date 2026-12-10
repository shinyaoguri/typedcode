/**
 * EventRecorder - 中央イベント記録システム
 * 各種トラッカーからのイベントを受け取り、TypingProofに記録
 *
 * イベントはIndexedDBにインクリメンタルに保存され、
 * ブラウザタブを閉じた後も復旧可能
 */

import type { EventType, RecordEventInput, RecordEventResult, StoredEvent } from '@typedcode/shared';
import type { TabManager, TabState } from '../ui/tabs/TabManager.js';
import type { LogViewer } from '../ui/components/LogViewer.js';
import { t } from '../i18n/index.js';
import { EventPersistence } from './EventPersistence.js';

/**
 * セッション全体のスナップショット型 (#405)。recordToAllTabs に来た最新の 1 件を型ごとに保持し、
 * 後から作ったタブに recordSessionSnapshotTo で流し直す。配列の順が流し直しの順で、
 * casual の起動時タブに載る順 (Phase 5 の recordInitial 群 → Phase 5.5 の opt-out) と揃える。
 * 新しい起動時ワンショットを足すときはここに登録する (登録しないと、起動時にタブが無い
 * class / assignment と 2 個目以降のタブの proof から欠落する)。
 */
const SESSION_SNAPSHOT_EVENT_TYPES: readonly EventType[] = [
  'windowResize',
  'networkStatusChange',
  'environmentProbe',
  'screenShareOptOut',
  // 共有中の画面共有 (#978)。class / exam は起動時に共有を始めてからタブを作るので、流し直さないと
  // どの proof にも開始が載らない。停止・opt-out で消す (下の recordToAllTabs)。opt-out とは排他
  'screenShareStart',
];

export interface EventRecorderOptions {
  tabManager: TabManager;
  getLogViewer: () => LogViewer | null;
  onStatusUpdate?: () => void;
  onError?: (message: string) => void;
  /**
   * 利用規約同意の termsAccepted イベントを組み立てる (同意が無ければ null)。
   * recordSessionSnapshotTo が、そのタブにまだ無いときだけ先頭に記録する (#405)。
   */
  getTermsAcceptedEvent?: () => RecordEventInput | null;
}

export class EventRecorder {
  private tabManager: TabManager;
  private getLogViewer: () => LogViewer | null;
  private onStatusUpdate: (() => void) | null;
  private onError: ((message: string) => void) | null;
  private getTermsAcceptedEvent: (() => RecordEventInput | null) | null;
  private enabled = true;
  private initialized = false;
  private persistence: EventPersistence;
  /** スナップショット型ごとの最新イベント (#405)。タブが 0 件のときも保持する */
  private sessionSnapshot = new Map<EventType, RecordEventInput>();
  /**
   * record() が走らせた「PoSW 計算 → IndexedDB への append」の完了待ち (#342)。tabId ごとに、
   * 終わっていない分だけを持つ。タブを閉じるとき、これが空になってから tabs 行を消す
   * (先に消すと、後から append された events 行がどのタブにも属さない孤児として残る)
   */
  private inFlightByTab = new Map<string, Set<Promise<void>>>();

  constructor(options: EventRecorderOptions) {
    this.tabManager = options.tabManager;
    this.getLogViewer = options.getLogViewer;
    this.onStatusUpdate = options.onStatusUpdate ?? null;
    this.onError = options.onError ?? null;
    this.getTermsAcceptedEvent = options.getTermsAcceptedEvent ?? null;
    this.persistence = new EventPersistence();
  }

  /**
   * イベント記録を有効化/無効化
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /**
   * 初期化済みフラグを設定
   */
  setInitialized(initialized: boolean): void {
    this.initialized = initialized;
  }

  /**
   * イベントを記録（fire-and-forget）
   * PoSW計算を待たずに即座に返り、バックグラウンドで処理
   */
  record(event: RecordEventInput): void {
    // 無効化されている場合はスキップ
    if (!this.enabled) {
      return;
    }

    // 初期化完了前のイベント記録をスキップ
    if (!this.initialized) {
      console.debug('[EventRecorder] Skipping event - not initialized');
      return;
    }

    const activeTab = this.tabManager.getActiveTab();
    const activeProof = this.tabManager.getActiveProof();
    if (!activeProof || !activeTab) {
      return;
    }

    // イベント発生時のtabIdをキャプチャ
    // PoSW計算完了後にアクティブタブが変わっている可能性があるため、
    // ここでtabIdを保存しておく（クロージャでキャプチャ）
    const capturedTabId = activeTab.id;

    // recordEventを呼び出し（内部でqueuedEventCount++が同期的に実行される）
    const recordPromise = activeProof.recordEvent(event);

    // 記録開始時にステータスを更新（queuedEventCount増加後なのでプログレスリングが表示される）
    this.onStatusUpdate?.();

    const settled = recordPromise
      .then(async (result) => {
        // 記録に失敗してチェーンに載らなかったイベントは UI / IndexedDB に流さない (#284)
        if (!result.recorded) {
          console.warn('[EventRecorder] Event was not recorded (dropped); skipping LogViewer / IndexedDB');
          return;
        }

        const recordedEvent = activeProof.events[result.index];

        // ログビューアに追加（非同期）
        const logViewer = this.getLogViewer();
        if (logViewer?.isVisible && recordedEvent) {
          logViewer.addLogEntry(recordedEvent, result.index);
        }

        // IndexedDBにイベントをインクリメンタルに保存
        // イベント発生時にキャプチャしたtabIdを使用（現在のアクティブタブではなく）
        if (recordedEvent) {
          await this.persistEvent(capturedTabId, recordedEvent);
        }

        // タブデータを保存（sessionStorage用）
        this.persistence.saveTabsToSessionStorage(this.tabManager);
      })
      .catch((err) => {
        console.error('[EventRecorder] Recording failed:', err);
        // ユーザーに通知（初期化エラーなど重大なエラーの場合）
        if (err instanceof Error && err.message.includes('not initialized')) {
          this.onError?.(t('common.error'));
        }
      })
      .finally(() => {
        // 成功・失敗に関わらずステータスを更新
        this.onStatusUpdate?.();
      });
    this.trackInFlight(capturedTabId, settled);
  }

  /**
   * タブの言語の変更を `languageSet` として記録する (#935。typing-proof@1 のタブだけ。legacy のタブでは何もしない)。
   * 呼び出し側 (言語セレクタ) は、許可言語の guard (`TabManager.setTabLanguage`) を通って言語が変わった後に呼ぶ。
   * 打鍵と同じ `EventRecorder` を通す (不変条件 5): チェーンへの確定順に IndexedDB へ append され、直後の打鍵より先に載る。
   * 同じ言語への切り替えでは呼ばないこと (履歴に同じ言語が重なる)
   */
  recordLanguageSet(tabId: string, language: string): void {
    const tab = this.tabManager.getTab(tabId);
    if (tab?.typingProof.spec !== 'typing-proof@1') return;
    this.recordToTabId(tabId, { type: 'languageSet', data: { language } });
  }

  /**
   * 指定したタブにイベントを記録する（fire-and-forget）(#698)。
   * record() は呼び出し時点のアクティブタブ宛てなので、開始と完了の間に表示中のタブが変わりうる
   * 非同期の処理 (コード実行の start / result) は、開始時に捕まえたタブ ID でこちらを呼ぶ。
   * そのタブがもう無い (閉じられた) ときは記録しない: 別のタブへ付け替えず、閉じたタブの行を
   * IndexedDB に書き戻して復元で生き返らせもしない。
   */
  recordToTabId(tabId: string, event: RecordEventInput): void {
    if (!this.enabled || !this.initialized) {
      return;
    }
    const tab = this.tabManager.getTab(tabId);
    if (!tab) {
      console.debug(`[EventRecorder] Dropping ${event.type} - tab ${tabId} is closed`);
      return;
    }
    void this.recordToTab(tab, event).then(() => {
      this.persistence.saveTabsToSessionStorage(this.tabManager);
    });
  }

  /**
   * アクティブタブに contentSnapshot を記録し、確定したら IndexedDB へ append する (#873)。
   * ProofStatusDisplay が 100 イベントごとに呼ぶ。以前は proof へ直接記録して append せず、保存を
   * TabManager のデバウンス保存 (saveToIndexedDB) に任せていた。PoSW の処理待ちが続く間はデバウンスが
   * 発火しないので、その間に読み直すと、保存済みの events にスナップショットの分だけ sequence の飛びが残った。
   * 他のイベントと同じく「確定の通知順」に append を始める (recordToTab と同じ。#471)。
   * `enabled` は見ない (直接記録していた従来どおり、スナップショットの記録の有無は変えない)。
   */
  recordContentSnapshot(content: string): Promise<RecordEventResult> {
    const tab = this.tabManager.getActiveTab();
    if (!tab) return Promise.reject(new Error('No active proof'));

    const recordPromise = tab.typingProof.recordContentSnapshot(content);
    const settled = recordPromise
      .then(async (result) => {
        if (!result.recorded) return;
        const recordedEvent = tab.typingProof.events[result.index];
        if (recordedEvent) await this.persistEvent(tab.id, recordedEvent);
      })
      .catch(() => {
        // 記録の失敗は呼び出し側 (ProofStatusDisplay) が recordPromise で受けてログに出す
      });
    // タブを閉じるとき、この append も待つ (#342)
    this.trackInFlight(tab.id, settled);
    return recordPromise;
  }

  /** record() の完了待ちを tabId に紐づける。終われば自分で外れる (catch 済みなので reject しない) */
  private trackInFlight(tabId: string, settled: Promise<void>): void {
    let inFlight = this.inFlightByTab.get(tabId);
    if (!inFlight) {
      inFlight = new Set();
      this.inFlightByTab.set(tabId, inFlight);
    }
    inFlight.add(settled);
    void settled.then(() => {
      inFlight.delete(settled);
      if (inFlight.size === 0 && this.inFlightByTab.get(tabId) === inFlight) {
        this.inFlightByTab.delete(tabId);
      }
    });
  }

  /**
   * そのタブについて record() が走らせた記録 (PoSW の確定と IndexedDB への append) がすべて
   * 終わるまで待つ (#342)。TabManager がタブを閉じるとき、tabs 行の削除と PoSW Worker の終了の前に
   * 呼ぶ。待っている間に始まった記録も待つ。失敗した記録も「終わった」ものとして数える (reject しない)。
   */
  async whenTabSettled(tabId: string): Promise<void> {
    for (;;) {
      const inFlight = this.inFlightByTab.get(tabId);
      if (!inFlight || inFlight.size === 0) return;
      await Promise.all([...inFlight]);
    }
  }

  /**
   * スナップショット型のイベントを、以降に作るタブへ流し直さないようにする。記録済みのタブのチェーンは変えない。
   * スクリーンショットを撮らない方針の問題を読み込んだとき (#645)、起動時の画面共有のオプトアウトを
   * 問題のタブに載せないために使う (スクリーンショットの無い入口 `/assignment` と同じ記録にする)。
   */
  forgetSessionSnapshot(type: EventType): void {
    this.sessionSnapshot.delete(type);
  }

  /**
   * 全タブにイベントを記録
   * スクリーンショット関連などセッション全体に関わるイベント用
   * タブが削除されてもイベントが失われないようにする
   * @returns 全タブへの記録が完了したらresolveするPromise
   */
  recordToAllTabs(event: RecordEventInput): Promise<void> {
    console.debug(
      `[EventRecorder] recordToAllTabs called: ${event.type}, enabled=${this.enabled}, initialized=${this.initialized}`
    );

    // 無効化されている場合はスキップ
    if (!this.enabled) {
      console.debug('[EventRecorder] Skipping - not enabled');
      return Promise.resolve();
    }

    // 初期化完了前のイベント記録をスキップ
    if (!this.initialized) {
      console.debug('[EventRecorder] Skipping event - not initialized');
      return Promise.resolve();
    }

    // スナップショット型は、タブ一覧を読むのと同じ同期区間で保持する (#405)。
    // TabManager はタブ登録の直後に同期で recordSessionSnapshotTo を呼ぶので、
    // 同時に作られたタブは「ここで一覧に載る」か「流し直しで受け取る」のどちらか一方になる。
    if (SESSION_SNAPSHOT_EVENT_TYPES.includes(event.type)) {
      this.sessionSnapshot.set(event.type, event);
    }
    // 起動時に opt-out した後でバナーから画面共有を始めたら、opt-out はもう事実ではない。
    // 以降に作るタブへ流し直さない (開始後のタブに「共有しない」と記録してしまう)
    if (event.type === 'screenShareStart') {
      this.sessionSnapshot.delete('screenShareOptOut');
    }
    // 止まった共有・共有なしを選んだ後に作るタブへ、共有の開始を流し直さない (#978)
    if (event.type === 'screenShareStop' || event.type === 'screenShareOptOut') {
      this.sessionSnapshot.delete('screenShareStart');
    }

    const allTabs = this.tabManager.getAllTabs();
    if (allTabs.length === 0) {
      console.debug('[EventRecorder] Skipping - no tabs');
      return Promise.resolve();
    }

    console.debug(`[EventRecorder] Recording ${event.type} to ${allTabs.length} tabs`);

    // 全タブに並列で記録
    const promises = allTabs.map((tab) => this.recordToTab(tab, event));

    // 全タブへの記録が完了してから保存（PoSW計算完了後）
    return Promise.all(promises).then(() => {
      this.persistence.saveTabsToSessionStorage(this.tabManager);
    });
  }

  /**
   * セッションのスナップショットを、後から作ったタブ 1 つにだけ記録する (#405)。
   * 起動時ワンショット (termsAccepted・初期 windowResize / networkStatusChange・environmentProbe・
   * screenShareOptOut) は記録した時点にあるタブにしか載らないため、class / assignment
   * (起動時にタブが無い) や 2 個目以降のタブの proof から欠落していた。
   * TabManager.setOnTabCreated から、タブ登録の直後に同期で呼ばれる前提
   * (recordToAllTabs の記録と二重にも漏れにもならない)。
   * @returns そのタブへの記録が完了したらresolveするPromise
   */
  recordSessionSnapshotTo(tab: TabState): Promise<void> {
    if (!this.enabled || !this.initialized) {
      return Promise.resolve();
    }

    const events: RecordEventInput[] = [];
    // termsAccepted は localStorage の同意から作る。既に載っているタブには重ねない
    const termsEvent = this.getTermsAcceptedEvent?.() ?? null;
    if (termsEvent && !tab.typingProof.events.some((e) => e.type === 'termsAccepted')) {
      events.push(termsEvent);
    }
    for (const type of SESSION_SNAPSHOT_EVENT_TYPES) {
      const snapshot = this.sessionSnapshot.get(type);
      if (snapshot) events.push(snapshot);
    }
    if (events.length === 0) {
      return Promise.resolve();
    }

    console.debug(`[EventRecorder] Replaying session snapshot (${events.length} events) to tab ${tab.id}`);

    // recordEvent は呼んだ順にチェーンへ載るので、同期で順に呼べば順序が保たれる
    const promises = events.map((event) => this.recordToTab(tab, event));

    return Promise.all(promises).then(() => {
      this.persistence.saveTabsToSessionStorage(this.tabManager);
    });
  }

  /**
   * 利用規約に起動後に同意したとき (練習の通知 = #644)、いま開いている全タブのうち termsAccepted が
   * まだ無いタブにだけ記録する。同意の後に作るタブは recordSessionSnapshotTo が載せるので、
   * 同意フラグを書いたのと同じ同期区間で呼べば、どのタブにもちょうど 1 件になる。
   * @returns 全タブへの記録が完了したらresolveするPromise
   */
  recordTermsAcceptedToAllTabs(): Promise<void> {
    if (!this.enabled || !this.initialized) {
      return Promise.resolve();
    }
    const termsEvent = this.getTermsAcceptedEvent?.() ?? null;
    if (!termsEvent) {
      return Promise.resolve();
    }
    const targets = this.tabManager
      .getAllTabs()
      .filter((tab) => !tab.typingProof.events.some((e) => e.type === 'termsAccepted'));
    if (targets.length === 0) {
      return Promise.resolve();
    }
    return Promise.all(targets.map((tab) => this.recordToTab(tab, termsEvent))).then(() => {
      this.persistence.saveTabsToSessionStorage(this.tabManager);
    });
  }

  /**
   * 1 タブにイベントを記録する (recordToAllTabs / recordSessionSnapshotTo / recordToTabId の共通処理)。
   * アクティブタブの場合のみ LogViewer に反映し、失敗はログに出して resolve する。
   */
  private recordToTab(tab: TabState, event: RecordEventInput): Promise<void> {
    const recordPromise = tab.typingProof.recordEvent(event);

    // 記録開始時にステータスを更新
    this.onStatusUpdate?.();

    const settled = recordPromise
      .then(async (result) => {
        // 記録に失敗してチェーンに載らなかったイベントは UI / IndexedDB に流さない (#284)
        if (!result.recorded) return;

        const recordedEvent = tab.typingProof.events[result.index];

        // IndexedDB へ 1 件ずつ append する (#471)。record() と同じ経路に乗せる。
        // append は「確定の通知順」に開始する必要があるので、await より前の同期区間で呼ぶ
        // (デバウンス保存だけに任せると、直後の record() の seq だけが先に入って欠番ができる)
        const appended = recordedEvent ? this.persistEvent(tab.id, recordedEvent) : Promise.resolve();

        // アクティブタブの場合のみログビューアに追加
        const activeTab = this.tabManager.getActiveTab();
        const isActive = activeTab && activeTab.id === tab.id;
        const logViewer = this.getLogViewer();
        const logViewerVisible = logViewer?.isVisible ?? false;

        console.debug(
          `[EventRecorder] recordToTab result: isActive=${isActive}, logViewerVisible=${logViewerVisible}, eventType=${event.type}`
        );

        if (isActive && logViewerVisible && logViewer && recordedEvent) {
          logViewer.addLogEntry(recordedEvent, result.index);
        }

        await appended;
      })
      .catch((err) => {
        console.error(`[EventRecorder] Recording to tab ${tab.id} failed:`, err);
      })
      .finally(() => {
        this.onStatusUpdate?.();
      });
    // タブを閉じるとき、この append も待つ (#342)
    this.trackInFlight(tab.id, settled);
    return settled;
  }

  /** IndexedDB への append。失敗は EventPersistence がログに出すので握って続ける */
  private async persistEvent(tabId: string, event: StoredEvent): Promise<void> {
    try {
      await this.persistence.saveEventToIndexedDB(tabId, event);
    } catch {
      // エラーはEventPersistence内でログ出力済み
    }
  }

  /**
   * リソースを解放
   */
  dispose(): void {
    this.onStatusUpdate = null;
    this.onError = null;
  }
}
