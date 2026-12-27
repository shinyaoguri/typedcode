import { readFileSync } from 'node:fs';
import { expect, type Page, test } from '@playwright/test';
import {
  appendToEditor,
  deleteFolderFileExternally,
  dialog,
  documentState,
  explorerItem,
  openAuthorFolder,
  openExportView,
  openFromExplorer,
  tab,
  TWO_PROBLEMS,
  writeFolderFileExternally,
} from './helpers/author.js';

/**
 * 作問画面の外 (別のエディタ・同期ソフト) での教材フォルダの変更が、画面と書き出した配布物に届く (#1510)。
 *
 * 外での変更は OPFS のファイルへ直接書いて模擬し、ウィンドウに戻ったことは window の focus イベントで模擬する
 * (Playwright のページはフォーカスを失わない)。索引・文書の細かい規則は packages/author の authorWorkspace.test.ts が持つ。
 */

const FOLDER = 'e2e-1510';
const CLASS = '第1回.exam.yaml';
const FILES = {
  ...TWO_PROBLEMS,
  [CLASS]:
    'format: tc-exam/2\nexamId: week-1\nkind: class\nlanguages: [c]\nproblems: [p1.problem.yaml]\nclassPolicy: classroom\n',
};

const reload = (page: Page) => page.locator('#author-explorer [data-action="refresh"]').click();
const returnToWindow = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('focus')));

async function exportedStatement(page: Page): Promise<string> {
  await openExportView(page);
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#author-build-btn').click()]);
  const path = test.info().outputPath(download.suggestedFilename());
  await download.saveAs(path);
  const file = JSON.parse(readFileSync(path, 'utf8')) as { bundle: { problems: { statement: string }[] } };
  return file.bundle.problems[0]!.statement;
}

test('/author: 開いている未編集の本文を外で直すと、読み直しでタブに出て、配布物にも直した本文が入る', async ({
  page,
}) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'p1.md', 'statement');
  await writeFolderFileExternally(page, FOLDER, 'p1.md', '# 外で直した本文\n');
  await reload(page);
  await expect(page.locator('#author-groups .view-lines')).toContainText('外で直した本文');
  await expect(tab(page, 'p1.md')).toHaveAttribute('data-dirty', 'false');
  expect(await exportedStatement(page)).toBe('# 外で直した本文\n');
});

test('/author: 読み直さずに書き出しても、開いている本文の外での変更が配布物に入る', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'p1.md', 'statement');
  await writeFolderFileExternally(page, FOLDER, 'p1.md', '# 外で直した本文\n');
  expect(await exportedStatement(page)).toBe('# 外で直した本文\n');
  expect((await documentState(page, 'p1.md'))?.text).toBe('# 外で直した本文\n');
});

test('/author: ほかのアプリから戻ると、一覧と未編集の文書が今のフォルダの内容になり、未保存の編集は残る', async ({
  page,
}) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'p2.md', 'statement');
  await openFromExplorer(page, 'p1.md', 'statement');
  await appendToEditor(page, '手元');
  const mine = (await documentState(page, 'p1.md'))!.text;
  await writeFolderFileExternally(page, FOLDER, 'p1.md', '# theirs-1\n');
  await writeFolderFileExternally(page, FOLDER, 'p2.md', '# theirs-2\n');
  await writeFolderFileExternally(
    page,
    FOLDER,
    'p2.problem.yaml',
    TWO_PROBLEMS['p2.problem.yaml']!.replace('合計', '総和')
  );
  await returnToWindow(page);

  await expect(explorerItem(page, 'p2.problem.yaml')).toContainText('総和');
  await expect.poll(async () => (await documentState(page, 'p2.md'))?.text).toBe('# theirs-2\n');
  expect((await documentState(page, 'p1.md'))?.text).toBe(mine);

  // 未保存だった文書は、保存のときに今までどおり選ばせる
  await page.locator('#author-save-btn').click();
  await expect(dialog(page, 'conflict')).toBeVisible();
});

test('/author: 外で消えたファイルのタブに印が付き、上書きで書き直すと消える', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'p1.md', 'statement');
  await deleteFolderFileExternally(page, FOLDER, 'p1.md');
  await returnToWindow(page);
  await expect(tab(page, 'p1.md')).toHaveAttribute('data-missing', 'true');
  await expect(tab(page, 'p1.md').getByRole('tab')).toHaveAccessibleName(/^p1\.md \S/);
  await expect(explorerItem(page, 'p1.md', 'statement')).toHaveAttribute('data-missing', 'true');

  await page.locator('#author-save-btn').click();
  await dialog(page, 'conflict').locator('[data-action="overwrite"]').click();
  await expect(tab(page, 'p1.md')).not.toHaveAttribute('data-missing', 'true');
  await expect(explorerItem(page, 'p1.md', 'statement')).not.toHaveAttribute('data-missing', 'true');
});
