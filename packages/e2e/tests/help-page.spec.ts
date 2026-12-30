import { test, expect, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { EXPLORER } from './helpers/explorer.js';
import { loadExamFixture } from './helpers/examFixture.js';
import { openRunFiles, pickRunFiles, textFile } from './helpers/runFiles.js';
import { findTranslationKeyLeaks } from './helpers/uiInvariants.js';

/**
 * 使い方のページ (`/help/`。#1621) と、そこへの入口。
 *
 * - 設定メニューの「使い方」と、エクスプローラーのリンクは新しいタブで開き、エディタのページはそのまま残る
 * - エクスプローラーのリンクは、案内か理由が出ている間だけある
 * - 試験の設定メニューには入口を出さない (SEB の中は seb-mode.spec.ts の `data-page-exit` の検査が見る)
 * - ページはエディタ本体を読まず、表示言語とテーマはエディタで選んだものに従う
 */

const HELP_NOTE = `${EXPLORER} [data-role="help"]`;

/** リンクを押して開いたページを返す */
async function openInNewTab(page: Page, selector: string): Promise<Page> {
  const opening = page.context().waitForEvent('page');
  await page.locator(selector).click();
  const help = await opening;
  await expect(help.locator('main h1')).toBeVisible();
  return help;
}

test('the settings menu opens the help page in a new tab and leaves the editor as it was', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int a;');
  await page.locator('#settings-btn').click();
  const help = await openInNewTab(page, '#help-link');
  expect(new URL(help.url()).pathname).toBe('/help/');
  await expect(help.locator('#app')).toHaveCount(0);
  expect(new URL(page.url()).pathname).not.toBe('/help/');
  expect((await app.snapshot()).tabs).toHaveLength(1);

  // 目次のリンクは、どれも本文の節を指す
  const targets = await help.locator('nav a').evaluateAll((links) => links.map((a) => a.getAttribute('href')));
  expect(targets).toEqual(['#run', '#files', '#save', '#submit']);
  for (const target of targets) await expect(help.locator(`main section${target} h2`)).toBeVisible();
});

test('the explorer links to the section on files only while it has something to say', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await openRunFiles(page);
  await expect(page.locator(HELP_NOTE)).toBeHidden();

  // 断った理由だけが出ているとき
  await pickRunFiles(page, [textFile('main.c', '')]);
  await expect(page.locator(HELP_NOTE)).toBeVisible();
  await pickRunFiles(page, [textFile('input.txt', '1')]);
  await expect(page.locator(`${EXPLORER} [data-explorer-item="input"]`)).toHaveCount(1);

  const help = await openInNewTab(page, `${HELP_NOTE} a`);
  expect(new URL(help.url()).hash).toBe('#files');
  await expect(help.locator('#files h2')).toBeInViewport();

  await page.bringToFront();
  await page.locator(`${EXPLORER} [data-explorer-item="input"] [data-action="remove"]`).click();
  await expect(page.locator(HELP_NOTE)).toBeHidden();
});

test('the exam has no link to the help page', async ({ page }) => {
  const exam = loadExamFixture();
  if (!exam && process.env.CI) throw new Error('exam fixture is missing: run `npm run setup -w @typedcode/e2e`');
  test.skip(!exam, 'exam fixture is missing (npm run setup -w @typedcode/e2e)');
  const app = new EditorApp(page);
  await app.openExam(exam!.packagePath);
  await app.unlockExam(exam!.code);
  await page.locator('#settings-btn').click();
  await expect(page.locator('#about-btn')).toBeVisible();
  await expect(page.locator('#help-link')).toBeHidden();
});

test('the help page follows the language and the theme chosen in the editor', async ({ page }) => {
  for (const [locale, theme, title] of [
    ['ja', 'light', 'TypedCode の使い方'],
    ['en', 'dark', 'Using TypedCode'],
  ] as const) {
    await page.goto('/help/');
    await page.evaluate(
      ([locale, theme]) => {
        localStorage.setItem('typedcode-locale', locale);
        localStorage.setItem('typedcode-theme', theme);
      },
      [locale, theme] as const
    );
    await page.reload();
    await expect(page).toHaveTitle(title);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    expect(await findTranslationKeyLeaks(page)).toEqual([]);
    expect(await page.locator('main').innerText()).not.toMatch(/undefined|\$\{/);
  }
});
