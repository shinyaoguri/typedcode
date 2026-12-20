/**
 * 書き出す証明から、撮影の記録を集める (#1181 / #1215)。ZIP に入れる画像は、この記録に当たるものだけ。
 */

import type { ScreenshotCaptureData, StoredEvent } from '@typedcode/shared';
import type { RecordedCapture } from '../services/ScreenshotStorageService.js';

/**
 * 全 proof の `screenshotCapture` の記録。同じ撮影を複数のタブが記録していれば、その数だけ入る。
 *
 * ハッシュの読み方は、検証側の `collectChainImageHashes` とそろえる。ここで拾わない記録の画像は、検証で欠落になる。
 */
export function collectRecordedCaptures(eventsList: readonly (readonly StoredEvent[])[]): RecordedCapture[] {
  return eventsList.flat().flatMap((event) => {
    if (event.type !== 'screenshotCapture') return [];
    const { imageHash, storageKey } = (event.data ?? {}) as Partial<ScreenshotCaptureData>;
    if (typeof imageHash !== 'string' || imageHash.length === 0) return [];
    return [{ imageHash, storageKey: typeof storageKey === 'string' ? storageKey : undefined }];
  });
}
