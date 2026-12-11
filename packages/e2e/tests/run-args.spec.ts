import { test, expect } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import {
  RUN_ARGS_BUTTON as BUTTON,
  RUN_ARGS_DIALOG as DIALOG,
  closeRunArgsDialog,
  openRunArgsDialog,
  runArgsCount,
  runArgsDialogValues,
  saveRunArgs,
  showTerminal,
} from './helpers/runArgs.js';

/**
 * プログラムの引数 (#712) の UI: ターミナルの見出しの「引数」ボタン (`#run-args-btn`) とダイアログ
 * (`[data-dialog="run-args"]`)。実物の C を動かさずに確かめられる範囲 (実行は `@nightly` の
 * code-execution-c-args.spec.ts)。
 *
 * - 引数はタブごとに保存され、タブを切り替えるとボタンの数がそのタブの値になり、ダイアログは同じ値で開く
 * - 空白・日本語・空文字列の引数はそのまま残り、リロードしても残る
 * - 上限 (32 個) で追加が止まり、NUL を含む引数は保存せずに理由 (`data-reason`) を出す
 * - 引数を渡せない言語 (C / C++ 以外) のタブではボタンを押せない。保存した引数は言語を戻すとまた使える
 * - 最後のタブを閉じると、ボタンはタブの無い状態 (`0` / `false`) に戻る
 *
 * 状態は状態契約 (`data-run-args-count` / `data-run-args-supported` / `data-row-count` / `data-reason`) で読み、
 * 翻訳テキストに依存しない。
 */

async function activeTabId(app: EditorApp): Promise<string> {
  return (await app.tabs()).find((t) => t.active)!.id;
}

test('program arguments are kept per tab, verbatim, and survive a reload (#712)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await showTerminal(page);
  const tabA = await activeTabId(app);

  await expect(page.locator(BUTTON)).toHaveAttribute('data-run-args-supported', 'true');
  expect(await runArgsCount(page)).toBe('0');

  await saveRunArgs(page, ['hello world', '日本語', '']);

  await app.addTab();
  const tabB = await activeTabId(app);
  expect(tabB).not.toBe(tabA);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-run-args-count', '0');

  await app.switchToTab(tabA);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-run-args-count', '3');
  await openRunArgsDialog(page);
  expect(await runArgsDialogValues(page)).toEqual(['hello world', '日本語', '']);
  await closeRunArgsDialog(page, 'cancel');

  await app.reloadAndResume();
  await showTerminal(page);
  expect(await activeTabId(app)).toBe(tabA);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-run-args-count', '3');
  await openRunArgsDialog(page);
  expect(await runArgsDialogValues(page)).toEqual(['hello world', '日本語', '']);
  await closeRunArgsDialog(page, 'cancel');
  await app.switchToTab(tabB);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-run-args-count', '0');
});

test('the dialog stops at 32 arguments and does not save an argument containing NUL (#712)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await saveRunArgs(page, ['kept']);

  await openRunArgsDialog(page);
  const add = page.locator(`${DIALOG} [data-action="add"]`);
  for (let i = 1; i < 32; i++) await add.click();
  await expect(page.locator(DIALOG)).toHaveAttribute('data-row-count', '32');
  await expect(add).toBeDisabled();

  // fill は NUL を打てないので、値を直接入れて input を起こす
  await page
    .locator(`${DIALOG} input[data-role="arg"]`)
    .nth(5)
    .evaluate((el) => {
      (el as HTMLInputElement).value = 'a\u0000b';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
  await page.locator(`${DIALOG} [data-action="save"]`).click();
  const error = page.locator(`${DIALOG} [data-role="error"]`);
  await expect(error).toBeVisible();
  await expect(error).toHaveAttribute('data-reason', 'nul');
  await expect(error).toHaveAttribute('data-index', '5');
  await closeRunArgsDialog(page, 'cancel');
  expect(await runArgsCount(page)).toBe('1');
});

test('the arguments button is disabled for a language that cannot take arguments (#712)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await saveRunArgs(page, ['x']);

  await app.setLanguage('python');
  await expect(page.locator(BUTTON)).toHaveAttribute('data-run-args-supported', 'false');
  await expect(page.locator(BUTTON)).toBeDisabled();

  await app.setLanguage('cpp');
  await expect(page.locator(BUTTON)).toHaveAttribute('data-run-args-supported', 'true');
  await expect(page.locator(BUTTON)).toBeEnabled();
  expect(await runArgsCount(page)).toBe('1');
});

test('closing the last tab resets the arguments button to no tab (#712)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await saveRunArgs(page, ['x', 'y']);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-run-args-supported', 'true');

  // タブが無い状態は状態契約の「タブが無ければ 0 / false」
  await app.requestCloseTab(await activeTabId(app));
  await app.answerCloseTab('confirm');
  expect(await app.tabs()).toEqual([]);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-run-args-count', '0');
  await expect(page.locator(BUTTON)).toHaveAttribute('data-run-args-supported', 'false');
  await expect(page.locator(BUTTON)).toBeDisabled();
});
