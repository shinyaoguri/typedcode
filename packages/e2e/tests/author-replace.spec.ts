import { expect, type Page, test } from '@playwright/test';
import {
  appendToEditor,
  dialog,
  documentState,
  editorGroup,
  openAuthorFolder,
  openFromExplorer,
  readFolderFile,
} from './helpers/author.js';

/**
 * 教材フォルダ全体の検索の条件 (単語単位・正規表現) と置き換え (#1577)。
 *
 * 一致と `$1` などの読み方は packages/author の textSearch.test.ts、書き込みと取り消しの分岐は fileOperations.test.ts が持つ。
 */

const FOLDER = 'e2e-1577';
const FILES: Record<string, string> = {
  'a.c': 'int mx_a = max(1, 2);\nint maximum = mx_a;\n',
  'b.c': 'int mx_b = 0;\n',
  '1回/メモ.md': 'mx_c を使う\n',
};

const search = (page: Page) => page.locator('#author-search');
const action = (page: Page, name: string) => search(page).locator(`[data-action="${name}"]`);
const field = (page: Page, name: 'query' | 'replacement') => search(page).locator(`[data-field="${name}"]`);
const row = (page: Page, path: string, line?: number) =>
  search(page).locator(
    `[data-search-path="${path}"]${line === undefined ? ':not([data-line])' : `[data-line="${line}"]`}`
  );
const contents = async (page: Page) =>
  Object.fromEntries(
    await Promise.all(Object.keys(FILES).map(async (path) => [path, await readFolderFile(page, FOLDER, path)] as const))
  );

async function openReplace(page: Page, query: string, replacement: string): Promise<void> {
  await page.keyboard.press('Control+Shift+h');
  await expect(field(page, 'query')).toBeFocused();
  await field(page, 'query').fill(query);
  await field(page, 'replacement').fill(replacement);
}

test('/author: 単語単位と正規表現で探せて、正しくない正規表現は理由を出す', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await page.keyboard.press('Control+Shift+f');
  await page.keyboard.type('max');
  await expect(search(page)).toHaveAttribute('data-match-count', '2');
  await action(page, 'whole-word').click();
  await expect(search(page)).toHaveAttribute('data-match-count', '1');
  await action(page, 'whole-word').click();

  await action(page, 'regex').click();
  await field(page, 'query').fill('(');
  await expect(search(page)).toHaveAttribute('data-search-state', 'invalid');
  await expect(field(page, 'query')).toHaveAttribute('aria-invalid', 'true');
  await expect(search(page).locator('[role="status"]')).not.toBeEmpty();
  await field(page, 'query').fill('mx_\\w');
  await expect(search(page)).toHaveAttribute('data-match-count', '4');
  await expect(field(page, 'query')).toHaveAttribute('aria-invalid', 'false');
});

test('/author: すべて置き換えると、確かめてから開いていないファイルにも保存し、「元に戻す」で全部戻る', async ({
  page,
}) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'a.c');
  await openReplace(page, 'mx_(\\w+)', 'max_$1');
  await action(page, 'regex').click();
  await expect(search(page)).toHaveAttribute('data-match-count', '4');

  await action(page, 'replace-all').click();
  await dialog(page, 'replace-all').locator('[data-action="cancel"]').click();
  await expect(dialog(page, 'replace-all')).toHaveCount(0);
  expect(await contents(page)).toEqual(FILES);

  await action(page, 'replace-all').click();
  await dialog(page, 'replace-all').locator('[data-action="replace"]').click();
  await expect(search(page)).toHaveAttribute('data-match-count', '0');
  await expect(field(page, 'query')).toBeFocused();
  expect(await contents(page)).toEqual({
    'a.c': 'int max_a = max(1, 2);\nint maximum = max_a;\n',
    'b.c': 'int max_b = 0;\n',
    '1回/メモ.md': 'max_c を使う\n',
  });
  await expect(editorGroup(page).locator('.view-lines')).toContainText('max_a');
  expect((await documentState(page, 'a.c'))?.dirty).toBe(false);

  await page.locator('#author-notice [data-action="undo"]').click();
  await expect(search(page)).toHaveAttribute('data-match-count', '4');
  expect(await contents(page)).toEqual(FILES);
});

test('/author: 1 か所・1 ファイルだけの置き換えは、ほかの一致を変えない', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openReplace(page, 'mx_', 'm_');
  await expect(search(page)).toHaveAttribute('data-match-count', '4');
  await row(page, 'a.c', 2).locator('[data-action="replace"]').click();
  await expect(search(page)).toHaveAttribute('data-match-count', '3');
  await row(page, 'b.c').locator('[data-action="replace-file"]').click();
  await expect(search(page)).toHaveAttribute('data-match-count', '2');
  expect(await contents(page)).toEqual({
    ...FILES,
    'a.c': 'int mx_a = max(1, 2);\nint maximum = m_a;\n',
    'b.c': 'int m_b = 0;\n',
  });
});

test('/author: 未保存の編集があるファイルは、タブの中だけを置き換えて保存しない', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'b.c');
  await appendToEditor(page, '// mx_');
  await openReplace(page, 'mx_', 'm_');
  await expect(search(page)).toHaveAttribute('data-match-count', '5');
  await action(page, 'replace-all').click();
  await dialog(page, 'replace-all').locator('[data-action="replace"]').click();
  await expect(search(page)).toHaveAttribute('data-match-count', '0');
  expect(await documentState(page, 'b.c')).toMatchObject({ text: 'int m_b = 0;\n// m_', dirty: true });
  expect(await contents(page)).toEqual({
    'a.c': 'int m_a = max(1, 2);\nint maximum = m_a;\n',
    'b.c': FILES['b.c'],
    '1回/メモ.md': 'm_c を使う\n',
  });
  // エディタの「元に戻す」でも戻り、置き換える前の編集は残る
  await editorGroup(page).locator('.view-lines').click();
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await documentState(page, 'b.c'))?.text).toBe('int mx_b = 0;\n// mx_');
});
