import { expect, type Page } from '@playwright/test';
import { waitDialogClosed, waitDialogOpen } from './scenario.js';
import type { EditorApp } from './app.js';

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

/** 見出しの操作 (#1513) を押す。`#new-file-btn` はボタンで、`#import-template-btn` と `#closed-tabs-btn` は「…」の中 */
export async function clickExplorerAction(page: Page, buttonId: string): Promise<void> {
  await openExplorer(page);
  const button = page.locator(`${EXPLORER} #${buttonId}`);
  if (!(await button.isVisible())) await page.locator('#explorer-more-btn').click();
  await button.click();
}

/** ソースでない行 (フォルダ・入力ファイル・教材・生成物。#1395) */
export const OTHER_THAN_SOURCES = `${EXPLORER} [data-explorer-item]:not([data-explorer-item="source"])`;

/** ソースの行 */
export const explorerSource = (page: Page, tabId: string) =>
  page.locator(`${EXPLORER} [data-explorer-item="source"][data-tab-id="${tabId}"]`);

export interface ExplorerSource {
  tabId: string | undefined;
  filename: string | undefined;
  /** タブの列にあるか (#1311) */
  open: boolean;
  selected: boolean;
}

/** 並んでいるソース (上から順) */
export function explorerSources(page: Page): Promise<ExplorerSource[]> {
  return page.locator(`${EXPLORER} [data-explorer-item="source"]`).evaluateAll((rows) =>
    (rows as HTMLElement[]).map((row) => ({
      tabId: row.dataset.tabId,
      filename: row.dataset.filename,
      open: row.dataset.open === 'true',
      selected: row.getAttribute('aria-selected') === 'true',
    }))
  );
}

/** 一覧でソースを選び、そのタブが表示されるまで待つ */
export async function openFromExplorer(app: EditorApp, tabId: string): Promise<void> {
  await openExplorer(app.page);
  await explorerSource(app.page, tabId).click();
  await expect(app.page.locator(`#editor-tabs .editor-tab[data-tab-id="${tabId}"]`)).toHaveAttribute(
    'data-active',
    'true'
  );
}

/** 一覧の「削除」を押す (#1311)。確認が開くまで待つ */
export async function requestDeleteFile(app: EditorApp, tabId: string): Promise<void> {
  await openExplorer(app.page);
  await explorerSource(app.page, tabId).hover();
  await explorerSource(app.page, tabId).locator('[data-action="delete"]').click();
  await waitDialogOpen(app, 'delete-file');
}

/** ファイルを一覧から削除する (確認で「削除する」まで) */
export async function deleteFile(app: EditorApp, tabId: string): Promise<void> {
  await requestDeleteFile(app, tabId);
  // 直前に取り消した確認が、消えるアニメーションの間 DOM に残っていることがある
  await app.page.locator('[data-dialog="delete-file"] [data-action="delete"]').last().click();
  await waitDialogClosed(app, 'delete-file');
  await expect(explorerSource(app.page, tabId)).toHaveCount(0);
}
