import { expect, type Page, test } from '@playwright/test';
import {
  appendToEditor,
  dialog,
  documentState,
  editorGroup,
  explorerItem,
  openAuthorFolder,
  openFromExplorer,
  tab,
  TWO_PROBLEMS,
} from './helpers/author.js';

/**
 * タブとキーボードの操作 (#1512): 中クリックで閉じる、ファイル名で開く (Ctrl+P)、教材フォルダ全体の検索 (Ctrl+Shift+F)、
 * サイドバーとパネルの開閉 (Ctrl+B・Ctrl+J)、右に分割 (Ctrl+\)、割り当てたキーがボタンの説明に出ること。
 *
 * 絞り込みの並び・検索の規則・Mac での割り当ては packages/app-ui の fileFilter.test.ts と packages/author の textSearch.test.ts・shortcuts.test.ts
 * が持つ。
 */

const FOLDER = 'e2e-1512';
const FILES: Record<string, string> = {
  ...TWO_PROBLEMS,
  '1回/メモ.md': '# メモ\n\n  次の回に使う Marker です\n',
  'util.h': '#define N 10\n// marker と MARKER\n',
  '図.png': '\0PNG marker',
};

const quick = (page: Page) => page.locator('#quick-open');
const quickItems = (page: Page) => quick(page).locator('[data-quick-path]');
const quickPaths = (page: Page) => quickItems(page).evaluateAll((rows) => rows.map((row) => row.dataset.quickPath));
const search = (page: Page) => page.locator('#author-search');
const searchInput = (page: Page) => search(page).locator('[data-field="query"]');
const workspace = (page: Page) => page.locator('#author-workspace');

test('/author: タブは中クリックで閉じ、未保存なら確かめる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'p1.md');
  await openFromExplorer(page, 'util.h');
  await tab(page, 'p1.md').click({ button: 'middle' });
  await expect(tab(page, 'p1.md')).toHaveCount(0);
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'util.h');

  await appendToEditor(page, '// x');
  await tab(page, 'util.h').click({ button: 'middle' });
  await dialog(page, 'unsaved').locator('[data-action="cancel"]').click();
  await expect(tab(page, 'util.h')).toHaveCount(1);
  await tab(page, 'util.h').click({ button: 'middle' });
  await dialog(page, 'unsaved').locator('[data-action="discard"]').click();
  await expect(tab(page, 'util.h')).toHaveCount(0);
});

test('/author: Ctrl+P で名前の一部を打つと候補が出て、Enter で開いてそのまま打てる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'p1.md');
  await page.keyboard.press('Control+p');
  await page.keyboard.type('utl');
  await expect(quickItems(page)).toHaveCount(1);
  await page.keyboard.press('Enter');
  await expect(quick(page)).toBeHidden();
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'util.h');
  await page.keyboard.type('// y');
  await expect.poll(async () => (await documentState(page, 'util.h'))?.dirty).toBe(true);

  // 開いてすぐ Enter で、1 つ前のファイルに戻る
  await page.keyboard.press('Control+p');
  expect((await quickPaths(page)).slice(0, 2)).toEqual(['p1.md', 'util.h']);
  await page.keyboard.press('Enter');
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'p1.md');

  // 上のバーからも開ける。合うものが無ければ Enter は何もせず、Escape で閉じる
  await page.locator('[data-action="quick-open"]').click();
  await page.keyboard.type('無い名前');
  await expect(quick(page)).toHaveAttribute('data-count', '0');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  await expect(quick(page)).toBeHidden();
  await expect(page.locator('[data-action="quick-open"]')).toBeFocused();
});

test('/author: Ctrl+Shift+F で教材フォルダの文字を探し、結果を押すとその行が開く', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'util.h');
  await page.keyboard.press('Control+Shift+f');
  await expect(searchInput(page)).toBeFocused();
  await page.keyboard.type('marker');
  await expect(search(page)).toHaveAttribute('data-match-count', '3');
  await expect(search(page)).toHaveAttribute('data-file-count', '2');
  await search(page).locator('[data-action="match-case"]').click();
  await expect(search(page)).toHaveAttribute('data-match-count', '1');
  await search(page).locator('[data-action="match-case"]').click();

  await search(page).locator('[data-search-path="1回/メモ.md"][data-line="3"]').click();
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', '1回/メモ.md');
  // 一致した所が選ばれているので、打つと置き換わる。未保存の内容でも探し直す
  await page.keyboard.type('印');
  await expect
    .poll(async () => (await documentState(page, '1回/メモ.md'))?.text)
    .toBe('# メモ\n\n  次の回に使う 印 です\n');
  await expect(search(page)).toHaveAttribute('data-match-count', '2');
});

test('/author: Ctrl+B・Ctrl+J・Ctrl+\\ で、サイドバー・パネルの開閉と右への分割ができる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, 'p1.md');
  await page.keyboard.press('Control+b');
  await expect(workspace(page)).toHaveAttribute('data-side-view', '');
  await page.keyboard.press('Control+b');
  await expect(workspace(page)).toHaveAttribute('data-side-view', 'explorer');

  await page.keyboard.press('Control+j');
  await expect(page.locator('#author-issues-panel [data-finding]').first()).toBeVisible();
  await page.locator('[data-action="toggle-panel"]').click();
  await expect(page.locator('#author-bottom')).toBeHidden();

  await page.keyboard.press('Control+\\');
  await expect(editorGroup(page, 1)).toHaveAttribute('data-active-path', 'p1.md');

  // Ctrl+Shift+E で一覧へ戻る
  await page.keyboard.press('Control+Shift+f');
  await page.keyboard.press('Control+Shift+e');
  await expect(explorerItem(page, 'p1.md')).toBeFocused();
});

test('/author: 割り当てたキーが、ボタンの説明に出る', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  for (const [action, keys] of [
    ['save', 'Ctrl+S'],
    ['save-all', 'Ctrl+Shift+S'],
    ['split', 'Ctrl+\\'],
    ['quick-open', 'Ctrl+P'],
    ['view-explorer', 'Ctrl+Shift+E'],
    ['view-search', 'Ctrl+Shift+F'],
    ['toggle-replace', 'Ctrl+Shift+H'],
    ['toggle-sidebar', 'Ctrl+B'],
    ['toggle-panel', 'Ctrl+J'],
  ]) {
    await expect(page.locator(`[data-action="${action}"][aria-keyshortcuts]`)).toHaveAttribute(
      'title',
      new RegExp(`\\(${keys!.replace(/[+\\]/g, '\\$&')}\\)$`)
    );
  }
});
