import { expect, test, type Page } from '@playwright/test';
import { openStatusPage, statusResponses, V1_COMMIT } from './helpers/statusPage.js';

/**
 * 開発者向けの状況ページ (`/status/`。#1506)。dev サーバで開き、各環境と GitHub の応答はすべてモックする。
 *
 * 判定は状態契約 (`packages/verify/docs/status-page.md` の `data-*`) で読む。取得の細かい場合分けはユニットテスト
 * (`packages/verify/src/status/__tests__/`)、staging のビルドにだけ含まれることは `scripts/status-page.test.mjs` と
 * `production-build.spec.ts` が見る。
 */

const APPS = ['editor', 'verify', 'author', 'workers'];

/** 1 つの環境の欄の `data-*` を、アプリの並びで読む */
async function readRow(page: Page, environment: string): Promise<Record<string, string | undefined>[]> {
  const cells = page.locator(`.status-cell[data-environment="${environment}"]`);
  const rows = await cells.evaluateAll((els) => els.map((el) => ({ ...(el as HTMLElement).dataset })));
  expect(rows.map((row) => row.app)).toEqual(APPS);
  return rows;
}

async function waitReady(page: Page): Promise<void> {
  await expect(page.locator('#status-page')).toHaveAttribute('data-state', 'ready');
}

test('版の表記が違っても、同じコミットの staging と beta に同じ印が付き、main との差が出る (#1506)', async ({
  page,
}) => {
  await openStatusPage(page, statusResponses());
  await waitReady(page);

  const [staging, beta, production] = [
    await readRow(page, 'staging'),
    await readRow(page, 'beta'),
    await readRow(page, 'production'),
  ];
  expect(new Set(staging.map((cell) => cell.version))).toEqual(new Set(['dev+53593f6']));
  expect(new Set(beta.map((cell) => cell.version))).toEqual(new Set(['2027.2.0-beta.24']));
  const marks = new Set([...staging, ...beta].map((cell) => cell.commitGroup));
  expect([...marks]).toEqual([expect.stringMatching(/^[A-Z]$/)]);
  expect(marks.has(production[0]?.commitGroup)).toBe(false);
  expect(new Set([...staging, ...beta].map((cell) => cell.distance))).toEqual(new Set(['0']));
  await expect(page.locator('#status-commits li').first()).toHaveAttribute('data-environments', 'staging beta');
});

test('版を返さない production の v1.5.1 は、配信の記録で埋めたと分かる形で出る (#1506)', async ({ page }) => {
  await openStatusPage(page, statusResponses());
  await waitReady(page);

  for (const cell of await readRow(page, 'production')) {
    expect(cell).toMatchObject({ state: 'recorded', version: '1.5.1', commit: V1_COMMIT, distance: '312' });
  }
  const verify = page.locator('.status-cell[data-environment="production"][data-app="verify"]');
  await expect(verify.locator('a[href="https://typedcode.dev/verify"]')).toBeVisible();
});

test('読めなかったアプリだけが「取得できない」になり、読み込み直すと前の版を残さず読み直す (#1506)', async ({
  page,
}) => {
  const responses = statusResponses();
  await openStatusPage(page, responses);
  await waitReady(page);
  const failed = page.locator('.status-cell[data-environment="beta"][data-app="verify"]');
  await expect(failed).toHaveAttribute('data-version', '2027.2.0-beta.24');

  delete responses['https://verify-beta.typedcode.dev/version.json'];
  await page.locator('#status-reload').click();
  await expect(failed).toHaveAttribute('data-state', 'unavailable');
  await waitReady(page);

  expect(await failed.getAttribute('data-version')).toBeNull();
  const states = await page
    .locator('.status-cell')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.state));
  expect(states.filter((state) => state === 'unavailable')).toHaveLength(1);
  expect(states.filter((state) => state === 'live')).toHaveLength(7);
});

test('幅 390px でも状況ページが横にはみ出さない (#1506)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStatusPage(page, statusResponses());
  await waitReady(page);

  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth).toBe(clientWidth);
});
