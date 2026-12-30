import { expect, type Page } from '@playwright/test';
import type { EditorApp } from './app.js';
import { startRun, waitOutcome } from './cExecution.js';
import { ClangDelivery } from './clangDelivery.js';

/** 実行系 (clang) を外部から取らずに C の run を始めさせ、取得の失敗で終わらせる手順。始まったことの記録だけを見る spec が使う */

const CLANG_OVERLAY = '#clang-loading-overlay';

/**
 * clang の bundle の取得を 503 にする (`ClangDelivery`)。C の run は取得の失敗で `error` に終わるが、start は取得の前に
 * 記録される。ページを開く前に呼ぶ
 */
export async function failClangFetch(page: Page): Promise<ClangDelivery> {
  const delivery = await ClangDelivery.start(page);
  delivery.respondWith({ status: 503 });
  return delivery;
}

/**
 * タブ `entry` で実行し、run が clang の取得の失敗で `error` に終わるまで待って、失敗の表示を「編集に戻る」で閉じる。
 * run の番号を返す
 */
export async function runUntilClangFetchFails(app: EditorApp, entry: string): Promise<number> {
  await app.switchToTab(entry);
  const run = await startRun(app.page);
  expect(await waitOutcome(app.page, run, 60_000)).toBe('error');
  await expect(app.page.locator(CLANG_OVERLAY)).toHaveAttribute('data-clang-failure', 'http');
  await app.page.locator(`${CLANG_OVERLAY} [data-action="back"]`).click();
  await expect(app.page.locator(CLANG_OVERLAY)).toBeHidden();
  return run;
}
