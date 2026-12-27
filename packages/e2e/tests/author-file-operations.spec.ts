import { expect, type Page, test } from '@playwright/test';
import {
  appendToEditor,
  dialog,
  documentState,
  editorGroup,
  examForm,
  explorerItem,
  openAuthorFolder,
  openExamSettings,
  openFromExplorer,
  readFolderFile,
  tab,
  TWO_PROBLEMS,
} from './helpers/author.js';

/**
 * エクスプローラーの行の操作 (#1508): タイトルの変更・ファイルの改名・削除と取り消し・要素の取り外し・参照先の無い行の直し方。
 * どれも、右クリックのメニューとキーボード (F2・Delete・メニューのキー) の両方から行う。
 *
 * 参照の書き換えと、途中で失敗したときの戻し方の細かい規則は packages/author の fileOperations.test.ts が持つ。
 */

const FOLDER = 'e2e-1508';
const EXAM = '中間.exam.yaml';
const FILES: Record<string, string> = {
  ...TWO_PROBLEMS,
  [EXAM]: 'format: tc-exam/1\nexamId: m\nkind: exam\nlanguages: [c]\nproblems: [p1.problem.yaml, p2.problem.yaml]\n',
};

const menu = (page: Page) => page.locator('[data-menu="explorer"]');
const menuItem = (page: Page, action: string) => menu(page).locator(`[data-action="${action}"]`);
const nameInput = (page: Page) => page.locator('[data-inline-edit]');
const notice = (page: Page) => page.locator('#author-notice');
const file = (page: Page, path: string) => readFolderFile(page, FOLDER, path);

test('/author: 問題の行で F2 を押してタイトルを変えると、一覧と title が変わり、id は変わらない', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  const row = explorerItem(page, 'p1.problem.yaml');
  await row.focus();
  await page.keyboard.press('F2');
  await expect(nameInput(page)).toHaveValue('最大値');
  await page.keyboard.type('配列の最大値');
  await page.keyboard.press('Enter');
  await expect(row).toContainText('配列の最大値');
  await expect(row).toBeFocused();
  expect(await file(page, 'p1.problem.yaml')).toBe(
    FILES['p1.problem.yaml']!.replace('title: 最大値', 'title: 配列の最大値')
  );

  // メニューからも。Escape でやめれば変わらない
  await row.click({ button: 'right' });
  await menuItem(page, 'edit-title').click();
  await nameInput(page).fill('やめる');
  await page.keyboard.press('Escape');
  await expect(row).toContainText('配列の最大値');
});

test('/author: 採用済みの問題のファイル名を変えると、試験の参照も付いてくる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openExamSettings(page, EXAM);
  await explorerItem(page, 'p1.problem.yaml').click({ button: 'right' });
  await menuItem(page, 'rename').click();

  // 使えない名前は、入力を残して理由を出す
  await nameInput(page).fill('p2.problem.yaml');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-inline-error]')).toBeVisible();
  await nameInput(page).fill('max');
  await page.keyboard.press('Enter');

  await expect(explorerItem(page, 'max.problem.yaml')).toBeFocused();
  await expect(explorerItem(page, 'p1.problem.yaml')).toHaveCount(0);
  expect(await file(page, EXAM)).toContain('problems: [max.problem.yaml, p2.problem.yaml]');
  await expect(examForm(page).locator('[data-missing="true"]')).toHaveCount(0);
});

test('/author: 未保存のファイルの名前を変えても、編集はタブに残って新しい名前に保存できる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'p1.md', 'statement');
  await appendToEditor(page, '手元');
  const mine = (await documentState(page, 'p1.md'))!.text;
  await explorerItem(page, 'p1.md', 'statement').focus();
  await page.keyboard.press('F2');
  // 拡張子の手前までが選ばれている
  await page.keyboard.type('本文');
  await page.keyboard.press('Enter');
  await expect(tab(page, '本文.md')).toHaveAttribute('data-dirty', 'true');
  await expect(tab(page, 'p1.md')).toHaveCount(0);
  await expect(editorGroup(page, 0)).toHaveAttribute('data-active-path', '本文.md');
  await page.locator('#author-save-btn').click();
  await expect(tab(page, '本文.md')).toHaveAttribute('data-dirty', 'false');
  expect(await file(page, '本文.md')).toBe(mine);
  expect(await file(page, 'p1.md')).toBeNull();
  expect(await file(page, 'p1.problem.yaml')).toContain('statement: 本文.md');
});

test('/author: 問題を削除すると、消えるファイルと使っている試験を確かめてから消し、元に戻せる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'p1.md', 'statement');
  await appendToEditor(page, '手元');
  const row = explorerItem(page, 'p1.problem.yaml');
  await row.focus();
  await page.keyboard.press('Delete');

  const confirm = dialog(page, 'delete-files');
  await expect(confirm.locator('li[data-path]')).toHaveCount(3);
  await expect(confirm.locator('li[data-path="p1.problem.yaml"] [data-used-by]')).toHaveAttribute('data-used-by', EXAM);
  await expect(confirm.locator('li[data-path="p1.md"]')).toHaveAttribute('data-dirty', 'true');
  await confirm.locator('[data-action="cancel"]').click();
  await expect(confirm).toHaveCount(0);
  await expect(row).toBeFocused();
  await expect(tab(page, 'p1.md')).toHaveAttribute('data-dirty', 'true');

  await page.keyboard.press('Delete');
  // 解答例は残す
  await confirm.locator('li[data-path="p1-解答.c"] input').uncheck();
  await confirm.locator('[data-action="delete"]').click();
  await expect(row).toHaveCount(0);
  await expect(tab(page, 'p1.md')).toHaveCount(0);
  await expect(notice(page)).toHaveAttribute('data-notice', 'deleted');
  expect(await file(page, 'p1.problem.yaml')).toBeNull();
  expect(await file(page, 'p1.md')).toBeNull();
  expect(await file(page, 'p1-解答.c')).toBe(FILES['p1-解答.c']);

  await notice(page).locator('[data-action="undo-delete"]').click();
  await expect(row).toBeVisible();
  expect(await file(page, 'p1.problem.yaml')).toBe(FILES['p1.problem.yaml']);
  expect(await file(page, 'p1.md')).toBe(FILES['p1.md']);
});

test('/author: 要素を削除すると参照も外れ、外すだけならファイルが残り、Ctrl+Z で戻る', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  const solution = explorerItem(page, 'p1-解答.c', 'solution');
  await solution.click({ button: 'right' });
  await menuItem(page, 'detach-part').click();
  await expect(solution).toHaveCount(0);
  expect(await file(page, 'p1-解答.c')).toBe(FILES['p1-解答.c']);
  expect(await file(page, 'p1.problem.yaml')).not.toContain('p1-解答.c');

  // 外した後のフォーカスは一覧に残るので、続けて取り消せる
  await page.keyboard.press('ControlOrMeta+z');
  await expect(solution).toBeVisible();
  expect(await file(page, 'p1.problem.yaml')).toBe(FILES['p1.problem.yaml']);

  await solution.focus();
  await page.keyboard.press('Delete');
  await expect(dialog(page, 'delete-files').locator('[data-action="delete"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(solution).toHaveCount(0);
  expect(await file(page, 'p1-解答.c')).toBeNull();
  expect(await file(page, 'p1.problem.yaml')).not.toContain('p1-解答.c');
});

test('/author: 試験はメニューのキーから削除できる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await explorerItem(page, EXAM, 'exam').focus();
  await page.keyboard.press('Shift+F10');
  await expect(menuItem(page, 'open')).toBeFocused();
  await page.keyboard.press('End');
  await expect(menuItem(page, 'delete')).toBeFocused();
  await page.keyboard.press('Enter');
  await dialog(page, 'delete-files').locator('[data-action="delete"]').click();
  await expect(explorerItem(page, EXAM, 'exam')).toHaveCount(0);
  expect(await file(page, EXAM)).toBeNull();
});

test('/author: 参照先の無い行から、ファイルを作る・別のファイルを選ぶ・外すができる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, {
    ...FILES,
    'p2.problem.yaml': `${FILES['p2.problem.yaml']}starter: 初期.c\nhints: [ヒント.md]\nsolutions: [解答.c]\n`,
  });
  const definition = () => file(page, 'p2.problem.yaml');

  // 参照先の無い行は、押すとメニューが出る
  await explorerItem(page, '初期.c', 'starter').click();
  await menuItem(page, 'create-missing').click();
  await expect(editorGroup(page, 0)).toHaveAttribute('data-active-path', '初期.c');
  await expect(explorerItem(page, '初期.c', 'starter')).not.toHaveAttribute('data-missing', 'true');

  await explorerItem(page, '解答.c', 'solution').click();
  await menuItem(page, 'replace-part').click();
  await dialog(page, 'replace-part').locator('[data-field="path"]').selectOption('p1-解答.c');
  await dialog(page, 'replace-part').locator('[data-action="ok"]').click();
  await expect(explorerItem(page, '解答.c', 'solution')).toHaveCount(0);
  expect(await definition()).toContain('solutions: [p1-解答.c]');

  await explorerItem(page, 'ヒント.md', 'hint').focus();
  await page.keyboard.press('Delete');
  await expect(explorerItem(page, 'ヒント.md', 'hint')).toHaveCount(0);
  expect(await definition()).not.toContain('hints');
});
