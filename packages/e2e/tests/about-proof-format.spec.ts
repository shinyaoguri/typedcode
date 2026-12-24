import { test, expect } from '@playwright/test';
import { REGISTERED_SPEC_IDS } from '@typedcode/shared';
import { EditorApp } from './helpers/app.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * About (バージョン情報) の「証明フォーマット」が、実際に使う仕様を出すこと (#1336)。
 *
 * editor は新しいタブの既定の仕様を 1 つ、検証 Web は検証できる仕様をすべて出す。値は仕様の識別子そのもので翻訳されないので、
 * 行はその値で選ぶ (項目名の文言は読まない)。既定の定数を差し替えたときの追従は editor の
 * `AboutDialog.proofSpec.test.ts` が見る。
 */

test('the editor About shows the spec that new tabs are recorded in', async ({ page }) => {
  await new EditorApp(page).openCasualFresh();
  await page.locator('#settings-btn').click();
  await page.locator('#about-btn').click();
  await expect(page.locator('.about-info-value', { hasText: 'typing-proof@' })).toHaveText('typing-proof@1');
});

test('the verify web About shows every spec that it can verify', async ({ page }) => {
  await new VerifyWebApp(page).open('fast');
  await page.locator('#settings-btn').click();
  await page.locator('#about-btn').click();
  const shown = page.locator('.about-info-value', { hasText: 'typing-proof@' });
  expect((await shown.innerHTML()).split('<br>').map((line) => line.trim())).toEqual([...REGISTERED_SPEC_IDS]);
});
