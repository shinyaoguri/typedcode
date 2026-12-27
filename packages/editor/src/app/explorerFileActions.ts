/**
 * エクスプローラーの見出しの、ファイルの操作 (#1513)。VS Code のビューの見出しと同じく、よく使う「新規ファイル」
 * (`#new-file-btn`) だけをボタンで出し、「テンプレート読込」(`#import-template-btn`) と「削除したファイル」
 * (`#closed-tabs-btn`) は「…」(`#explorer-more-btn`) のメニューに入れる。
 *
 * タブを固定するモード (試験) では、どれも使えないので、「…」ごと取り除く。
 */

import type { AppContext } from '../core/AppContext.js';
import { t } from '../i18n/index.js';
import { DropdownMenu } from '../ui/components/DropdownMenu.js';
import { handleTemplateImport } from './AppHelpers.js';
import { type ClosedTabsButtonDeps, setupClosedTabsButton } from './closedTabs.js';
import { createUntitledFile } from './newFile.js';
import { handleWelcomeImportTemplate } from './WelcomeScreenHandler.js';

export function setupExplorerFileActions(ctx: AppContext, deps: ClosedTabsButtonDeps): void {
  const newFileButton = document.getElementById('new-file-btn');
  const moreMenu = document.getElementById('explorer-more-menu');

  if (ctx.capabilities.tabLock) {
    newFileButton?.remove();
    moreMenu?.parentElement?.remove();
    return;
  }

  const dropdown = new DropdownMenu('ExplorerMoreMenu');
  dropdown.initialize({ buttonId: 'explorer-more-btn', dropdownId: 'explorer-more-menu' });
  moreMenu?.addEventListener('click', () => dropdown.close());

  newFileButton?.addEventListener('click', () => createUntitledFile(ctx));
  document.getElementById('import-template-btn')?.addEventListener('click', async () => {
    try {
      // ファイルが 1 つも無い画面からは、その画面を閉じてエディタとキャプチャを戻す
      await (ctx.welcomeScreen ? handleWelcomeImportTemplate(ctx) : handleTemplateImport(ctx));
    } catch (error) {
      console.error('[TemplateImport] Error:', error);
      deps.notify(t('template.error'));
    }
  });

  setupClosedTabsButton(ctx, deps);
}
