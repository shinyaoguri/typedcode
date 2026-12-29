import { expect, test, type Page } from '@playwright/test';
import {
  BETA_BEHIND,
  openStatusPage,
  publishBetaWithoutVersionFile,
  publishRevision,
  statusResponses,
  V1_COMMIT,
} from './helpers/statusPage.js';

/**
 * 開発者向けの状況ページ (`/status/`。#1506)。dev サーバで開き、各環境と GitHub の応答はすべてモックする。
 *
 * 判定は状態契約 (`packages/verify/docs/status-page.md` の `data-*`) で読む。取得の細かい場合分けはユニットテスト
 * (`packages/verify/src/status/__tests__/`)、dev のビルドにだけ含まれることは `scripts/status-page.test.mjs` と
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

test('版の表記が違っても、同じコミットの dev と beta に同じ印が付き、main との差が出る (#1506)', async ({ page }) => {
  await openStatusPage(page, statusResponses());
  await waitReady(page);

  const [dev, beta, production] = [
    await readRow(page, 'dev'),
    await readRow(page, 'beta'),
    await readRow(page, 'production'),
  ];
  expect(new Set(dev.map((cell) => cell.version))).toEqual(new Set(['dev+53593f6']));
  expect(new Set(beta.map((cell) => cell.version))).toEqual(new Set(['2027.2.0-beta.24']));
  const marks = new Set([...dev, ...beta].map((cell) => cell.commitGroup));
  expect([...marks]).toEqual([expect.stringMatching(/^[A-Z]$/)]);
  expect(marks.has(production[0]?.commitGroup)).toBe(false);
  expect(new Set([...dev, ...beta].map((cell) => cell.distance))).toEqual(new Set(['0']));
  await expect(page.locator('#status-commits li').first()).toHaveAttribute('data-environments', 'dev beta');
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

test('図に production・beta・dev と main の先頭が古い順に左から並び、間のコミット数が出る (#1506)', async ({
  page,
}) => {
  await openStatusPage(page, statusResponses({ betaBehind: BETA_BEHIND }));
  await waitReady(page);

  await expect(page.locator('#status-timeline')).toHaveAttribute('data-state', 'ready');
  const points = await page
    .locator('#timeline-points > li')
    .evaluateAll((els) =>
      els.map((el) => ({ ...(el as HTMLElement).dataset, left: Math.round(el.getBoundingClientRect().left) }))
    );
  expect(points).toMatchObject([
    { environments: 'production', main: 'false', behind: '312', ahead: '1' },
    { environments: 'beta', main: 'false', behind: '4', ahead: '0', gap: '308' },
    { environments: 'dev', main: 'true', behind: '0', ahead: '0', gap: '4' },
  ]);
  const lefts = points.map(({ left }) => left);
  expect(lefts).toEqual([...new Set(lefts)].sort((a, b) => a - b));
  await expect(page.locator('#timeline-points > li').first()).toContainText('配信 2026-11-20');
});

test('図の間を開くと変更の種類別の件数と件名が出て、奥の一覧は開くまで読まない (#1506)', async ({ page }) => {
  const pages: (string | null)[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('/commits')) pages.push(url.searchParams.get('page'));
  });
  await openStatusPage(page, statusResponses({ betaBehind: BETA_BEHIND }));
  await waitReady(page);

  const [toBeta, toMain] = [
    page.locator('.timeline-gap-details[data-count="308"]'),
    page.locator('.timeline-gap-details[data-count="4"]'),
  ];
  await toMain.locator('> summary').click();
  await expect(toMain).toHaveAttribute('data-state', 'ready');
  await expect(toMain.locator('ul[data-kind="feat"]')).toHaveAttribute('data-count', '2');
  await expect(toMain.locator('ul[data-kind="fix"]')).toHaveAttribute('data-count', '1');
  await expect(toMain.locator('ul[data-kind="feat"] > li')).toHaveText([/試験の設定/, /提出物 1 件/]);
  await expect(toMain.locator('ul[data-kind="other"]')).toBeHidden();
  await expect(toMain.locator('a[href="https://github.com/shinyaoguri/typedcode/pull/1504"]')).toBeVisible();
  expect(pages).toEqual(['1']);

  await toBeta.locator('> summary').click();
  await expect(toBeta).toHaveAttribute('data-state', 'ready');
  const counts = await toBeta
    .locator('ul[data-kind]')
    .evaluateAll((els) => els.map((el) => Number((el as HTMLElement).dataset.count)));
  expect(counts.reduce((sum, count) => sum + count, 0)).toBe(308);
  expect([...pages].sort()).toEqual(['1', '2', '3', '4']);
});

test('位置の分からない環境は、図に置かず「位置が分からない」と出す (#1506)', async ({ page }) => {
  const responses = statusResponses({ betaBehind: BETA_BEHIND });
  for (const origin of ['beta', 'verify-beta', 'author-beta']) {
    delete responses[`https://${origin}.typedcode.dev/version.json`];
  }
  await openStatusPage(page, responses);
  await waitReady(page);

  const placed = await page
    .locator('#timeline-points > li')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.environments));
  expect(placed).toEqual(['production', 'dev']);
  await expect(page.locator('#timeline-unplaced > li[data-environment="beta"]')).toHaveText(
    'ベータ版: 位置が分からない'
  );
});

test('版を返さない beta.24 は、配信の記録から図に置く (#1540)', async ({ page }) => {
  const responses = statusResponses();
  publishBetaWithoutVersionFile(responses);
  await openStatusPage(page, responses);
  await waitReady(page);

  for (const cell of await readRow(page, 'beta')) {
    expect(cell).toMatchObject({ state: 'recorded', version: '2027.2.0-beta.24', distance: `${BETA_BEHIND}` });
  }
  const point = page.locator('#timeline-points > li[data-environments="beta"]');
  await expect(point).toHaveAttribute('data-behind', `${BETA_BEHIND}`);
  await expect(point).toContainText('配信 2026-12-27');
  await expect(page.locator('#timeline-unplaced > li')).toHaveCount(0);
});

test('図の各環境と、間のコミットのうち配信があるものから、動いているアプリを開ける (#1585)', async ({ page }) => {
  const responses = statusResponses({ betaBehind: BETA_BEHIND });
  for (const index of [0, 2]) publishRevision(responses, index);
  await openStatusPage(page, responses);
  await waitReady(page);

  const beta = page.locator('#timeline-points .timeline-environment[data-environment="beta"] .status-app-links a');
  const hrefs = (els: Element[]) => els.map((el) => (el as HTMLAnchorElement).href);
  expect(await beta.evaluateAll(hrefs)).toEqual([
    'https://beta.typedcode.dev/',
    'https://verify-beta.typedcode.dev/',
    'https://author-beta.typedcode.dev/',
  ]);

  const details = page.locator('.timeline-gap-details[data-count="4"]');
  await details.locator('> summary').click();
  await expect(details).toHaveAttribute('data-revisions', 'ready');
  const rows = await details.locator('li[data-commit]').evaluateAll((els) =>
    els.map((el) => ({
      commit: (el as HTMLElement).dataset.commit?.slice(0, 12),
      links: [...el.querySelectorAll<HTMLAnchorElement>('.status-app-links a')].map((link) => link.href),
    }))
  );
  expect(rows).toHaveLength(BETA_BEHIND);
  const open = rows.filter(({ links }) => links.length > 0);
  expect(open).toHaveLength(2);
  for (const { commit, links } of open) {
    expect(links).toEqual(
      ['typedcode', 'typedcode-verify', 'typedcode-author'].map(
        (project) => `https://rev-${commit}.${project}.pages.dev/`
      )
    );
  }
});

test('幅 390px では図が縦に並び (上が新しい)、間を開いても横にはみ出さない (#1506)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStatusPage(page, statusResponses({ betaBehind: BETA_BEHIND }));
  await waitReady(page);
  const details = page.locator('.timeline-gap-details[data-count="4"]');
  await details.locator('> summary').click();
  await expect(details).toHaveAttribute('data-state', 'ready');

  const tops = await page
    .locator('#timeline-points > li')
    .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(tops).toHaveLength(3);
  expect(tops).toEqual([...new Set(tops)].sort((a, b) => b - a));

  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth).toBe(clientWidth);
});
