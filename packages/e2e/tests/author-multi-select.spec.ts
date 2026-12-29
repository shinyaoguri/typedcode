import { expect, type Page, test } from '@playwright/test';
import { dialog, explorerItem, listFolderFiles, openAuthorFolder, readFolderFile } from './helpers/author.js';

/**
 * エクスプローラーで複数の行を選び、まとめて削除・移動・複製する (#1578)。
 *
 * 選び方の細かい規則は packages/app-ui の fileTree.test.ts、名前の重なり・フォルダと中のファイルを両方選んだときは
 * packages/author の folderOperations.test.ts が持つ。
 */

const FOLDER = 'e2e-1578';
const PROBLEM = '1回/最大値.problem.yaml';
const FILES: Record<string, string> = {
  [PROBLEM]: 'format: tc-problem/1\nid: 最大値\ntitle: 最大値\nstatement: 最大値.md\n',
  '1回/最大値.md': '# 最大値\n',
  '1回/図.txt': '図\n',
  '2回/メモ.txt': 'memo\n',
  'a.txt': 'a\n',
  'b.txt': 'b\n',
  'c.txt': 'c\n',
  '中間.exam.yaml': `format: tc-exam/1\nexamId: m\nkind: exam\nlanguages: [c]\nproblems: [${PROBLEM}]\n`,
};

const selected = (page: Page) =>
  page
    .locator('#author-explorer [aria-selected="true"]')
    .evaluateAll((rows) => rows.map((row) => (row as HTMLElement).dataset.explorerPath));
const files = (page: Page) => listFolderFiles(page, FOLDER);
const ALL = Object.keys(FILES).sort();

test('/author: Ctrl+クリックで選んだ 3 つを Delete で消すと確認は 1 度で、「元に戻す」1 度で戻る', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await explorerItem(page, 'a.txt').click();
  await explorerItem(page, 'c.txt').click({ modifiers: ['Control'] });
  await explorerItem(page, PROBLEM, 'problem').click({ modifiers: ['Control'] });
  await expect.poll(() => selected(page)).toEqual([PROBLEM, 'a.txt', 'c.txt']);

  await page.keyboard.press('Delete');
  await expect(dialog(page, 'delete-files').locator('li[data-path]')).toHaveCount(4);
  await dialog(page, 'delete-files').locator('[data-action="delete"]').click();
  await expect
    .poll(async () => (await files(page)).sort())
    .toEqual(['1回/図.txt', '2回/メモ.txt', 'b.txt', '中間.exam.yaml']);
  await page.locator('#author-notice [data-action="undo"]').click();
  await expect.poll(async () => (await files(page)).sort()).toEqual(ALL);
});

test('/author: Shift で選んだ範囲をドラッグすると全部が動いて参照も直り、Ctrl+Z 1 度で戻る', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await explorerItem(page, '1回/図.txt').click();
  await explorerItem(page, '1回/最大値.md').click({ modifiers: ['Shift'] });
  await expect.poll(() => selected(page)).toEqual(['1回/図.txt', PROBLEM, '1回/最大値.md']);
  await explorerItem(page, '1回/図.txt').dragTo(explorerItem(page, '2回', 'folder'));
  await expect
    .poll(async () => (await files(page)).filter((path) => path.startsWith('2回/')).sort())
    .toEqual(['2回/メモ.txt', '2回/図.txt', '2回/最大値.md', '2回/最大値.problem.yaml'].sort());
  expect(await readFolderFile(page, FOLDER, '中間.exam.yaml')).toContain('problems: [2回/最大値.problem.yaml]');

  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await files(page)).sort()).toEqual(ALL);
  expect(await readFolderFile(page, FOLDER, '中間.exam.yaml')).toBe(FILES['中間.exam.yaml']);
});

test('/author: 選んだ行のメニューはまとめて効く項目だけで、コピーして別のフォルダに貼り付けられる', async ({
  page,
}) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await explorerItem(page, 'a.txt').focus();
  await page.keyboard.press('Shift+ArrowDown');
  await expect.poll(() => selected(page)).toEqual(['a.txt', 'b.txt']);

  const menu = page.locator('[data-menu="explorer"]');
  await explorerItem(page, 'a.txt').click({ button: 'right' });
  expect(await menu.locator('[data-action]').evaluateAll((items) => items.map((item) => item.dataset.action))).toEqual([
    'cut',
    'copy',
    'delete',
  ]);
  await menu.locator('[data-action="copy"]').click();
  await explorerItem(page, '2回', 'folder').click({ button: 'right' });
  await menu.locator('[data-action="paste"]').click();
  await expect.poll(async () => (await files(page)).sort()).toEqual([...ALL, '2回/a.txt', '2回/b.txt'].sort());

  // 選んでいない行の右クリックは、その行だけに効く
  await explorerItem(page, 'c.txt').click({ button: 'right' });
  await expect(menu.locator('[data-action="rename"]')).toBeVisible();
  await page.keyboard.press('Escape');
  // Escape で 1 行に戻る
  await explorerItem(page, 'a.txt').focus();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Escape');
  await expect.poll(() => selected(page)).toEqual([]);
});
