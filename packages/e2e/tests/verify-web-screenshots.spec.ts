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
 */

test.use({ viewport: { width: 1280, height: 800 } });

const PREVIEW = '.screenshot-preview-overlay.visible .screenshot-preview-image';
const LIGHTBOX = '.lightbox-overlay.active .lightbox-image';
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
