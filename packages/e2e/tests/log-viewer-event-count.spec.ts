import { expect, test } from '@playwright/test';
import { EditorApp } from './helpers/app.js';

/**
 * ステータスバーのイベント数 (`#event-count-item`) を押すと、UI の言語によらず操作ログ (`#log-viewer`) が開くこと (#1334)。
 *
 * 欄を英語の `title` で探していて、起動時に訳される ja の画面でだけ見つからず、押しても開かなかった。
 * ja の UI になっていることは `<html lang>` で見る (翻訳テキストは読まない)。
 */
for (const { locale, lang } of [
  { locale: 'ja-JP', lang: 'ja' },
  { locale: 'en-US', lang: 'en' },
]) {
  test.describe(locale, () => {
    test.use({ locale });

    test(`${lang} の画面でイベント数を押すと操作ログが開く (#1334)`, async ({ page }) => {
      const app = new EditorApp(page);
      await app.openCasualFresh();
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      const logViewer = page.locator('#log-viewer');
      await expect(logViewer).toHaveAttribute('data-open', 'false');

      await page.locator('#event-count-item').click();

      await expect(logViewer).toHaveAttribute('data-open', 'true');
      await expect(logViewer).toHaveClass(/(^|\s)visible(\s|$)/);
    });
  });
}
