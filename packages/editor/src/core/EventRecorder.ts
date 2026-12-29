/**
 * EventRecorder - 中央イベント記録システム
 * 各種トラッカーからのイベントを受け取り、TypingProofに記録
 *
 * チェーンに確定したイベントの IndexedDB への append はここでは行わない。TypingProof の確定の通知を受ける
 * `CommittedEventAppender` (TabManager が全タブに配線する) が、記録の入口によらず確定順に append する (#877)。
 */

import type { EventType, RecordEventInput, RecordEventResult } from '@typedcode/shared';
import type { TabManager, TabState } from '../ui/tabs/TabManager.js';
import type { LogViewer } from '../ui/components/LogViewer.js';
import { t } from '../i18n/index.js';
import { EventPersistence } from './EventPersistence.js';
import { eventForSpec } from './eventForSpec.js';
import { hasTermsAcceptance } from './termsAcceptance.js';
import { LEGACY_PROOF_SPEC, TYPING_PROOF_V2_SPEC } from '../config/proofSpec.js';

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
  /**
   * いまの環境を確かめて `environmentProbe` を作る (#1143)。後から作った typing-proof@2 のタブには、起動時に確かめた
   * 値を流し直さず、これで確かめ直した値を記録する。無ければ起動時の値を流し直す
   */
  probeEnvironment?: () => RecordEventInput;
}

export class EventRecorder {
  private tabManager: TabManager;
  private getLogViewer: () => LogViewer | null;
  private onStatusUpdate: (() => void) | null;
  private onError: ((message: string) => void) | null;
  private getTermsAcceptedEvent: (() => RecordEventInput | null) | null;
  private probeEnvironment: (() => RecordEventInput) | null;
  private enabled = true;
  private initialized = false;
  private persistence: EventPersistence;
  /** スナップショット型ごとの最新イベント (#405)。タブが 0 件のときも保持する */
  private sessionSnapshot = new Map<EventType, RecordEventInput>();
  /**
   * 記録の入口が走らせた「PoSW の確定 → LogViewer への反映」の完了待ち (#342)。tabId ごとに、
   * 終わっていない分だけを持つ。タブを閉じるとき、これが空になってから後始末へ進む。
   * IndexedDB への append の完了待ちは CommittedEventAppender が持つ (#877)
   */
  private inFlightByTab = new Map<string, Set<Promise<void>>>();

  constructor(options: EventRecorderOptions) {
    this.tabManager = options.tabManager;
    this.getLogViewer = options.getLogViewer;
    this.onStatusUpdate = options.onStatusUpdate ?? null;
    this.onError = options.onError ?? null;
    this.getTermsAcceptedEvent = options.getTermsAcceptedEvent ?? null;
    this.probeEnvironment = options.probeEnvironment ?? null;
    this.persistence = new EventPersistence();
  }

  /**
   * イベント記録を有効化/無効化
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  /** いまイベントを記録するか。偽の間に頼まれた記録は捨てられる */
  get isRecording(): boolean {
    return this.enabled && this.initialized;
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
      .then((result) => {
        // 記録に失敗してチェーンに載らなかったイベントは UI に流さない (#284。確定の通知も来ないので append もされない)
        if (!result.recorded) {
          console.warn('[EventRecorder] Event was not recorded (dropped); skipping LogViewer');
          return;
        }

        const recordedEvent = activeProof.events[result.index];

        // ログビューアに追加（非同期）
        // IndexedDB への append は確定の通知で始まっている (CommittedEventAppender。#877)
        const logViewer = this.getLogViewer();
        if (logViewer?.isVisible && recordedEvent) {
          logViewer.addLogEntry(recordedEvent, result.index);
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
   * タブの言語の変更を `languageSet` として記録する (#935。legacy のタブでは何もしない = legacy に `languageSet` は無い)。
   * 呼び出し側 (言語セレクタ) は、許可言語の guard (`TabManager.setTabLanguage`) を通って言語が変わった後に呼ぶ。
   * 打鍵と同じ `EventRecorder` を通す: 打鍵と同じ recordQueue に積まれ、直後の打鍵より先にチェーンへ載る
   * (IndexedDB へは確定の通知で確定順に append される = 不変条件 5)。
   * 同じ言語への切り替えでは呼ばないこと (履歴に同じ言語が重なる)
   */
  recordLanguageSet(tabId: string, language: string): void {
    const tab = this.tabManager.getTab(tabId);
    if (!tab || tab.typingProof.spec === LEGACY_PROOF_SPEC) return;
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
   * アクティブタブに contentSnapshot を記録する (#873)。ProofStatusDisplay が 100 イベントごとに呼ぶ。
   * 以前は proof へ直接記録して IndexedDB への append を TabManager のデバウンス保存に任せていたため、
   * PoSW の処理待ちが続く間に読み直すと events にスナップショットの分だけ sequence の飛びが残った。
   * いまは確定の通知 (CommittedEventAppender。#877) が他のイベントと同じく確定順に append する。
   * `enabled` は見ない (直接記録していた従来どおり、スナップショットの記録の有無は変えない)。
   */
  recordContentSnapshot(content: string): Promise<RecordEventResult> {
    const tab = this.tabManager.getActiveTab();
    if (!tab) return Promise.reject(new Error('No active proof'));

    const recordPromise = tab.typingProof.recordContentSnapshot(content);
    const settled = recordPromise.then(
      () => {},
      () => {
        // 記録の失敗は呼び出し側 (ProofStatusDisplay) が recordPromise で受けてログに出す
      }
    );
    // タブを閉じるとき、この確定も待つ (#342)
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
   * そのタブについて記録の入口が走らせた記録 (PoSW の確定と LogViewer への反映) がすべて終わるまで待つ (#342)。
   * TabManager がタブを閉じるとき、行の後始末と PoSW Worker の終了の前に呼ぶ (main.ts が `setTabSettleBarrier`
   * で注入)。IndexedDB への append はここでは待たない (TabManager が CommittedEventAppender を別に待つ。#877)。
   * 待っている間に始まった記録も待つ。失敗した記録も「終わった」ものとして数える (reject しない)。
   */
  async whenTabSettled(tabId: string): Promise<void> {
    for (;;) {
      const inFlight = this.inFlightByTab.get(tabId);
      if (!inFlight || inFlight.size === 0) return;
      await Promise.all([...inFlight]);
    }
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
   * typing-proof@2 のタブだけに記録する (#1143)。typing-proof@2 で足したイベント (撮影の失敗) と、起動の後の環境の
   * 確認に使う。どちらもほかの仕様のタブには記録しない (legacy の記録を変えない)。後から作ったタブへ流し直さない
   */
  recordToV2Tabs(event: RecordEventInput): Promise<void> {
    if (!this.enabled || !this.initialized) return Promise.resolve();
    const targets = this.tabManager.getAllTabs().filter((tab) => tab.typingProof.spec === TYPING_PROOF_V2_SPEC);
    if (targets.length === 0) return Promise.resolve();
    return Promise.all(targets.map((tab) => this.recordToTab(tab, event))).then(() => {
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
    // termsAccepted は localStorage の同意から作る。同じ版が既に載っているタブには重ねない
    const termsEvent = this.getTermsAcceptedEvent?.() ?? null;
    if (termsEvent && !hasTermsAcceptance(tab.typingProof.events, termsEvent)) {
      events.push(termsEvent);
    }
    const remeasure = tab.typingProof.spec === TYPING_PROOF_V2_SPEC ? this.probeEnvironment : null;
    for (const type of SESSION_SNAPSHOT_EVENT_TYPES) {
      const snapshot = this.sessionSnapshot.get(type);
      if (type === 'environmentProbe' && remeasure) events.push(remeasure());
      else if (snapshot) events.push(snapshot);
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
   * 利用規約に起動後に同意したとき (練習の通知 = #644)、いま開いている全タブのうち、同じ版の
   * termsAccepted がまだ無いタブにだけ記録する。同意の後に作るタブは recordSessionSnapshotTo が載せるので、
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
      .filter((tab) => !hasTermsAcceptance(tab.typingProof.events, termsEvent));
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
    const recordPromise = tab.typingProof.recordEvent(eventForSpec(event, tab.typingProof.spec));

    // 記録開始時にステータスを更新
    this.onStatusUpdate?.();

    const settled = recordPromise
      .then((result) => {
        // 記録に失敗してチェーンに載らなかったイベントは UI に流さない (#284)
        if (!result.recorded) return;

        // IndexedDB への append は確定の通知で、確定順に始まっている (CommittedEventAppender。#471 / #877)
        const recordedEvent = tab.typingProof.events[result.index];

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

  /**
   * リソースを解放
   */
  dispose(): void {
    this.onStatusUpdate = null;
    this.onError = null;
  }
}
