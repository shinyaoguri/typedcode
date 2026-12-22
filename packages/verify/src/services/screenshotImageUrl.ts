/**
 * スクリーンショットの画像の Object URL (#1284)。
 *
 * 画像の持ち主はタブの `screenshots` で、URL は画像 (`VerifyScreenshot`) に付けて使い回す。ID (`ss-<manifest の index>`) は
 * 提出物をまたいで重なるので、ID で引く表は持たない (別の提出物の画像が出る)。解放は `VerifyTabManager` が、画像を参照する
 * タブが無くなったときに行う。
 */

import type { VerifyScreenshot } from '../types.js';

/** 画像の URL。初めて表示するときに作り、以後は同じものを返す。画像が無ければ (欠損) null */
export function screenshotImageUrl(screenshot: VerifyScreenshot): string | null {
  if (!screenshot.imageBlob) return null;
  screenshot.imageUrl ??= URL.createObjectURL(screenshot.imageBlob);
  return screenshot.imageUrl;
}

/** 画像の URL を解放する。同じ画像をまた表示するときは作り直される */
export function releaseScreenshotImageUrl(screenshot: VerifyScreenshot): void {
  if (!screenshot.imageUrl) return;
  URL.revokeObjectURL(screenshot.imageUrl);
  screenshot.imageUrl = null;
}
