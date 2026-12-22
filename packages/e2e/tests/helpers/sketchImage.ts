import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { saveDownload } from './scenario.js';

/**
 * p5.js の描画の「画像を保存」(#1297) を押して、ダウンロードした PNG の名前・寸法・画素を読む。
 *
 * PNG はページの中で展開する (`createImageBitmap`。CSP に触れない)。`p5-sketch.spec.ts` と `production-build.spec.ts` が使う。
 */

export const SAVE_IMAGE_BUTTON = '#drawing-panel [data-action="save-image"]';

/** 8×8 の橙 (255, 102, 0) の PNG。素材として読ませる */
export const ORANGE_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAE0lEQVQI12P8n8aAFTAxMAwlCQAcNAF1YIk3KQAAAABJRU5ErkJggg==';

export interface SavedSketchImage {
  name: string;
  size: [width: number, height: number];
  /** 頼んだ点の色 (RGBA) */
  pixels: number[][];
}

export async function saveSketchImage(
  page: Page,
  points: readonly [x: number, y: number][]
): Promise<SavedSketchImage> {
  const downloading = page.waitForEvent('download');
  await page.locator(SAVE_IMAGE_BUTTON).click();
  const download = await downloading;
  const bytes = [...(await readFile(await saveDownload(download)))];
  const image = await page.evaluate(
    async ({ bytes, points }) => {
      const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return {
        size: [bitmap.width, bitmap.height] as [number, number],
        pixels: points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]),
      };
    },
    { bytes, points: points.map(([x, y]) => [x, y] as const) }
  );
  return { name: download.suggestedFilename(), ...image };
}
