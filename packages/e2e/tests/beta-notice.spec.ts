import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { authorUrl, waitForAuthorHook } from './helpers/author.js';
import { setBuildVersion } from './helpers/buildVersion.js';
import { findTranslationKeyLeaks, measureLayout } from './helpers/uiInvariants.js';
import { blockExternalRequests, settle, walkTour } from './helpers/uiTour.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * beta のビルドの画面に、印・注意書き・安定版へのリンクがいつも見えていること (#1103)。
 *
 * - editor は、練習 (`/casual`)・授業と試験と課題の作業スペース・SEB の入口 (`/seb/casual`。リンクは出さない) で見る
 * - 検証 Web と `/author` も同じ (検証 Web は、結果を出した後も残る)
 * - 広い画面・768・480 の幅で、はみ出さず、隣の部品 (/author では titlebar のボタン) と重ならず、何かに覆われてもいない
 * - 明暗の両方のテーマで axe の違反が無く、文字のコントラスト (WCAG 1.4.3) が測れて通っている
 * - 正式版と、版の指定の無いビルドでは、要素そのものが無い
 *
 * 版は `helpers/buildVersion.ts` がページの中で差し替える (版ごとの本番ビルドは作らない)。状態契約は
 * `[data-release-channel="beta"]` と `[data-action="open-stable"]`。文言は en で見る (ja より長い)。
 */

test.use({ locale: 'en-US' });

const BETA = '2027.2.0-beta.1';
const NOTICE = '[data-release-channel="beta"]';
const WIDTHS = [1280, 768, 480] as const;
const CLEAN = { pageScrollsX: false, clippedByViewport: [], dialogsOutsideViewport: [] };

/** 印の中の、何かに覆われている部分と、隣の部品と重なっている部分を返す (無ければ空)。 */
function hiddenParts(page: Page): Promise<string[]> {
  return page.locator(NOTICE).evaluate((notice) => {
    const problems: string[] = [];
    for (const part of notice.children) {
      const r = part.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!top || !notice.contains(top))
        problems.push(`${part.className} is covered by ${top?.className ?? 'nothing'}`);
      for (const sibling of notice.parentElement!.children) {
        // 画面全体に重なる層 (画面の切り替えの幕など) は並びの隣ではない。覆っていれば上の判定で見つかる
        if (sibling === notice || getComputedStyle(sibling).position === 'fixed') continue;
        const s = sibling.getBoundingClientRect();
        if (r.left < s.right && s.left < r.right && r.top < s.bottom && s.top < r.bottom) {
          problems.push(`${part.className} overlaps ${sibling.className}`);
        }
      }
      // titlebar (editor と検証 Web では #app) の箱の中に収まっている
      const box = notice.parentElement!.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) problems.push(`${part.className} sticks out of its bar`);
    }
    return problems;
  });
}

/** 印が見えていて、リンクが `stableUrl` を新しいタブで開き (null ならリンクが無く)、どの幅でも隠れない。 */
async function expectNotice(page: Page, stableUrl: string | null): Promise<void> {
  const notice = page.locator(NOTICE);
  await expect(notice).toHaveCount(1);
  await expect(notice.locator('.beta-notice-badge')).toHaveText('BETA');
  await expect(notice.locator('.beta-notice-message')).toHaveText(/\S/);
  const link = notice.locator('a');
  if (stableUrl === null) {
    await expect(link).toHaveCount(0);
  } else {
    await expect(link).toHaveAttribute('data-action', 'open-stable');
    await expect(link).toHaveAttribute('href', stableUrl);
    await expect(link).toHaveAttribute('target', '_blank');
  }
  expect(await findTranslationKeyLeaks(page)).toEqual([]);

  const before = page.viewportSize()!;
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    await settle(page);
    expect.soft(await measureLayout(page), `${width}px: overflow`).toEqual(CLEAN);
    expect.soft(await hiddenParts(page), `${width}px: hidden parts`).toEqual([]);
  }
  await page.setViewportSize(before);
}

/** 明暗の両方のテーマで、印に axe の違反が無く、コントラストの検査が実際に測って通している。 */
async function expectAccessibleInBothThemes(page: Page): Promise<void> {
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => document.documentElement.setAttribute('data-theme', value), theme);
    await settle(page);
    const result = await new AxeBuilder({ page }).include(NOTICE).analyze();
    expect.soft(result.violations, theme).toEqual([]);
    const measured = result.passes.find((rule) => rule.id === 'color-contrast')?.nodes ?? [];
    expect.soft(measured, `${theme}: the badge, the message and the link are measured`).toHaveLength(3);
  }
}

test.describe('a beta build', () => {
  test.beforeEach(async ({ page }) => {
    await blockExternalRequests(page);
    await setBuildVersion(page, BETA);
  });

  test('shows the notice with a link to the stable editor in the practice editor, readable in both themes', async ({
    page,
  }) => {
    await new EditorApp(page).openCasualFresh();
    await expectNotice(page, 'https://typedcode.dev/');
    await expectAccessibleInBothThemes(page);
  });

  for (const flow of ['class', 'assignment', 'exam'] as const) {
    test(`shows the notice in the ${flow} workspace`, async ({ page }) => {
      let visited = false;
      await walkTour(page, flow, async (screen) => {
        if (screen !== `${flow}-ready`) return;
        visited = true;
        await expectNotice(page, 'https://typedcode.dev/');
      });
      expect(visited).toBe(true);
    });
  }

  test('shows the notice without the link below the Safe Exam Browser entry', async ({ page }) => {
    await page.goto('/seb/casual');
    await new EditorApp(page).waitReady();
    await expectNotice(page, null);
  });

  test('shows the notice in the verification app, also with a result on the screen', async ({ page }) => {
    const screens: string[] = [];
    await walkTour(page, 'verify', async (screen) => {
      screens.push(screen);
      await expectNotice(page, 'https://verify.typedcode.dev/');
    });
    expect(screens).toEqual([
      'verify-initial',
      'verify-result',
      'verify-replay-candidates',
      'verify-operations',
      'verify-evidence',
      'verify-class-materials',
      'verify-submissions',
    ]);
    await expectAccessibleInBothThemes(page);
  });

  test('shows the notice in the authoring app', async ({ page }) => {
    await page.goto(authorUrl());
    await waitForAuthorHook(page);
    await expectNotice(page, 'https://author.typedcode.dev/');
    await expectAccessibleInBothThemes(page);
  });
});

for (const { name, version } of [
  { name: 'a release build', version: '2027.2.0' },
  { name: 'a build without a version', version: null },
]) {
  test(`${name} has no notice in any of the three apps`, async ({ page }) => {
    await blockExternalRequests(page);
    if (version) await setBuildVersion(page, version);
    const notice = page.locator('[data-release-channel]');

    await new EditorApp(page).openCasualFresh();
    await expect(notice).toHaveCount(0);

    await new VerifyWebApp(page).open('fast');
    await expect(notice).toHaveCount(0);

    await page.goto(authorUrl());
    await waitForAuthorHook(page);
    await expect(notice).toHaveCount(0);
  });
}
