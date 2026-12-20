/**
 * ZIP の README (ja / en) に載せる `screenshots/manifest.json` の例。
 *
 * README に JSON を手で書くと、実物の形が変わっても気付けない (実物と違う形のまま残っていた。#1236)。明細の型を満たす値から
 * 作り、形がずれたら型検査で落とす。値も実際に出るものにする (ファイル名の時刻は `createdAt` と同じ時刻)。
 */

import type { ScreenshotManifest } from '@typedcode/shared';

const MANIFEST_EXAMPLE: ScreenshotManifest = {
  version: '1.0',
  exportedAt: '2025-01-15T11:00:00.000Z',
  totalScreenshots: 1,
  screenshots: [
    {
      index: 0,
      filename: 'screenshot_000000_2025-01-15T10-30-00-000Z.jpg',
      imageHash: '5f2a8c3d...',
      captureType: 'periodic',
      eventSequence: 0,
      timestamp: 123456.789,
      createdAt: Date.parse('2025-01-15T10:30:00.000Z'),
      displayInfo: { width: 1920, height: 1080, devicePixelRatio: 2, displaySurface: 'monitor' },
      fileSizeBytes: 45678,
    },
  ],
};

export const README_MANIFEST_EXAMPLE = JSON.stringify(MANIFEST_EXAMPLE, null, 2);
