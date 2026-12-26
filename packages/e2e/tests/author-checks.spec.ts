import { test, expect, type Page } from '@playwright/test';
import {
  CHECK_PROBLEMS,
  CHECK_RESULTS,
  MAX_PROBLEM,
  appendToEditor,
  checkedCase,
  checkedProblem,
  checksView,
  explorerItem,
  fakeVerificationCalls,
  findings,
  openAuthorFolder,
  openChecksView,
  openFromExplorer,
  setFakeVerification,
  verifyDiffRows,
  verifyPanel,
} from './helpers/author.js';

/**
 * `/author` の、教材に足りないものと解答例の確認の状態 (#1444)。
 *
 * 状態は状態契約で読む: ツリーの問題の行の `data-check-state` / `data-gaps`、確認のビュー (`#author-checks`) の
 * `data-run-state` と木の行 (`data-check-item`)、下のパネルの `data-bottom-view`、「指摘」の `data-finding`、
 * ステータスバーの `#author-sb-checks` (packages/author/docs/state-contract.md)。
 *
 * 実行の入口は dev 限定フックの `setFakeVerification` で偽物に差し替える (`hang` は中止まで終わらない)。実物の C と Python で
 * 確かめるのは author-verification.spec.ts の `@nightly`。
 *
 * 確かめること: 開いただけでツリーに足りないものが出る。すべての問題を 1 回の操作で確かめ、確かめられない問題を飛ばして続ける。
 * 途中で止めると、残りを走らせず、止めた問題を一致にしない。不一致のケースを選ぶと期待と実際の違いが出る。直すと古いと分かり、
 * 元に戻すと戻る。指摘を選ぶとファイルが開く。まとめがステータスバーに出て、押すとビューが開く。
 */

const FOLDER = 'e2e-material-1444';

async function openWithFake(page: Page, fake = CHECK_RESULTS): Promise<void> {
  await openAuthorFolder(page, FOLDER, CHECK_PROBLEMS);
  await setFakeVerification(page, fake);
}

/** ツリーの問題の行の状態 */
const treeState = (page: Page, path: string) => explorerItem(page, path, 'problem');

async function checkAll(page: Page): Promise<void> {
  await openChecksView(page);
  await checksView(page).locator('[data-action="check-all"]').click();
}

test.describe('日本語の画面', () => {
  test.use({ locale: 'ja-JP' });

  test('/author: ケースの無い問題があるフォルダを開くと、何も押さなくてもツリーの問題の行に「ケースなし」が出る', async ({
    page,
  }) => {
    await openAuthorFolder(page, FOLDER, CHECK_PROBLEMS);
    await expect(treeState(page, 'sum.problem.yaml')).toHaveAttribute('data-gaps', 'no-cases');
    // 色や印だけでなく、行の名前 (読み上げ) に入っている
    await expect(treeState(page, 'sum.problem.yaml')).toHaveAccessibleName(/合計 ケースなし/);
    await expect(treeState(page, 'max.problem.yaml')).toHaveAttribute('data-check-state', 'unchecked');
  });
});

test('/author: 「すべて確かめる」で全問の結果が木とツリーに出て、ケースの無い問題は飛ばして続ける', async ({
  page,
}) => {
  await openWithFake(page);
  await checkAll(page);

  await expect(checksView(page)).toHaveAttribute('data-run-state', 'done');
  await expect(checksView(page)).toHaveAttribute('data-run-done', '3');
  await expect(checkedProblem(page, 'max.problem.yaml')).toHaveAttribute('data-check-state', 'mismatch');
  await expect(checkedProblem(page, 'sum.problem.yaml')).toHaveAttribute('data-check-state', 'blocked');
  await expect(checkedProblem(page, 'twice.problem.yaml')).toHaveAttribute('data-check-state', 'match');

  await page.locator('.activitybar [data-action="view-explorer"]').click();
  await expect(treeState(page, 'max.problem.yaml')).toHaveAttribute('data-check-state', 'mismatch');
  await expect(treeState(page, 'twice.problem.yaml')).toHaveAttribute('data-check-state', 'match');
});

test('/author: 途中で止めると、残りの問題を走らせず、止めた問題を一致と見せない', async ({ page }) => {
  await openWithFake(page, [{ filename: 'max-first.c', hang: true }, ...CHECK_RESULTS.slice(2)]);
  await checkAll(page);
  await expect(checkedProblem(page, 'max.problem.yaml')).toHaveAttribute('data-check-state', 'running');
  await expect(checksView(page)).toHaveAttribute('data-run-total', '3');
  await expect(page.locator('#author-run-btn')).toBeDisabled();

  await checksView(page).locator('[data-action="check-stop"]').click();
  await expect(checksView(page)).toHaveAttribute('data-run-state', 'aborted');
  await expect(checkedProblem(page, 'max.problem.yaml')).toHaveAttribute('data-check-state', 'aborted');
  await expect(checkedProblem(page, 'twice.problem.yaml')).toHaveAttribute('data-check-state', 'unchecked');
  expect((await fakeVerificationCalls(page)).map((call) => call.filename)).toEqual(['max-first.c']);
  await expect(page.locator('#author-run-btn')).toBeEnabled();
});

test('/author: 木で不一致のケースを選ぶと、下のパネルに期待と実際の違いが出る', async ({ page }) => {
  await openWithFake(page);
  await checkAll(page);
  await expect(checksView(page)).toHaveAttribute('data-run-state', 'done');

  await checkedCase(page, 'max.problem.yaml', 1, 1).click();
  await expect(page.locator('#author-bottom')).toHaveAttribute('data-bottom-view', 'verify');
  await expect(verifyPanel(page)).toBeVisible();
  await expect(verifyPanel(page)).toHaveAttribute('data-problem-path', 'max.problem.yaml');
  expect(await verifyDiffRows(page)).toEqual([['different', '-2', '0']]);
  await expect(checkedCase(page, 'max.problem.yaml', 1, 1)).toHaveAttribute('aria-selected', 'true');
});

test('/author: 確かめた後にファイルを直すと、結果を残したまま「古い」と分かり、元に戻すと戻る', async ({ page }) => {
  await openWithFake(page);
  await openFromExplorer(page, 'max-zero.c', 'solution');
  await checkAll(page);
  await expect(checksView(page)).toHaveAttribute('data-run-state', 'done');
  await checkedCase(page, 'max.problem.yaml', 1, 1).click();

  await appendToEditor(page, '// x');
  await expect(checkedProblem(page, 'max.problem.yaml')).toHaveAttribute('data-check-state', 'stale');
  await expect(treeState(page, 'max.problem.yaml')).toHaveAttribute('data-check-state', 'stale');
  await expect(verifyPanel(page)).toHaveAttribute('data-stale', 'true');
  expect(await verifyDiffRows(page)).toEqual([['different', '-2', '0']]);
  // 直していない問題は古くならない
  await expect(checkedProblem(page, 'twice.problem.yaml')).toHaveAttribute('data-check-state', 'match');

  for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace');
  await expect(checkedProblem(page, 'max.problem.yaml')).toHaveAttribute('data-check-state', 'mismatch');
  await expect(verifyPanel(page)).not.toHaveAttribute('data-stale');
});

test('/author: 「指摘」に足りないものが件数つきで並び、選ぶとそのファイルが開く', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, { ...MAX_PROBLEM, 'max.cases.yaml': 'cases: [\n' });
  await expect(page.locator('#author-sb-findings')).toHaveAttribute('data-count', '1');
  await page.locator('#author-sb-findings').click();
  await expect(page.locator('#author-bottom')).toHaveAttribute('data-bottom-view', 'issues');
  await expect(findings(page)).toHaveCount(1);
  await expect(findings(page)).toHaveAttribute('data-finding', 'invalid-definition');

  await findings(page).click();
  await expect(page.locator('#author-groups [data-editor-group="0"]')).toHaveAttribute(
    'data-active-path',
    'max.cases.yaml'
  );
});

test('/author: 確認のまとめがステータスバーに出て、押すと確認のビューが開く', async ({ page }) => {
  await openWithFake(page);
  await checkAll(page);
  await expect(checksView(page)).toHaveAttribute('data-run-state', 'done');
  const status = page.locator('#author-sb-checks');
  await expect(status).toHaveAttribute('data-matches', '4');
  await expect(status).toHaveAttribute('data-failures', '1');
  await page.locator('.activitybar [data-action="view-explorer"]').click();
  await expect(checksView(page)).toBeHidden();
  await status.click();
  await expect(checksView(page)).toBeVisible();
});
