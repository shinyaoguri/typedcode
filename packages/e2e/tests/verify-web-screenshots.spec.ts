import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { writeFrozenProof } from './helpers/frozenProofs.js';
import { png } from './helpers/png.js';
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
/** 1 つの提出物の撮影の件数。グラフの点が横一列に隙間なく並び、縦に 1 本なぞれば必ず当たる */
const CAPTURES = 24;

/** 凍結 proof 1 件と、幅 `width` の画像を撮影 `CAPTURES` 件ぶん指す manifest を入れた提出物の ZIP */
async function submissionZip(stem: string, width: number): Promise<string> {
  const outDir = test.info().outputPath('submissions');
  const proofPath = writeFrozenProof('casual', outDir, `${stem}_proof.json`);
  const proof = readFileSync(proofPath, 'utf-8');
  const { events } = (JSON.parse(proof) as { proof: { events: Array<{ timestamp: number }> } }).proof;
  const image = png(width, 3);
  const zip = new JSZip();
  zip.file(`${stem}_proof.json`, proof);
  zip.file('screenshots/shot.png', image);
  zip.file(
    'screenshots/manifest.json',
    JSON.stringify({
      version: '1.0',
      exportedAt: '2026-01-01T00:00:00.000Z',
      totalScreenshots: CAPTURES,
      screenshots: Array.from({ length: CAPTURES }, (_, index) => ({
        index,
        filename: 'shot.png',
        imageHash: createHash('sha256').update(image).digest('hex'),
        captureType: 'periodic',
        eventSequence: 1,
        timestamp: (events.at(-1)!.timestamp * index) / (CAPTURES - 1),
        createdAt: 0,
        displayInfo: { width, height: 3, devicePixelRatio: 1 },
        fileSizeBytes: image.length,
      })),
    })
  );
  const zipPath = `${outDir}/${stem}.zip`;
  writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }));
  return zipPath;
}

/** 統合グラフの上を縦になぞって、スクリーンショットの重ね表示が出る点 (画面の座標) を探す */
async function findScreenshotPoint(page: Page): Promise<{ x: number; y: number }> {
  const canvas = page.locator('#integrated-chart');
  await canvas.scrollIntoViewIfNeeded();
  const scan = () =>
    canvas.evaluate(async (el) => {
      const overlay = document.querySelector('.screenshot-preview-overlay')!;
      const box = el.getBoundingClientRect();
      const x = box.left + box.width / 2;
      for (let y = box.top + 2; y < box.bottom; y += 4) {
        el.dispatchEvent(new MouseEvent('mousemove', { clientX: x, clientY: y, bubbles: true }));
        // Chart.js はマウスの動きを次のフレームで処理する
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (overlay.classList.contains('visible')) return { x, y };
      }
      return null;
    });
  // 描いた直後は点が動いて (Chart.js のアニメーション) 当たらないことがあるので、出るまでなぞり直す
  let point: { x: number; y: number } | null = null;
  await expect
    .poll(async () => (point = await scan()), { message: '統合グラフにスクリーンショットの点がある' })
    .not.toBeNull();
  return point!;
}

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
  await web.load([await submissionZip('alice', 4)]);
  await web.load([await submissionZip('bob', 7)]);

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
