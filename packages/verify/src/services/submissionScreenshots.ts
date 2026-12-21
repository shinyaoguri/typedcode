/**
 * submissionScreenshots - Worker が読んだ提出物 (ZIP) の画像の照合を、表示の形 (`VerifyScreenshot`) に写す (#1264)。
 *
 * 照合 (ハッシュの一致・チェーンの裏付け・欠損) は verifier が提出物の単位で出した値 (`ReadableSubmissionReading.screenshots`) を
 * そのまま使い、ここでは判定しない (verify-cli と同じ結論にするため)。撮影の時刻・種類・画面の情報など表示だけの欄は、verifier が
 * 読まない manifest の entry から取る。verifier は manifest の entry のうち `filename` と `imageHash` が文字列のものだけを
 * manifest の順に照合するので、同じ選び方で並べた entry と同じ位置で対にする。
 */

import type { ScreenshotManifestEntry, VerifyScreenshot } from '../types.js';
import { normalizeScreenshotManifest } from './screenshotManifest.js';
import type { ReadableSubmissionReading } from './submissionReading.js';

/** manifest の entry のうち、verifier が照合するもの (`filename` と `imageHash` が文字列) を manifest の順に */
function checkedManifestEntries(manifestText: string | undefined): ScreenshotManifestEntry[] {
  if (manifestText === undefined) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestText);
  } catch {
    return [];
  }
  const entries: unknown[] = normalizeScreenshotManifest(parsed)?.screenshots ?? [];
  return entries.filter((entry): entry is ScreenshotManifestEntry => {
    const claim = entry as { filename?: unknown; imageHash?: unknown } | null;
    return typeof claim?.filename === 'string' && typeof claim.imageHash === 'string';
  });
}

/**
 * 提出物の画像の照合を、タブとチャートが読む `VerifyScreenshot` の列にする (verifier の照合の順)。
 * `verified` はハッシュが一致しチェーンの裏付けもある (verifier の `verified`) ときだけ true。画像の本体は verifier が照合した
 * バイト列。`manifestText` は提出物の `screenshots/manifest.json` の中身 (表示の欄を取る。無ければ表示の欄は空)
 */
export function screenshotsOfReading(
  reading: ReadableSubmissionReading,
  manifestText: string | undefined
): VerifyScreenshot[] {
  const checks = reading.screenshots?.checks ?? [];
  if (checks.length === 0) return [];
  const manifest = checkedManifestEntries(manifestText);
  const images = new Map(reading.screenshots!.images.map((image) => [image.filename, image.bytes]));

  return checks.map((check, i) => {
    const claimed = manifest[i];
    // 読み方 (BOM など) の違いで並びがずれたら、表示の欄を取らない (照合の値は verifier のまま)
    const entry = (
      claimed?.filename === check.filename && claimed.imageHash === check.imageHash ? claimed : { index: i }
    ) as ScreenshotManifestEntry;
    const shown = {
      // ユニークIDとしてマニフェストのindexを使用（eventSequenceは重複の可能性あり）
      id: `ss-${entry.index}`,
      filename: check.filename,
      imageHash: check.imageHash,
      captureType: entry.captureType,
      eventSequence: entry.eventSequence,
      timestamp: entry.timestamp,
      imageUrl: null, // 遅延読み込み
      displayInfo: entry.displayInfo,
      fileSizeBytes: entry.fileSizeBytes,
    };
    if (check.status === 'missing') return { ...shown, imageBlob: null, verified: false, missing: true };
    const bytes = images.get(check.filename);
    return {
      ...shown,
      imageBlob: bytes ? new Blob([bytes as BlobPart]) : null,
      verified: check.status === 'verified',
      missing: false,
      tampered: check.status === 'tampered',
    };
  });
}
