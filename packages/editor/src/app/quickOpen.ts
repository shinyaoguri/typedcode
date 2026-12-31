/**
 * ファイル名で開く (#1636) の配線。入口はタイトルバーの欄と Ctrl/Cmd+P で、一覧は app-ui の `QuickOpen`。
 *
 * 候補は開いているタブと閉じたタブ (開き直せる。#317)。欄は `.workbench` の外にあり、打った文字は記録に入らない。
 */

import { QuickOpen, RecentFiles, wireQuickOpen } from '@typedcode/app-ui/quick-open';
import { t } from '../i18n/index.js';
import type { TabManager } from '../ui/tabs/TabManager.js';
import { tabFullFilename } from '../ui/tabs/TabUIController.js';

/** タブが切り替わったら、返した `touch` にそのタブを知らせる (最近開いた順に並べる) */
export function setupQuickOpen(tabManager: TabManager, focusEditor: () => void): Pick<RecentFiles, 'touch'> {
  const recent = new RecentFiles();
  const label = t('quickOpen.label');
  const quickOpen = new QuickOpen({
    labels: { label, placeholder: t('quickOpen.placeholder'), empty: t('quickOpen.empty') },
    choices: () =>
      recent
        .sort(tabManager.getAllTabs(), (tab) => tab.id, tabManager.getActiveTab()?.id ?? null)
        .map((tab) => ({ path: tabFullFilename(tab), tabId: tab.id })),
    open: ({ tabId }) => void tabManager.switchTab(tabId).then(focusEditor),
  });
  // 起動の表示が消えるまでは出さない (どのタブを使うかが決まっていない)
  wireQuickOpen(
    quickOpen,
    document.getElementById('quick-open-btn')!,
    label,
    () => document.querySelector('.init-overlay:not(.hidden)') === null
  );
  return recent;
}
