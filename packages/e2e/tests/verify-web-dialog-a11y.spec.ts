import { test, expect, type Page } from '@playwright/test';
import { writeFrozenProof } from './helpers/frozenProofs.js';
import { openScreenshotLightbox, writeScreenshotSubmission } from './helpers/screenshotSubmission.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * 検証 Web のダイアログ (スクリーンショットの拡大表示・About・一覧から外す確認・フォルダを開けない案内) を、実ブラウザで
 * キーボードから使えること (#1340・#1563)。
 *
 * 名前付きの dialog として開いてフォーカスが中に入り、Tab / Shift+Tab を繰り返しても背後へ出ず、閉じると開いた所へ戻る。
 * 拡大表示の画像を送るキーも見る。翻訳テキストは読まず、role / aria / フォーカスの位置と、件数の表示だけを読む
 * (editor の共通ダイアログの同じ検査は modal-a11y.spec.ts、axe は a11y-axe.spec.ts)。
 */

const ABOUT = '.modal-about[role="dialog"]';
const LIGHTBOX = '.lightbox-overlay:not(.hidden) [role="dialog"]';
const UNSUPPORTED = '[data-dialog="folder-unsupported"]:not(.hidden) [role="dialog"]';
const REMOVE = '[data-dialog="remove-file"]:not(.hidden) [role="dialog"]';

const focusInside = (page: Page, dialog: string): Promise<boolean> =>
  page.evaluate((selector) => document.querySelector(selector)?.contains(document.activeElement) ?? false, dialog);

async function expectNamedModalWithFocus(page: Page, dialog: string): Promise<void> {
  await expect(page.locator(dialog)).toHaveAttribute('aria-modal', 'true');
  const labelId = await page.locator(dialog).getAttribute('aria-labelledby');
  await expect(page.locator(`[id="${labelId}"]`)).not.toBeEmpty();
  expect(await focusInside(page, dialog), 'focus moves into the dialog').toBe(true);
}

async function expectTabTrapped(page: Page, dialog: string): Promise<void> {
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let i = 1; i <= 8; i++) {
      await page.keyboard.press(key);
      expect(await focusInside(page, dialog), `${key} #${i}`).toBe(true);
    }
  }
}

test('the verify web About is a named modal that traps Tab and returns focus to the settings button', async ({
  page,
}) => {
  await new VerifyWebApp(page).open('fast');
  await page.locator('#settings-btn').click();
  await page.locator('#about-btn').click();
  await expectNamedModalWithFocus(page, ABOUT);
  await expectTabTrapped(page, ABOUT);
  await page.keyboard.press('Escape');
  await expect(page.locator('.modal-about')).toHaveCount(0);
  await expect(page.locator('#settings-btn')).toBeFocused();
});

test('the enlarged screenshot is a named modal that traps Tab, moves with the keys and returns focus to the chart', async ({
  page,
}) => {
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([await writeScreenshotSubmission('shots', 4)]);
  await web.readVerdict('shots_proof.json');
  await web.clickChartTab('integrated');
  await expect.poll(() => web.chartDrawnEvents('integrated')).not.toBeNull();

  await openScreenshotLightbox(page);
  await expectNamedModalWithFocus(page, LIGHTBOX);
  await expectTabTrapped(page, LIGHTBOX);

  const counter = page.locator('#lb-counter');
  const total = Number((await counter.textContent())!.split(' / ')[1]);
  expect(total).toBeGreaterThan(2);
  for (const [key, at] of [
    ['End', total],
    ['ArrowLeft', total - 1],
    ['ArrowRight', total],
    ['Home', 1],
  ] as const) {
    await page.keyboard.press(key);
    await expect(counter, key).toHaveText(`${at} / ${total}`);
    expect(await focusInside(page, LIGHTBOX), `focus after ${key}`).toBe(true);
  }

  await page.keyboard.press('Escape');
  await expect(page.locator('.lightbox-overlay')).toBeHidden();
  await expect(page.locator('#integrated-chart')).toBeFocused();
});

test('a browser without the folder API gets a visible notice from the open-folder button (#1563)', async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(window, 'showDirectoryPicker');
  });
  await new VerifyWebApp(page).open('fast');
  await page.locator('#add-folder-btn').click();
  await expect(page.locator(UNSUPPORTED)).toBeVisible();
  await expectNamedModalWithFocus(page, UNSUPPORTED);
  await expectTabTrapped(page, UNSUPPORTED);
  await page.keyboard.press('Escape');
  await expect(page.locator(UNSUPPORTED)).toHaveCount(0);
  await expect(page.locator('#add-folder-btn')).toBeFocused();
});

test('removing a file asks in a named modal: Escape keeps the file, the delete button removes it (#1563)', async ({
  page,
}, testInfo) => {
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([writeFrozenProof('casual', testInfo.outputPath('frozen'), 'v2_proof.json')]);
  await web.readVerdict('v2_proof.json');
  const remove = page.locator('.file-item-remove').first();

  await page.locator('.file-item').first().hover();
  await remove.click();
  await expectNamedModalWithFocus(page, REMOVE);
  await expect(page.locator(REMOVE)).toContainText('v2_proof.json');
  await expectTabTrapped(page, REMOVE);
  await page.keyboard.press('Escape');
  await expect(page.locator(REMOVE)).toHaveCount(0);
  await expect(page.locator('.file-item')).toHaveCount(1);

  await page.locator('.file-item').first().hover();
  await remove.click();
  await page.locator(`${REMOVE} .btn-danger`).click();
  await expect(page.locator('.file-item')).toHaveCount(0);
});
