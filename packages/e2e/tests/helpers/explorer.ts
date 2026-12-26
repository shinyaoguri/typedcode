import { expect, type Page } from '@playwright/test';

/**
 * エクスプローラー (#1394。左のバーの `#toggle-explorer-btn` で開閉する `#explorer`) の操作。
 * 状態は状態契約 (`data-open` と、行の `data-explorer-item` / `data-tab-id` / `data-filename` / `aria-selected`) で読む。
 */

export const EXPLORER = '#explorer';

export async function openExplorer(page: Page): Promise<void> {
  if ((await page.locator(EXPLORER).getAttribute('data-open')) !== 'true') {
    await page.locator('#toggle-explorer-btn').click();
  }
  await expect(page.locator(EXPLORER)).toBeVisible();
}

/** ソースでない行 (フォルダ・入力ファイル・教材・生成物。#1395) */
export const OTHER_THAN_SOURCES = `${EXPLORER} [data-explorer-item]:not([data-explorer-item="source"])`;

/** ソースの行 */
export const explorerSource = (page: Page, tabId: string) =>
  page.locator(`${EXPLORER} [data-explorer-item="source"][data-tab-id="${tabId}"]`);

export interface ExplorerSource {
  tabId: string | undefined;
  filename: string | undefined;
  selected: boolean;
}

/** 並んでいるソース (上から順) */
export function explorerSources(page: Page): Promise<ExplorerSource[]> {
  return page.locator(`${EXPLORER} [data-explorer-item="source"]`).evaluateAll((rows) =>
    (rows as HTMLElement[]).map((row) => ({
      tabId: row.dataset.tabId,
      filename: row.dataset.filename,
      selected: row.getAttribute('aria-selected') === 'true',
    }))
  );
}
