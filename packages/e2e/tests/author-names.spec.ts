import { expect, type Page, test } from '@playwright/test';
import { dialog, editorGroup, explorerItem, openAuthorFolder, readFolderFile, TWO_PROBLEMS } from './helpers/author.js';

/**
 * 新しく付ける名前の検査 (#1511): だめな名前は何も作らず、ダイアログを開いたまま、入力欄の下に理由を出す。
 *
 * どの名前を断るかの細かい規則は packages/author の paths.test.ts・authorWorkspace.test.ts が持つ。
 */

const FOLDER = 'e2e-1511';

const nameField = (page: Page, name: string) => dialog(page, name).locator('[data-field="name"]');
const dialogError = (page: Page, name: string) => dialog(page, name).locator('[data-dialog-error]');
const ok = (page: Page, name: string) => dialog(page, name).locator('[data-action="ok"]').click();
const newProblem = (page: Page) => page.locator('#author-explorer [data-action="new-problem"]').click();

test('/author: 使えない名前・既にある名前では何も作らず、入力を残して理由を出し、そのまま直して作れる', async ({
  page,
}) => {
  await openAuthorFolder(page, FOLDER, TWO_PROBLEMS);
  await newProblem(page);

  for (const name of ['', '   ', 'a:b', '../x', 'CON', 'p1']) {
    await nameField(page, 'new-problem').fill(name);
    await ok(page, 'new-problem');
    await expect(dialogError(page, 'new-problem'), name).not.toBeEmpty();
    await expect(nameField(page, 'new-problem'), name).toHaveValue(name);
    await expect(nameField(page, 'new-problem'), name).toBeFocused();
  }
  expect(await readFolderFile(page, FOLDER, 'a:b.md')).toBeNull();
  // 画面の右上には出さない
  await expect(page.locator('#author-notice')).toBeHidden();

  // 打っている間に理由が変わり、使える名前になれば消える
  await nameField(page, 'new-problem').fill('a?');
  await expect(dialogError(page, 'new-problem')).toContainText('?');
  await nameField(page, 'new-problem').fill('p3.md');
  await expect(dialogError(page, 'new-problem')).toBeHidden();
  await page.keyboard.press('Enter');

  // 末尾の .md は除く
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'p3.md');
  await expect(explorerItem(page, 'p3.problem.yaml', 'problem')).toBeVisible();
  expect(await readFolderFile(page, FOLDER, 'p3.md.md')).toBeNull();
});

test('/author: 試験と要素の名前も同じように確かめる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, TWO_PROBLEMS);
  await page.locator('#author-explorer [data-action="new-exam"]').click();
  await nameField(page, 'new-exam').fill('a:b');
  await ok(page, 'new-exam');
  await expect(dialogError(page, 'new-exam')).toContainText(':');
  await dialog(page, 'new-exam').locator('[data-action="cancel"]').click();

  await explorerItem(page, 'p1.problem.yaml').hover();
  await page.locator('[data-action="add-part"][data-problem-path="p1.problem.yaml"]').click();
  await dialog(page, 'add-part').locator('[data-field="role"]').selectOption('hint');
  await nameField(page, 'add-part').fill('p2.md');
  await ok(page, 'add-part');
  await expect(dialogError(page, 'add-part')).toContainText('p2.md');
  await nameField(page, 'add-part').fill('p1-ヒント.md');
  await ok(page, 'add-part');
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'p1-ヒント.md');
});

test('/author: 日本語の変換を確定する Enter では、ダイアログを決めない', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, TWO_PROBLEMS);
  await newProblem(page);
  await nameField(page, 'new-problem').fill('合計');
  await nameField(page, 'new-problem').evaluate((input) =>
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true }))
  );
  await expect(dialog(page, 'new-problem')).toBeVisible();
  await expect(explorerItem(page, '合計.problem.yaml', 'problem')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(dialog(page, 'new-problem')).toHaveCount(0);
  await expect(explorerItem(page, '合計.problem.yaml', 'problem')).toBeVisible();
});

test('/author: 前の操作の失敗の知らせは、次の操作が済むと消える', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, {
    ...TWO_PROBLEMS,
    'broken.problem.yaml': 'format: tc-problem/1\nid: b\nstatement: CON.md\n',
  });
  await explorerItem(page, 'CON.md').click({ button: 'right' });
  await page.locator('[data-menu="explorer"] [data-action="create-missing"]').click();
  await expect(page.locator('#author-notice')).toHaveAttribute('data-notice', 'op-failed');

  await newProblem(page);
  await nameField(page, 'new-problem').fill('p3');
  await ok(page, 'new-problem');
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'p3.md');
  await expect(page.locator('#author-notice')).toBeHidden();
});
