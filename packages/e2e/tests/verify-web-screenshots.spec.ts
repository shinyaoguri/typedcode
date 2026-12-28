import { test, expect, type Page } from '@playwright/test';
import { findScreenshotPoint, writeScreenshotSubmission } from './helpers/screenshotSubmission.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * 検証 Web の統合グラフから開くスクリーンショットが、表示中のタブの提出物のものであること (#1284)。
 *
 * 以前は画面全体で 1 つの置き場が画像を持ち、最後に開いた提出物のものへ置き換わっていたので、2 人分の ZIP を続けて開くと、
 * 前の学生のグラフに後の学生の画像が重なった。2 つの ZIP の画像は ID (manifest の index)・ファイル名・時刻をすべて同じにし、
 * 幅だけを変えて、画面に出た画像を `naturalWidth` で見分ける (画像が本当に読めたことも、これで見る)。
 *
 * 本物の Chart.js の点にマウスを載せて重ね表示を、クリックしてライトボックスを出す。点の座標は、グラフの上をなぞって重ね表示が
 * 出た所を使う (凍結 proof の記録なので毎回同じだが、寸法の計算を写さない)。検証は fast (不変条件 4)。
 *
 * 重ね表示が閉じることも見る (#1401)。Chart.js はプロット領域の外のイベントを onHover に渡さないので、点の上から外へ 1 度で
 * 動かしたときに残っていた。動かし方は Chart.js の実物が要るので、ここで見る。
 */

test.use({ viewport: { width: 1280, height: 800 } });

const PREVIEW = '.screenshot-preview-overlay.visible .screenshot-preview-image';
const LIGHTBOX = '.lightbox-overlay:not(.hidden) .lightbox-image';
/** `selector` の画像が読み込みを終えたときの幅になるのを待つ */
async function expectImageWidth(page: Page, selector: string, width: number): Promise<void> {
  await expect
    .poll(() => page.locator(selector).evaluate((el: HTMLImageElement) => (el.complete ? el.naturalWidth : -1)))
    .toBe(width);
}

test('#1284: 2 つの提出物を続けて開いて前のタブに戻ると、グラフから出る画像はそのタブの提出物のものになる', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([await writeScreenshotSubmission('alice', 4)]);
  await web.load([await writeScreenshotSubmission('bob', 7)]);

  for (const [name, width] of [
    ['alice_proof.json', 4],
    ['bob_proof.json', 7],
    ['alice_proof.json', 4],
  ] as const) {
    await web.readVerdict(name);
    await web.clickChartTab('integrated');
    await expect.poll(() => web.chartDrawnEvents('integrated')).not.toBeNull();

    const point = await findScreenshotPoint(page);
    await page.mouse.move(point.x, point.y);
    await expectImageWidth(page, PREVIEW, width);

    await page.mouse.click(point.x, point.y);
    await expectImageWidth(page, LIGHTBOX, width);
    await page.keyboard.press('Escape');
    await expect(page.locator('.lightbox-overlay')).toBeHidden();
  }
  expect(errors).toEqual([]);
});

test.describe('#1401: 点の上から外へ 1 度で動かすと、重ね表示が閉じる', () => {
  for (const [name, target] of [
    ['グラフの外', async () => ({ x: 0, y: 0 })],
    [
      '軸の上 (canvas の中で、プロット領域の外)',
      async (page: Page) => {
        const box = (await page.locator('#integrated-chart').boundingBox())!;
        return { x: box.x + 2, y: box.y + box.height / 2 };
      },
    ],
  ] as const) {
    test(name, async ({ page }) => {
      const web = new VerifyWebApp(page);
      await web.open('fast');
      await web.load([await writeScreenshotSubmission('alice', 4)]);
      await web.readVerdict('alice_proof.json');
      await web.clickChartTab('integrated');
      await expect.poll(() => web.chartDrawnEvents('integrated')).not.toBeNull();
      const point = await findScreenshotPoint(page);
      await page.mouse.move(point.x, point.y);
      await expect(page.locator(PREVIEW)).toBeVisible();

      const { x, y } = await target(page);
      await page.mouse.move(x, y);

      await expect(page.locator('.screenshot-preview-overlay')).toBeHidden();
    });
  }
});
