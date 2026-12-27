import { expect, type Locator, type Page, test } from '@playwright/test';
import { dialog, documentState, editorGroup, openAuthorFolder, readFolderFile, tab } from './helpers/author.js';

/**
 * 教材フォルダのツリー (#1509): 実際のフォルダとファイルが見えること、選んでいるフォルダの中に作ること、ドラッグでの移動と
 * 参照の書き換え、コピーと貼り付け、OS からの取り込み、教材ファイルの追加と取り外し、キーボードでの移動。
 *
 * どのファイルを一緒に動かすか・複製の名前と id の決め方の細かい規則は packages/author の fileOperations.test.ts と
 * copyInto.test.ts が、行の並びは explorerTree.test.ts が、矢印キーと開閉は packages/app-ui の fileTree.test.ts が持つ。
 */

const FOLDER = 'e2e-1509';
const PROBLEM = '1回/最大値.problem.yaml';
const FILES: Record<string, string> = {
  [PROBLEM]:
    'format: tc-problem/1\nid: 最大値\ntitle: 最大値\nstatement: 最大値.md\nstarter: ../util.h\nsolutions: [最大値-解答.c]\n',
  '1回/最大値.md': '# 最大値\n',
  '1回/最大値-解答.c': 'int main(void) { return 0; }\n',
  '2回/メモ.txt': 'memo\n',
  '10回/メモ.txt': 'memo\n',
  'util.h': '#define N 10\n',
  '中間.exam.yaml': `format: tc-exam/1\nexamId: m\nkind: exam\nlanguages: [c]\nproblems: [${PROBLEM}]\n`,
};

const file = (page: Page, path: string) => readFolderFile(page, FOLDER, path);
const nameInput = (page: Page) => page.locator('[data-inline-edit]');
const tool = (page: Page, action: string) => page.locator(`#author-explorer [data-action="${action}"]`).first();
const notice = (page: Page) => page.locator('#author-notice');
/** その場所に出ている行 (問題の下に入れ子になった行を除く) */
const place = (page: Page, path: string) =>
  page.locator(`#author-explorer [data-explorer-path="${path}"]:not([data-owner])`);
const paths = (page: Page) =>
  page.locator('#author-explorer [role="treeitem"]').evaluateAll((rows) => rows.map((r) => r.dataset.explorerPath));

/** OS からのドロップの代役。DataTransfer にファイルを入れて、行の上に落とす */
async function dropFiles(page: Page, target: Locator, files: Record<string, string>): Promise<void> {
  const data = await page.evaluateHandle((entries) => {
    const transfer = new DataTransfer();
    for (const [name, text] of Object.entries(entries)) transfer.items.add(new File([text], name));
    return transfer;
  }, files);
  await target.dispatchEvent('dragover', { dataTransfer: data });
  await target.dispatchEvent('drop', { dataTransfer: data });
}

test('/author: 実際のフォルダと、どの問題も使っていないファイルが見えて開け、問題には足りないものの印が付く', async ({
  page,
}) => {
  await openAuthorFolder(page, FOLDER, FILES);
  expect(await paths(page)).toEqual([
    '1回',
    PROBLEM,
    '1回/最大値.md',
    'util.h',
    '1回/最大値-解答.c',
    '2回',
    '2回/メモ.txt',
    '10回',
    '10回/メモ.txt',
    'util.h',
    '中間.exam.yaml',
  ]);
  await expect(place(page, PROBLEM)).toHaveAttribute('data-gaps', /no-cases/);
  await place(page, '2回/メモ.txt').click();
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', '2回/メモ.txt');

  // 畳んだフォルダの中のファイルのタブに移ると、行が見える所に出る
  await place(page, 'util.h').click();
  await place(page, '2回').click();
  await expect(place(page, '2回/メモ.txt')).toHaveCount(0);
  await tab(page, '2回/メモ.txt').locator('[role="tab"]').click();
  await expect(place(page, '2回/メモ.txt')).toHaveAttribute('aria-selected', 'true');
});

test('/author: 選んでいるフォルダの中に、フォルダ・ファイル・問題・試験を作れる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await place(page, '2回').focus();
  await tool(page, 'new-folder').click();
  await expect(nameInput(page)).toBeFocused();
  await page.keyboard.type('資料');
  await page.keyboard.press('Enter');
  await expect(place(page, '2回/資料')).toBeFocused();

  // 使えない名前と、既にある名前は、その場で断る
  await tool(page, 'new-file').click();
  await nameInput(page).fill('a:b');
  await expect(page.locator('[data-inline-error]')).toContainText(':');
  await nameInput(page).fill('入力.txt');
  await page.keyboard.press('Enter');
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', '2回/資料/入力.txt');
  expect(await file(page, '2回/資料/入力.txt')).toBe('');

  // 問題と試験の名前には、選んでいるフォルダが始めから入っている。メニューからも作れる
  await place(page, '2回').click({ button: 'right' });
  await page.locator('[data-menu="explorer"] [data-action="new-problem"]').click();
  await expect(dialog(page, 'new-problem').locator('[data-field="name"]')).toHaveValue('2回/');
  await page.keyboard.type('合計');
  await page.keyboard.press('Enter');
  await expect(place(page, '2回/合計.problem.yaml')).toBeVisible();
  await place(page, '2回/合計.problem.yaml').focus();
  await tool(page, 'new-exam').click();
  await page.keyboard.type('小テスト');
  await page.keyboard.press('Enter');
  await expect(place(page, '2回/小テスト.exam.yaml')).toBeVisible();
});

test('/author: 問題をドラッグで別のフォルダへ移すと、その問題だけのファイルも動いて参照が付いてきて、Ctrl+Z で戻る', async ({
  page,
}) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await place(page, PROBLEM).dragTo(place(page, '2回'));
  await expect(place(page, '2回/最大値.problem.yaml')).toBeVisible();
  expect(await file(page, '2回/最大値.md')).toBe(FILES['1回/最大値.md']);
  expect(await file(page, PROBLEM)).toBeNull();
  expect(await file(page, '中間.exam.yaml')).toContain('problems: [2回/最大値.problem.yaml]');
  await expect(page.locator('#author-explorer [data-missing]')).toHaveCount(0);

  await place(page, '2回/最大値.problem.yaml').focus();
  await page.keyboard.press('Control+z');
  await expect(place(page, PROBLEM)).toBeVisible();
  expect(await file(page, '中間.exam.yaml')).toBe(FILES['中間.exam.yaml']);

  // ほかの問題が使っているファイルを、根から別のフォルダへ
  await place(page, 'util.h').dragTo(place(page, '10回/メモ.txt'));
  await expect(place(page, '10回/util.h')).toBeVisible();
  expect(await file(page, PROBLEM)).toContain('starter: ../10回/util.h');
});

test('/author: フォルダごと移動・改名・削除でき、削除は中のファイルを見せて確かめる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await place(page, '1回').dragTo(place(page, '2回'));
  await expect(place(page, '2回/1回')).toBeVisible();
  expect(await file(page, '2回/1回/最大値.problem.yaml')).toContain('starter: ../../util.h');

  await place(page, '2回').focus();
  await page.keyboard.press('F2');
  await nameInput(page).fill('第2回');
  await page.keyboard.press('Enter');
  await expect(place(page, '第2回')).toBeFocused();
  await expect(place(page, '2回')).toHaveCount(0);
  expect(await file(page, '中間.exam.yaml')).toContain('problems: [第2回/1回/最大値.problem.yaml]');

  await page.keyboard.press('Delete');
  await expect(dialog(page, 'delete-files').locator('li[data-path]')).toHaveCount(4);
  await expect(dialog(page, 'delete-files').locator('[data-used-by="中間.exam.yaml"]')).toHaveCount(1);
  await dialog(page, 'delete-files').locator('[data-action="delete"]').click();
  await expect(place(page, '第2回')).toHaveCount(0);
  await notice(page).locator('[data-action="undo"]').click();
  await expect(place(page, '第2回/1回/最大値.problem.yaml')).toBeVisible();
});

test('/author: 問題をコピーして同じフォルダに貼り付けると、id とファイルの重ならない問題ができる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await place(page, PROBLEM).focus();
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+v');
  const copy = place(page, '1回/最大値 copy.problem.yaml');
  await expect(copy).toBeFocused();
  await expect(copy).toContainText('最大値 copy');
  const text = await file(page, '1回/最大値 copy.problem.yaml');
  expect(text).toContain('id: 最大値 copy');
  expect(text).toContain('statement: 最大値 copy.md');
  expect(text).toContain('starter: ../util.h');
  expect(await file(page, '1回/最大値 copy-解答.c')).toBe(FILES['1回/最大値-解答.c']);
  expect(await file(page, PROBLEM)).toBe(FILES[PROBLEM]);
});

test('/author: OS からファイルを落とすとそのフォルダにコピーされ、同じ名前があれば聞く', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await place(page, '2回/メモ.txt').click();
  await dropFiles(page, place(page, '2回'), { 'data.csv': 'a,b\n' });
  await expect(place(page, '2回/data.csv')).toBeVisible();
  expect(await file(page, '2回/data.csv')).toBe('a,b\n');

  const both = { 'メモ.txt': '新しいメモ\n', 'other.txt': 'other\n' };
  await dropFiles(page, place(page, '2回/data.csv'), both);
  await expect(dialog(page, 'import-conflict').locator('li')).toHaveAttribute('data-path', '2回/メモ.txt');
  await dialog(page, 'import-conflict').locator('[data-action="keep"]').click();
  await expect(place(page, '2回/other.txt')).toBeVisible();
  expect(await file(page, '2回/メモ.txt')).toBe('memo\n');

  await dropFiles(page, place(page, '2回'), both);
  await dialog(page, 'import-conflict').locator('[data-action="replace"]').click();
  await expect.poll(() => file(page, '2回/メモ.txt')).toBe('新しいメモ\n');
  // 開いているタブも新しい内容になる
  await expect.poll(async () => (await documentState(page, '2回/メモ.txt'))?.text).toBe('新しいメモ\n');
});

test('/author: 教材ファイルを画面から問題に足して、外せる', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await place(page, PROBLEM).click({ button: 'right' });
  await page.locator('[data-menu="explorer"] [data-action="assign-part"]').click();
  const assign = dialog(page, 'assign-part');
  await assign.locator('[data-field="role"]').selectOption('material');
  await assign.locator('[data-field="path"]').selectOption('2回/メモ.txt');
  await assign.locator('[data-action="ok"]').click();
  const material = page.locator(`[data-owner="${PROBLEM}"][data-role="material"]`);
  await expect(material).toHaveAttribute('data-explorer-path', '2回/メモ.txt');
  expect(await file(page, PROBLEM)).toContain('materials: [../2回/メモ.txt]');

  await material.click({ button: 'right' });
  await page.locator('[data-menu="explorer"] [data-action="detach-part"]').click();
  await expect(material).toHaveCount(0);
  expect(await file(page, '2回/メモ.txt')).toBe('memo\n');
});

test('/author: 矢印で開閉して移り、文字を打つとその名前の行へ移る', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await place(page, '1回').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(place(page, '1回')).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('ArrowDown');
  await expect(place(page, '2回')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(place(page, PROBLEM)).toBeFocused();
  // 問題の行は Enter で開き、左で畳める
  await page.keyboard.press('ArrowLeft');
  await expect(place(page, PROBLEM)).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.type('ut');
  await expect(place(page, 'util.h')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', 'util.h');
});
