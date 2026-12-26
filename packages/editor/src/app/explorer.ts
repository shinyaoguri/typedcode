/** エクスプローラー (#1394) の配線。タブの状態から並べるソースを決め、選ばれたタブへ移る */

import { downloadBlobAsFile } from '../export/RescueExporter.js';
import { ExplorerPanel } from '../ui/explorer/ExplorerPanel.js';
import type { SourceEntry } from '../ui/explorer/explorerNodes.js';
import { confirmDeleteFile } from '../ui/dialogs/DeleteFileDialog.js';
import type { TabManager } from '../ui/tabs/TabManager.js';
import { tabFullFilename } from '../ui/tabs/TabUIController.js';

/** `canDelete`: ソースを削除できるか (試験では、問題のタブを外せない。ADR-0010) */
export function setupExplorer(
  tabManager: TabManager,
  { basePath, canDelete }: { basePath: string; canDelete: boolean }
): ExplorerPanel | null {
  const sources = (): SourceEntry[] => {
    const activeId = tabManager.getActiveTab()?.id;
    return tabManager.getAllTabs().map((tab) => ({
      tabId: tab.id,
      filename: tabFullFilename(tab),
      language: tab.language,
      open: !tab.closed,
      active: tab.id === activeId,
    }));
  };
  return ExplorerPanel.fromDocument({
    getSources: sources,
    onOpenSource: (tabId) => void tabManager.switchTab(tabId),
    onDeleteSource: canDelete
      ? async (tabId, filename) => {
          if (await confirmDeleteFile(filename)) tabManager.deleteTab(tabId);
        }
      : null,
    download: downloadBlobAsFile,
    basePath,
  });
}
