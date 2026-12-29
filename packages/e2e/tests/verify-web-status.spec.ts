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

/** 1 つの環境の `data-*`。`where` は、線の上の点か、位置の分からない配信か */
function environment(page: Page, id: string, where: '#timeline-points' | '#timeline-unplaced' = '#timeline-points') {
  return page.locator(`${where} .status-environment[data-environment="${id}"]`);
}

const ALL_APPS = 'editor verify author workers';

async function waitReady(page: Page): Promise<void> {
  await expect(page.locator('#status-page')).toHaveAttribute('data-state', 'ready');
}

test('版の表記が違っても、同じコミットの dev と beta は main の先頭の 1 つの点に並ぶ (#1506)', async ({ page }) => {
  await openStatusPage(page, statusResponses());
  await waitReady(page);

  const head = page.locator('#timeline-points > li[data-environments="dev beta"]');
  await expect(head).toHaveAttribute('data-main', 'true');
  await expect(environment(page, 'dev')).toHaveAttribute('data-version', 'dev+53593f6');
  await expect(environment(page, 'beta')).toHaveAttribute('data-version', '2027.2.0-beta.24');
  for (const id of ['dev', 'beta', 'production']) {
    await expect(environment(page, id)).toHaveAttribute('data-apps', ALL_APPS);
  }
});

test('版を返さない production の v1.5.1 は、配信の記録で埋めたと分かる形で出る (#1506)', async ({ page }) => {
  await openStatusPage(page, statusResponses());
  await waitReady(page);

  const production = environment(page, 'production');
  await expect(production).toHaveAttribute('data-recorded', 'true');
  await expect(production).toHaveAttribute('data-version', '1.5.1');
  await expect(production).toHaveAttribute('data-commit', V1_COMMIT);
  await expect(production.locator('a[href="https://typedcode.dev/verify"]')).toBeVisible();
});

test('読めなかったアプリだけが理由と一緒に線から外れ、読み込み直すと前の版を残さず読み直す (#1506)', async ({
  page,
}) => {
  const responses = statusResponses();
  await openStatusPage(page, responses);
  await waitReady(page);
  await expect(page.locator('#timeline-unplaced > li')).toHaveCount(0);

  delete responses['https://verify-beta.typedcode.dev/version.json'];
  await page.locator('#status-reload').click();
  const failed = environment(page, 'beta', '#timeline-unplaced');
  await expect(failed).toHaveAttribute('data-apps', 'verify');
  await waitReady(page);

  expect(await failed.getAttribute('data-version')).toBeNull();
  await expect(failed).toContainText('取得できない');
  await expect(page.locator('#timeline-unplaced > li')).toHaveCount(1);
  await expect(environment(page, 'beta')).toHaveAttribute('data-apps', 'editor author workers');
});

test('上が新しい 1 本の線に main の先頭・dev・beta・production が並び、間のコミット数が出る (#1591)', async ({
  page,
}) => {
  await openStatusPage(page, statusResponses({ betaBehind: BETA_BEHIND }));
  await waitReady(page);

  await expect(page.locator('#status-timeline')).toHaveAttribute('data-state', 'ready');
  const points = await page
    .locator('#timeline-points > li')
    .evaluateAll((els) =>
      els.map((el) => ({ ...(el as HTMLElement).dataset, top: Math.round(el.getBoundingClientRect().top) }))
    );
  expect(points).toMatchObject([
    { environments: 'dev', main: 'true', behind: '0', ahead: '0', gap: '4' },
    { environments: 'beta', main: 'false', behind: '4', ahead: '0', gap: '308' },
    { environments: 'production', main: 'false', behind: '312', ahead: '1' },
  ]);
  const tops = points.map(({ top }) => top);
  expect(tops).toEqual([...new Set(tops)].sort((a, b) => a - b));
  await expect(environment(page, 'production')).toContainText('2026-11-20 配信');
});

test('main の先頭を読めないときも、各環境の版が出て、アプリを開ける (#1591)', async ({ page }) => {
  const responses = statusResponses({ betaBehind: BETA_BEHIND });
  for (const key of Object.keys(responses)) if (key.includes('/commits?page=')) delete responses[key];
  await openStatusPage(page, responses);
  await waitReady(page);

  await expect(page.locator('#status-timeline')).toHaveAttribute('data-state', 'unavailable');
  for (const id of ['dev', 'beta', 'production']) {
    await expect(environment(page, id, '#timeline-unplaced').locator('.status-app-links a')).toHaveCount(3);
  }
  await expect(environment(page, 'beta', '#timeline-unplaced')).toHaveAttribute('data-version', '2027.2.0-beta.24');
});

test('間を開くと変更がコミットの順に並び、奥の一覧は開くまで読まない (#1506)', async ({ page }) => {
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
  const kindsOf = (els: Element[]) => els.map((el) => (el as HTMLElement).dataset.kind);
  expect(await toMain.locator('li[data-commit]').evaluateAll(kindsOf)).toEqual(['feat', 'fix', 'other', 'feat']);
  await expect(toMain.locator('li[data-kind="feat"] .gap-subject')).toHaveText([/試験の設定/, /提出物 1 件/]);
  await expect(toMain.locator('a[href="https://github.com/shinyaoguri/typedcode/pull/1504"]')).toBeVisible();
  expect(pages).toEqual(['1']);

  await toBeta.locator('> summary').click();
  await expect(toBeta).toHaveAttribute('data-state', 'ready');
  await expect(toBeta.locator('li[data-commit]')).toHaveCount(308);
  expect([...pages].sort()).toEqual(['1', '2', '3', '4']);
});

test('全部のアプリを読めない環境は、線に置かず理由を出す (#1506)', async ({ page }) => {
  const responses = statusResponses({ betaBehind: BETA_BEHIND });
  for (const origin of ['beta', 'verify-beta', 'author-beta']) {
    delete responses[`https://${origin}.typedcode.dev/version.json`];
  }
  await openStatusPage(page, responses);
  await waitReady(page);

  const placed = await page
    .locator('#timeline-points > li')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.environments));
  expect(placed).toEqual(['dev', 'production']);
  const failed = environment(page, 'beta', '#timeline-unplaced');
  expect(await failed.evaluateAll((els) => els.map((el) => (el as HTMLElement).dataset.apps))).toEqual([
    'editor verify author',
    'workers',
  ]);
});

test('版を返さない beta.24 は、配信の記録から線の上に置く (#1540)', async ({ page }) => {
  const responses = statusResponses();
  publishBetaWithoutVersionFile(responses);
  await openStatusPage(page, responses);
  await waitReady(page);

  const beta = environment(page, 'beta');
  await expect(beta).toHaveAttribute('data-recorded', 'true');
  await expect(beta).toHaveAttribute('data-version', '2027.2.0-beta.24');
  await expect(beta).toContainText('2026-12-27 配信');
  const point = page.locator('#timeline-points > li[data-environments="beta"]');
  await expect(point).toHaveAttribute('data-behind', `${BETA_BEHIND}`);
  await expect(page.locator('#timeline-unplaced > li')).toHaveCount(0);
});

test('各環境と、間のコミットのうち配信があるものから、動いているアプリを開ける (#1585)', async ({ page }) => {
  const responses = statusResponses({ betaBehind: BETA_BEHIND });
  for (const index of [0, 2]) publishRevision(responses, index);
  await openStatusPage(page, responses);
  await waitReady(page);

  const beta = environment(page, 'beta').locator('.status-app-links a');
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

test('幅 390px でも、間を開いて横にはみ出さない (#1506)', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openStatusPage(page, statusResponses({ betaBehind: BETA_BEHIND }));
  await waitReady(page);
  const details = page.locator('.timeline-gap-details[data-count="4"]');
  await details.locator('> summary').click();
  await expect(details).toHaveAttribute('data-state', 'ready');

  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth).toBe(clientWidth);
});
