import { expect, type Locator, type Page } from '@playwright/test';

/**
 * 画面の上端の 1 行の帯と、その一覧 (#1559。`packages/editor/src/ui/components/NoticeBar.ts`) を読み、操作する足場。
 *
 * 帯に出るのはいちばん大事な知らせだけで、全文と操作は一覧の中にある (閉じている間は見えない)。
 */

export const noticeBar = (page: Page): Locator => page.locator('#notice-bar');
export const noticeList = (page: Page): Locator => page.locator('#notice-list');
/** 一覧の中の知らせ。出ている = DOM にある */
export const notice = (page: Page, name: string): Locator => page.locator(`[data-banner="${name}"]`);

/** この知らせが、一覧を開かなくても読める (帯に出ている) */
export async function expectOnBar(page: Page, name: string): Promise<void> {
  await expect(noticeBar(page)).toBeVisible();
  await expect(noticeBar(page)).toHaveAttribute('data-top', name);
  await expect(page.locator('#notice-bar-text')).toHaveText(/\S/);
}

/** 出ている知らせの名前 (大事な順) */
export function noticeNames(page: Page): Promise<(string | undefined)[]> {
  return noticeList(page)
    .locator('[data-banner]')
    .evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset.banner));
}

export async function openNoticeList(page: Page): Promise<void> {
  if (await noticeList(page).isHidden()) await page.locator('#notice-list-toggle').click();
  await expect(noticeList(page)).toBeVisible();
}

/** 一覧を開き、その知らせのボタンを押す */
export async function pressNotice(page: Page, name: string, action: string): Promise<void> {
  await openNoticeList(page);
  await notice(page, name).locator(`[data-action="${action}"]`).click();
}
