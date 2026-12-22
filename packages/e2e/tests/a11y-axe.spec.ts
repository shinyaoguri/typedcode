import { test, expect, type Page } from '@playwright/test';
import { diffA11y, expectNoNewA11yViolations, scanA11y, scanContrast } from './helpers/a11y.js';
import { EditorApp } from './helpers/app.js';
import { writeFrozenProof, writeFrozenProofV2 } from './helpers/frozenProofs.js';
import { statusbarStates } from './helpers/statusbarStates.js';
import { FLOW_SCREENS, TOUR_FLOWS, blockExternalRequests, settle, walkTour } from './helpers/uiTour.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * a11y の退行検査 (#728 / #346 PR 6)。対象画面 (helpers/uiTour.ts) を明暗の両方のテーマで巡り、各画面に axe をかけて、
 * 既知違反の基準 (helpers/a11yBaseline.ts) から増えていないことを見る。
 *
 * 基準は表示言語 en で取ったものなので、表示言語は en に固定する (基準の selector は title の文言に依存しない。#739)。
 * axe が通ることはスクリーンリーダーで実際に操作できることの確認ではない (#305。docs は packages/e2e/README.md)。
 *
 * `helpers/uiTour.ts` の `walkTour` が対象画面 (各モードの ready・About・共通ダイアログ・検証 Web の初期 / 結果) を巡る
 * (localhost 以外への通信は止める)。基準は rule + セレクタ + 画面 + Issue で持つ (`helpers/a11yBaseline.ts`)。
 * 負の対照を 1 本持つ (aria-label と dialog role を外すと新規違反として報告される)。
 * 基準の作り直しは README の「a11y・i18n・レイアウトの検査」。
 *
 * 巡回が通らない状態は、文字のコントラスト (color-contrast) だけを測る (#971): ステータスバーの保存と実行環境の状態
 * (帯の色が変わるモードごと。helpers/statusbarStates.ts) と、検証 Web の結果カード (バッジと、イベントへ移る番号のボタン)。
 * どちらも、axe が測れずに (incomplete で) 緑になっていないことも確かめる。
 */

test.use({ locale: 'en-US' });

for (const theme of ['light', 'dark'] as const) {
  test.describe(`${theme} theme`, () => {
    // OS の配色の設定で選ぶ (テーマを保存していない利用者と同じ経路。shared の BaseThemeManager)。ダイアログが開いていて
    // 設定メニューを押せない画面も巡るので、メニューの切替 (scenarios/theme-locale.spec.ts) は使わない
    test.use({ colorScheme: theme });

    const expectTheme = (page: Page) => expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    for (const flow of TOUR_FLOWS) {
      test(`${flow} (${theme}): no axe violation beyond the known baseline on ${FLOW_SCREENS[flow].join(', ')}`, async ({
        page,
      }) => {
        await walkTour(page, flow, async (screen) => {
          await expectTheme(page);
          await expectNoNewA11yViolations(page, screen);
        });
      });
    }

    for (const mode of ['casual', 'class', 'assignment', 'exam'] as const) {
      test(`${mode} (${theme}): the status bar text stays readable in every save and runtime state`, async ({
        page,
      }) => {
        const app = new EditorApp(page);
        if (mode === 'casual') {
          await blockExternalRequests(page);
          await app.openCasualFresh();
        } else {
          // この 3 つの流れは、編集できる画面で終わる
          await walkTour(page, mode, async () => {});
        }
        await expectTheme(page);
        await app.waitForSynced();

        for (const state of statusbarStates(app)) {
          await test.step(state.name, async () => {
            await expect(async () => {
              await state.enter();
              await settle(page);
              const { violations, measured } = await scanContrast(page, '.statusbar');
              // 測っている間にアプリが状態を書き戻していたら、測り直す
              expect(await state.holds()).toBe(true);
              expect.soft(violations, `${state.name}: too little contrast`).toEqual([]);
              expect
                .soft(
                  measured.some((html) => html.includes(`id="${state.textId}"`)),
                  `${state.name}: axe measured #${state.textId}`
                )
                .toBe(true);
            }).toPass({ timeout: 30_000 });
          });
        }
      });
    }

    test.describe('result cards', () => {
      // カードは内側でスクロールする箱の中にあり、箱の外に隠れた分を axe は測らない。すべて収まる高さで見る
      test.use({ viewport: { width: 1280, height: 6000 } });

      test(`verify (${theme}): the text of the result cards stays readable in every badge state`, async ({ page }) => {
        const outDir = test.info().outputPath('frozen');
        const paths = {
          // 操作の記録の番号のボタンと、成功・未評価のバッジ
          'v2_proof.json': writeFrozenProofV2(outDir, 'v2_proof.json'),
          // 注意のバッジと、分析の根拠へ移るボタン
          'exam_proof.json': writeFrozenProof('exam', outDir, 'exam_proof.json'),
          // 失敗のバッジ
          'broken_proof.json': writeFrozenProofV2(outDir, 'broken_proof.json', (proof) => {
            const edited = proof.proof.events.find((event) => event.type === 'contentChange') as unknown as {
              edit: { kind: string };
            };
            edited.edit.kind = 'suggest';
          }),
        };
        const web = new VerifyWebApp(page);
        await web.open('fast');
        await expectTheme(page);
        await web.load(Object.values(paths));

        const badgeStates = new Set<string>();
        for (const name of Object.keys(paths)) {
          await web.readVerdict(name);
          for (const header of await page.locator('.result-card:not(.expanded) > .result-card-header').all()) {
            if (await header.isVisible()) await header.click();
          }
          await settle(page);

          const badges = page.locator('.result-card-badge:visible');
          const jumps = page.locator('.process-moment-jump:visible');
          const { violations, measured } = await scanContrast(page);
          expect.soft(violations, `${name}: too little contrast`).toEqual([]);
          const measuredWith = (className: string) => measured.filter((html) => html.includes(`class="${className}`));
          expect.soft(measuredWith('result-card-badge'), `${name}: every badge`).toHaveLength(await badges.count());
          expect.soft(measuredWith('process-moment-jump'), `${name}: every jump`).toHaveLength(await jumps.count());
          expect(await jumps.count(), `${name}: jump buttons are shown`).toBeGreaterThan(0);
          // 再生して見る場所の候補 (#1019) の文字も測っている
          await expect(
            page.locator('.replay-candidate-details').first(),
            `${name}: candidates are shown`
          ).toBeVisible();
          for (const className of await badges.evaluateAll((els) => els.map((el) => el.className))) {
            badgeStates.add(className.replace('result-card-badge ', ''));
          }
        }
        expect([...badgeStates].sort()).toEqual(['error', 'pending', 'success', 'warning']);
      });
    });
  });
}

// 負の対照: 検査が効いていること。About ダイアログの閉じるボタンから名前 (aria-label) を、ダイアログから
// role を外すと、どちらも基準に無い新しい違反として拾われる。
test('the axe check reports a dropped aria-label and a dropped dialog role as new violations', async ({ page }) => {
  await blockExternalRequests(page);
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await page.locator('#settings-btn').click();
  await page.locator('#about-btn').click();
  await page.locator('.modal-about[role="dialog"]').waitFor({ state: 'visible' });
  await settle(page);
  expect(
    diffA11y('casual-about', await scanA11y(page)).unexpected,
    'the unmodified dialog is within the baseline'
  ).toEqual([]);

  const closeBtn = page.locator('.modal-about .modal-close-btn');
  const label = await closeBtn.getAttribute('aria-label');
  await closeBtn.evaluate((el) => el.removeAttribute('aria-label'));
  const unnamed = diffA11y('casual-about', await scanA11y(page)).unexpected;
  expect(unnamed.map((v) => `${v.rule} ${v.target}`)).toContain('button-name .modal-close-btn');
  await closeBtn.evaluate((el, value) => el.setAttribute('aria-label', value), label ?? '');

  // role の無い div に aria-modal / aria-labelledby が残る (= dialog として読み上げられない)
  await page.locator('.modal-about[role="dialog"]').evaluate((el) => el.removeAttribute('role'));
  const roleless = diffA11y('casual-about', await scanA11y(page)).unexpected;
  expect(roleless.map((v) => `${v.rule} ${v.target}`)).toContain('aria-allowed-attr .modal-about');
});
