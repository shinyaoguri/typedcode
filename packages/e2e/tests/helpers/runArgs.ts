import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/**
 * プログラムの引数 (#712) のボタン (`#run-args-btn`) とダイアログ (`[data-dialog="run-args"]`) の操作。
 * 状態は状態契約 (`data-run-args-count` / `data-run-args-supported` / `data-row-count`) で読み、翻訳テキストに依存しない。
 *
 * 操作はターミナルを開く・ダイアログで入れ直して保存する・欄の値を読む。
 * `run-args.spec.ts`・`code-execution-c-args.spec.ts`・`shots.spec.ts` が使う。
 */

export const RUN_ARGS_BUTTON = '#run-args-btn';
export const RUN_ARGS_DIALOG = '[data-dialog="run-args"]:not(.hidden)';

/** ターミナルのパネルを開く (ボタンはターミナルの見出しにある。起動直後は閉じている) */
export async function showTerminal(page: Page): Promise<void> {
  const panel = page.locator('#terminal-panel');
  if (!(await panel.evaluate((el) => el.classList.contains('visible')))) {
    await page.locator('#toggle-terminal-btn').click();
  }
  await expect(panel).toHaveClass(/\bvisible\b/);
}

/** アクティブなタブの保存済みの引数の数 (`data-run-args-count`) */
export function runArgsCount(page: Page): Promise<string | null> {
  return page.locator(RUN_ARGS_BUTTON).getAttribute('data-run-args-count');
}

export async function openRunArgsDialog(page: Page): Promise<void> {
  await page.locator(RUN_ARGS_BUTTON).click();
  await expect(page.locator(RUN_ARGS_DIALOG)).toBeVisible();
}

/** 開いているダイアログの欄の値 (上から順) */
export function runArgsDialogValues(page: Page): Promise<string[]> {
  return page
    .locator(`${RUN_ARGS_DIALOG} input[data-role="arg"]`)
    .evaluateAll((els) => (els as HTMLInputElement[]).map((el) => el.value));
}

export async function closeRunArgsDialog(page: Page, action: 'save' | 'cancel'): Promise<void> {
  await page.locator(`${RUN_ARGS_DIALOG} [data-action="${action}"]`).click();
  await expect(page.locator(RUN_ARGS_DIALOG)).toHaveCount(0);
}

/** アクティブなタブの引数をダイアログで入れ直して保存する (欄を全部消してから 1 つずつ足す) */
export async function saveRunArgs(page: Page, args: readonly string[]): Promise<void> {
  await showTerminal(page);
  await openRunArgsDialog(page);
  const removes = page.locator(`${RUN_ARGS_DIALOG} [data-action="remove"]`);
  while ((await removes.count()) > 0) await removes.first().click();
  for (const [i, arg] of args.entries()) {
    await page.locator(`${RUN_ARGS_DIALOG} [data-action="add"]`).click();
    await page.locator(`${RUN_ARGS_DIALOG} input[data-role="arg"]`).nth(i).fill(arg);
  }
  await closeRunArgsDialog(page, 'save');
  await expect(page.locator(RUN_ARGS_BUTTON)).toHaveAttribute('data-run-args-count', String(args.length));
}
