/**
 * CommittedEventAppender - チェーンに確定したイベントを IndexedDB へ append する唯一の起点 (#877)
 *
 * `TypingProof.setOnEventCommitted` の通知を受け、確定順に `SessionStorageService.appendEvent` を始める。
 * 記録の入口 (EventRecorder の打鍵・全タブ記録、タブの作成時の #0 / examOpened / languageSet、テンプレートの
 * 取り込み、export 前の attestation、利用規約の同意など) によらず、チェーンに載ったイベントはここを通る
 * (editor の不変条件 5)。入口ごとに append を呼ぶ規律に頼らないので、proof へ直接記録する経路を新しく
 * 足しても漏れない。
 *
 * - append は通知の同期区間で始める (await を挟まない)。recordQueue が直列なので通知の順 = 確定順で、
 *   `appendEvent` は呼ばれた順に transaction を作る (`getDb()` の待ち行列) ので、確定順に書かれる。
 * - 失敗はログに出して握る (`EventChainConflictError` は区別する)。取りこぼしは TabManager のデバウンス保存
 *   (`saveToIndexedDB`) が後ろ盾として埋める。同じ `(tabId, eventIndex)` の二重 append は保存層が冪等に扱う。
 * - セッションが未初期化 (起動の途中) なら何もしない。後ろ盾のデバウンス保存が後で書く。
 * - tabId ごとに走っている append を数え、タブを閉じる後始末 (#342) が `whenTabSettled` で待てるようにする。
 *
 * TabManager が持ち、タブの TypingProof を作る・復元する経路がすべて通る `watchProofChanges` で `watch` する。
 */

import type { StoredEvent, TypingProof } from '@typedcode/shared';
import {
  EventChainConflictError,
  getSessionStorageService,
  type SessionStorageService,
} from '../services/SessionStorageService.js';

export class CommittedEventAppender {
  /** tabId ごとの終わっていない append (失敗も「終わった」に数える。reject しない) */
  private inFlightByTab = new Map<string, Set<Promise<void>>>();

  constructor(private readonly getService: () => SessionStorageService = getSessionStorageService) {}

  /** その proof に確定したイベントを、tabId のタブとして append する (既に張った通知は置き換える) */
  watch(tabId: string, typingProof: TypingProof): void {
    typingProof.setOnEventCommitted((event) => this.append(tabId, event));
  }

  /**
   * その proof の確定の通知を外す。以後に確定したイベントは append しない (閉じたタブの後始末 = #342。
   * 外した後に `whenTabSettled` で待てば、それより後に始まる append は無い)
   */
  unwatch(typingProof: TypingProof): void {
    typingProof.setOnEventCommitted(null);
  }

  /**
   * 1 件の append を始める。同期区間で `appendEvent` を呼ぶ (確定順に開始するため)。
   * 返す Promise は reject しない。
   */
  append(tabId: string, event: StoredEvent): Promise<void> {
    const service = this.getService();
    if (!service.isInitialized() || !service.getCurrentSessionId()) {
      return Promise.resolve();
    }
    const appended = service.appendEvent(tabId, event).catch((e: unknown) => {
      if (e instanceof EventChainConflictError) {
        // 二重インスタンスの乖離 (#484 / #237)。保存層が拒否した。read-only 化は InstanceConflictMonitor
        console.error('[CommittedEventAppender] Event rejected: another instance wrote a different chain:', e.message);
        return;
      }
      console.error('[CommittedEventAppender] Failed to append event to IndexedDB:', e);
    });
    this.track(tabId, appended);
    return appended;
  }

  /**
   * そのタブについて始めた append がすべて終わるまで待つ (#342)。待っている間に始まった append も待つ。
   * 失敗した append も「終わった」ものとして数える (reject しない)。
   */
  async whenTabSettled(tabId: string): Promise<void> {
    for (;;) {
      const inFlight = this.inFlightByTab.get(tabId);
      if (!inFlight || inFlight.size === 0) return;
      await Promise.all([...inFlight]);
    }
  }

  private track(tabId: string, settled: Promise<void>): void {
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
}
