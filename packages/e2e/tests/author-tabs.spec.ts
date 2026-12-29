import { expect, type Page, test } from '@playwright/test';
import {
  appendToEditor,
  dialog,
  editorGroup,
  explorerItem,
  openAuthorFolder,
  openFromExplorer,
  tab,
} from './helpers/author.js';

/**
 * タブの並べ替え・右クリックのメニュー・閉じたタブを開き直す (#1576)。
 *
 * 並びの計算と、閉じたタブの覚え方は packages/author の editorLayout.test.ts、ドラッグの位置の計算は packages/app-ui の
 * tabDragReorder.test.ts が持つ。
 */

const FOLDER = 'e2e-1576';
const NAMES = ['a.txt', 'b.txt', 'c.txt', 'd.txt'];
const FILES = Object.fromEntries(NAMES.map((name) => [name, `${name}\n`]));

const tabPaths = (page: Page, group: 0 | 1 = 0) =>
  page
    .locator(`#author-groups .editor-tab[data-group="${group}"]`)
    .evaluateAll((tabs) => tabs.map((element) => (element as HTMLElement).dataset.path));
const menu = (page: Page) => page.locator('[data-menu="tab"]');
const strip = (page: Page, group: 0 | 1 = 0) => editorGroup(page, group).locator('.editor-tabs');

async function openTabs(page: Page, names = NAMES): Promise<void> {
  await openAuthorFolder(page, FOLDER, FILES);
  for (const name of names) await openFromExplorer(page, name);
}

async function choose(page: Page, path: string, action: string, group: 0 | 1 = 0): Promise<void> {
  await tab(page, path, group).click({ button: 'right' });
  await menu(page).locator(`[data-action="${action}"]`).click();
}

/** 終わりのタブの右の、タブの無い所で右クリックする */
async function chooseInStrip(page: Page, action: string): Promise<void> {
  const { width, height } = (await strip(page).boundingBox())!;
  await strip(page).click({ button: 'right', position: { x: width - 5, y: height / 2 } });
  await menu(page).locator(`[data-action="${action}"]`).click();
}

test('/author: タブをドラッグで並べ替え、分割したもう片方へも動かせる', async ({ page }) => {
  await openTabs(page, ['a.txt', 'b.txt', 'c.txt']);
  await tab(page, 'c.txt').dragTo(tab(page, 'a.txt'), { targetPosition: { x: 5, y: 10 } });
  await expect.poll(() => tabPaths(page)).toEqual(['c.txt', 'a.txt', 'b.txt']);
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'c.txt');

  // 右の群 (c だけ) の c の前へ
  await page.locator('#author-split-btn').click();
  await tab(page, 'a.txt').dragTo(tab(page, 'c.txt', 1), { targetPosition: { x: 5, y: 10 } });
  await expect.poll(() => tabPaths(page)).toEqual(['c.txt', 'b.txt']);
  await expect.poll(() => tabPaths(page, 1)).toEqual(['a.txt', 'c.txt']);
  await expect(editorGroup(page, 1)).toHaveAttribute('data-active-path', 'a.txt');
  await expect(editorGroup(page, 1).locator('.view-lines')).toContainText('a.txt');
  // ドラッグしなければ、押したタブが選ばれる
  await tab(page, 'b.txt').click();
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'b.txt');
});

test('/author: タブの右クリックのメニューで、まとめて閉じる・動かす・エクスプローラーで見せる', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openTabs(page);
  // 右に無ければ出ない
  await tab(page, 'd.txt').click({ button: 'right' });
  await expect(menu(page).locator('[data-action="close-all"]')).toBeVisible();
  await expect(menu(page).locator('[data-action="close-right"], [data-action="move-right"]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await choose(page, 'd.txt', 'move-left');
  await expect.poll(() => tabPaths(page)).toEqual(['a.txt', 'b.txt', 'd.txt', 'c.txt']);
  await choose(page, 'a.txt', 'move-right');
  await expect.poll(() => tabPaths(page)).toEqual(['b.txt', 'a.txt', 'd.txt', 'c.txt']);
  await choose(page, 'd.txt', 'close-right');
  await expect.poll(() => tabPaths(page)).toEqual(['b.txt', 'a.txt', 'd.txt']);

  await choose(page, 'a.txt', 'copy-path');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('a.txt');
  await page.locator('[data-action="view-search"]').click();
  await choose(page, 'a.txt', 'reveal');
  await expect(explorerItem(page, 'a.txt')).toBeFocused();

  // キーボードでも出て、閉じたあとのフォーカスはタブに残る
  await tab(page, 'a.txt').locator('[role="tab"]').click();
  await page.keyboard.press('Shift+F10');
  await menu(page).locator('[data-action="close-others"]').press('Enter');
  await expect.poll(() => tabPaths(page)).toEqual(['a.txt']);
  await expect(tab(page, 'a.txt').locator('[role="tab"]')).toBeFocused();
});

test('/author: まとめて閉じるときの確認は 1 度で、保存済みだけを閉じることもできる', async ({ page }) => {
  await openTabs(page, ['a.txt', 'b.txt', 'c.txt']);
  await appendToEditor(page, 'x');
  await tab(page, 'a.txt').click();
  await appendToEditor(page, 'x');

  await choose(page, 'b.txt', 'close-all');
  await dialog(page, 'unsaved').locator('[data-action="cancel"]').click();
  await expect.poll(() => tabPaths(page)).toEqual(['a.txt', 'b.txt', 'c.txt']);
  await choose(page, 'b.txt', 'close-saved');
  await expect.poll(() => tabPaths(page)).toEqual(['a.txt', 'c.txt']);
  await choose(page, 'a.txt', 'close-all');
  await dialog(page, 'unsaved').locator('[data-action="discard"]').click();
  await expect(dialog(page, 'unsaved')).toHaveCount(0);
  await expect.poll(() => tabPaths(page)).toEqual([]);
});

test('/author: 閉じたタブを、後に閉じた方から元の位置へ開き直せる', async ({ page }) => {
  await openTabs(page);
  for (const name of ['b.txt', 'a.txt', 'd.txt']) await tab(page, name).click({ button: 'middle' });
  // 改名したファイルは新しい名前で戻り、消したファイルは飛ばす
  await explorerItem(page, 'b.txt').focus();
  await page.keyboard.press('F2');
  await page.locator('#author-explorer [data-inline-edit]').fill('z.txt');
  await page.keyboard.press('Enter');
  await explorerItem(page, 'a.txt').focus();
  await page.keyboard.press('Delete');
  await dialog(page, 'delete-files').locator('[data-action="delete"]').click();
  await expect(explorerItem(page, 'a.txt')).toHaveCount(0);

  await chooseInStrip(page, 'reopen-closed');
  await expect(tab(page, 'd.txt')).toHaveCount(1);
  await chooseInStrip(page, 'reopen-closed');
  await expect(tab(page, 'z.txt')).toHaveCount(1);
  await expect.poll(() => tabPaths(page)).toEqual(['c.txt', 'z.txt', 'd.txt']);
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'z.txt');
  // もう無い
  await tab(page, 'c.txt').click({ button: 'right' });
  await expect(menu(page).locator('[data-action="reopen-closed"]')).toHaveCount(0);
});
