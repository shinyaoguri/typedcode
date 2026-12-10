/**
 * EventPersistence - タブの sessionStorage への保存の窓口
 *
 * IndexedDB へのイベントの append はここでは行わない (TypingProof の確定の通知を受ける
 * `CommittedEventAppender` が確定順に行う。#877)
 */

import type { TabManager } from '../ui/tabs/TabManager.js';

export class EventPersistence {
  /**
   * タブデータをsessionStorageに保存
   */
  saveTabsToSessionStorage(tabManager: TabManager): void {
    tabManager.saveToStorage();
  }
}
