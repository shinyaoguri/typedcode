import type { Page } from '@playwright/test';

/**
 * テストのブラウザを、人が使うブラウザと同じく自動操作の兆候が無いものにする (`navigator.webdriver` が false)。試験の開始画面の
 * 兆候のお知らせ (#1325) を出したくないときに、ページを開く前に呼ぶ。
 */
export async function hideAutomationSigns(page: Page): Promise<void> {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'webdriver', { configurable: true, get: () => false });
  });
}
