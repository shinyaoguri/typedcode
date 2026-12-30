import { expect, type Page, test } from '@playwright/test';
import { EditorApp, installTermsAccepted } from './helpers/app.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * URL のクエリ `language` で、新しいファイルの言語を決める (#1620)。値の読み方と、試験・作業スペースで読まないことは
 * ユニットテスト (editor の config/__tests__/defaultLanguage.test.ts) が見る。
 */

const tabNames = (page: Page) =>
  page.locator('#editor-tabs [data-tab-id]').evaluateAll((els) => els.map((el) => el.getAttribute('data-filename')));

async function open(page: Page, path: string): Promise<EditorApp> {
  const app = new EditorApp(page);
  await page.goto(path);
  await app.waitReady();
  await expect.poll(() => app.appState()).toBe('ready');
  return app;
}

test('?language=python で開くと、最初のタブも「+」のタブも Python で始まり、証明が検証に通る', async ({ page }) => {
  const app = await open(page, '/?language=python');
  await expect.poll(() => tabNames(page)).toEqual(['Untitled-1.py']);
  await expect(page.locator('#language-selector')).toHaveValue('python');
  await expect(page.locator('#block-notification')).not.toHaveAttribute('data-notice', 'default-language-unavailable');

  await app.typeCode('a = 1');
  await app.addTab();
  await expect.poll(() => tabNames(page)).toEqual(['Untitled-1.py', 'Untitled-2.py']);
  await app.typeCode('b = 2');
  await app.waitForSynced();
  await app.expectConsistent();

  const result = runVerifyCli(await app.exportAllTabs(), ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
});

test('前からあるタブの言語は変えず、次に作るタブだけが URL の言語になる', async ({ page }) => {
  const app = await open(page, '/');
  await app.typeCode('int a;');
  await app.waitForSynced();

  await open(page, '/?language=python');
  await expect.poll(() => tabNames(page)).toEqual(['Untitled-1.c']);
  await expect(page.locator('#language-selector')).toHaveValue('c');

  await app.addTab();
  await expect.poll(() => tabNames(page)).toEqual(['Untitled-1.c', 'Untitled-2.py']);
  await app.expectConsistent();
});

test('ウェルカム画面の「新規ファイル」も URL の言語になる', async ({ page }) => {
  const app = new EditorApp(page);
  await installTermsAccepted(page);
  await page.goto('/assignment?language=py');
  await page.locator('#welcome-new-file').click();
  await expect.poll(() => tabNames(page)).toEqual(['Untitled-1.py']);
  await app.expectConsistent();
});

test('使えない値なら C で始め、そのことを知らせる', async ({ page }) => {
  await open(page, '/?language=pyhton');
  await expect.poll(() => tabNames(page)).toEqual(['Untitled-1.c']);
  await expect(page.locator('#block-notification')).toHaveAttribute('data-notice', 'default-language-unavailable');
});
