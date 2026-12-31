/**
 * 閉じたタブ (#317) のモード別の扱いと、エクスプローラーの「削除したファイル」(`#closed-tabs-btn`。#1513) の配線。
 *
 * exam 以外では、ファイルを削除する・テンプレートを取り込む・復旧ダイアログで「新規」→「前のファイルを残す」を選ぶと、
 * タブは IndexedDB に閉じたタブ (`archived`) として残る。タブを閉じるだけでは入らない (ファイルは残る。ADR-1311)。この一覧から今のセッションへ開き直せる
 * (前のセッションのタブも)。消えるのは「完全に削除する」とリセットのときだけ。exam は従来どおり削除し、
 * ボタンも出さない。
 */

import type { AppContext } from '../core/AppContext.js';
import type { EditorMode } from '../core/mode.js';
import { t } from '../i18n/index.js';
import type { ArchivedTabSummary } from '../services/SessionStorageService.js';
import { showClosedTabsDialog } from '../ui/dialogs/ClosedTabsDialog.js';
import type { ClosedTabPolicy, TabState } from '../ui/tabs/TabManager.js';
import { hideWelcomeScreen } from './WelcomeScreenHandler.js';

/** 閉じたタブの IndexedDB の行を残すか消すか。exam だけ消す (#317 の D4) */
export function closedTabPolicyFor(mode: EditorMode): ClosedTabPolicy {
  return mode === 'exam' ? 'delete' : 'archive';
}

/**
 * ファイルが 1 つも無くなったときに、そのセッションのスクリーンショットを消すか。exam 以外は消さない (#317。利用者の
 * 明示の操作なしに記録を消さない)。exam はタブロックで閉じられないが、扱いは従来どおり消す側に残す
 */
export function shouldClearScreenshotsWhenAllTabsClosed(mode: EditorMode): boolean {
  return mode === 'exam';
}

export interface ClosedTabsButtonDeps {
  notify: (message: string) => void;
  /** 開き直したタブの記録と表示を整える (SEB の記録・ログビューアの初期化・復元で証明と食い違った編集の通知) */
  afterReopen: (tab: TabState) => void;
}

/**
 * エクスプローラーの「削除したファイル」を配線する。exam ではボタンを DOM から取り除く (exam は閉じたタブを残さない)。
 */
export function setupClosedTabsButton(ctx: AppContext, deps: ClosedTabsButtonDeps): void {
  const button = document.getElementById('closed-tabs-btn');
  if (!button) return;
  if (closedTabPolicyFor(ctx.mode) !== 'archive') {
    button.remove();
    return;
  }

  button.addEventListener('click', async () => {
    const tabManager = ctx.tabManager;
    if (!tabManager) return;

    let tabs: ArchivedTabSummary[];
    try {
      tabs = await tabManager.listArchivedTabs();
    } catch (e) {
      console.error('[ClosedTabs] Could not list closed tabs:', e);
      deps.notify(t('closedTabs.loadFailed'));
      return;
    }

    await showClosedTabsDialog(tabs, {
      notify: deps.notify,
      reopen: async (tabId) => {
        const tab = await tabManager.reopenArchivedTab(tabId);
        if (!tab) return false;
        // タブ 0 本のウェルカム画面から開き直したときは、エディタに戻してキャプチャを再開する
        hideWelcomeScreen(ctx);
        ctx.trackers.screenshot?.setCaptureEnabled(true);
        ctx.tabUIController?.updateUI();
        deps.afterReopen(tab);
        return true;
      },
    });
  });
}
