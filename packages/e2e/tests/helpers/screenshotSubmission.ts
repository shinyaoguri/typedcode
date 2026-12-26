import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { writeFrozenProof } from './frozenProofs.js';
import { png } from './png.js';

/**
 * スクリーンショットの入った提出物の ZIP を作り、検証 Web の統合グラフの上でその点を探す
 * (verify-web-screenshots / verify-web-dialog-a11y と、画面の巡回 uiTour.ts、撮影の shots.spec.ts が使う)。
 */

/** 1 つの提出物の撮影の件数。グラフの点が横一列に隙間なく並び、縦に 1 本なぞれば必ず当たる */
const CAPTURES = 24;

interface SubmissionOptions {
  /** 画像の高さ */
  height?: number;
  /** 入れる proof を書き出し、そのパスを返す (既定は `typing-proof@2` の `casual`) */
  writeProof?: (outDir: string, outName: string) => string;
}

/** 凍結 proof 1 件と、幅 `width` の画像を撮影 `CAPTURES` 件ぶん指す manifest を入れた提出物の ZIP */
export async function writeScreenshotSubmission(
  stem: string,
  width: number,
  { height = 3, writeProof = (dir, name) => writeFrozenProof('casual', dir, name) }: SubmissionOptions = {}
): Promise<string> {
  const outDir = test.info().outputPath('submissions');
  const proofName = `${stem}_proof.json`;
  const proof = readFileSync(writeProof(outDir, proofName), 'utf-8');
  const { events } = (JSON.parse(proof) as { proof: { events: Array<{ timestamp: number }> } }).proof;
  const image = png(width, height);
  const zip = new JSZip();
  zip.file(proofName, proof);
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
        displayInfo: { width, height, devicePixelRatio: 1 },
        fileSizeBytes: image.length,
      })),
    })
  );
  const zipPath = `${outDir}/${stem}.zip`;
  writeFileSync(zipPath, await zip.generateAsync({ type: 'nodebuffer' }));
  return zipPath;
}

/** 統合グラフの上を縦になぞって、スクリーンショットの重ね表示が出る点 (画面の座標) を探す */
export async function findScreenshotPoint(page: Page): Promise<{ x: number; y: number }> {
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
        // 枠の外に隠れた点は、重ね表示が出ても押せない
        if (overlay.classList.contains('visible') && document.elementFromPoint(x, y) === el) return { x, y };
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

/** 表示中の結果の統合グラフから、スクリーンショットの拡大表示を開く */
export async function openScreenshotLightbox(page: Page): Promise<void> {
  const point = await findScreenshotPoint(page);
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('.lightbox-overlay')).toHaveClass(/(^| )active( |$)/);
  // 点の上に残ったポインタで重ね表示が出ないように、グラフから外す
  await page.mouse.move(0, 0);
}
