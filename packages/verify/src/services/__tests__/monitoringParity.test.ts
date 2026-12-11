/**
 * 監視の記録の Web / CLI パリティ (#722 / ADR-0061)。
 *
 * verify-cli は ZIP の画像を shared の `checkScreenshotArtifacts` で判定して `summarizeMonitoringEvidence` に渡す。
 * Web は読込時の per-image 判定 (`VerifyScreenshot`) を `summarizeTabMonitoring` で同じ要約に写す。同じ材料から
 * 同じ要約 (画像の帰属・欠損・改ざん・共有の空白) が出ることを固定する。Web は表示だけで受理の判定を持たない。
 */

import { describe, expect, it } from 'vitest';
import {
  checkScreenshotArtifacts,
  collectChainImageHashes,
  sha256HexOfBytes,
  summarizeMonitoringEvidence,
  toMonitoringScreenshotInput,
  type StoredEvent,
} from '@typedcode/shared';
import { summarizeTabMonitoring } from '../screenshotSummary.js';
import type { VerifyScreenshot } from '../../types.js';

const enc = new TextEncoder();

function ev(type: string, timestamp: number, data: unknown = null): StoredEvent {
  return { type, timestamp, data } as unknown as StoredEvent;
}

interface Shot {
  filename: string;
  imageHash: string;
  bytes: Uint8Array | null;
}

/** CLI と同じ経路 (shared の per-entry 判定) で要約する */
async function cliEvidence(events: StoredEvent[], shots: Shot[] | undefined) {
  if (!shots) return summarizeMonitoringEvidence({ events, screenshots: undefined });
  const entries = await checkScreenshotArtifacts({
    entries: shots.map(({ filename, imageHash }) => ({ filename, imageHash })),
    getImageBytes: async (name) => shots.find((s) => s.filename === name)?.bytes ?? null,
    chainImageHashes: collectChainImageHashes([events]),
  });
  return summarizeMonitoringEvidence({ events, screenshots: toMonitoringScreenshotInput(entries) });
}

/** Web の読込時の判定を模して VerifyScreenshot を組み、Web の経路で要約する */
async function webEvidence(events: StoredEvent[], shots: Shot[] | undefined) {
  if (!shots) return summarizeTabMonitoring({ screenshots: undefined, events });
  const chain = collectChainImageHashes([events]);
  const screenshots: VerifyScreenshot[] = [];
  for (const s of shots) {
    const verified = s.bytes !== null && (await sha256HexOfBytes(s.bytes)) === s.imageHash;
    screenshots.push({
      id: s.filename,
      filename: s.filename,
      imageHash: s.imageHash,
      verified,
      missing: s.bytes === null,
      tampered: s.bytes !== null && (!verified || (chain.size > 0 && !chain.has(s.imageHash))),
    } as VerifyScreenshot);
  }
  return summarizeTabMonitoring({ screenshots, events });
}

const IMG_1 = enc.encode('one');
const IMG_2 = enc.encode('two');

describe('monitoring evidence parity between verify-cli and the Web (#722)', async () => {
  const h1 = await sha256HexOfBytes(IMG_1);
  const h2 = await sha256HexOfBytes(IMG_2);
  const h3 = await sha256HexOfBytes(enc.encode('three'));
  const monitored = [
    ev('screenShareStart', 0),
    ev('screenshotCapture', 10, { imageHash: h1 }),
    ev('screenShareStop', 20, { reason: 'user_stopped' }),
    ev('screenShareStart', 3000),
    ev('screenshotCapture', 3010, { imageHash: h2 }),
    ev('contentChange', 5000, 'a'),
  ];

  const cases: Array<[string, StoredEvent[], Shot[] | undefined]> = [
    [
      'an intact export',
      monitored,
      [
        { filename: '1.jpg', imageHash: h1, bytes: IMG_1 },
        { filename: '2.jpg', imageHash: h2, bytes: IMG_2 },
      ],
    ],
    ['a proof JSON alone', monitored, undefined],
    ['stripped screenshots', monitored, []],
    // manifest はあるが entry が 0 件。CLI も Web も shared の toMonitoringScreenshotInput で manifest 無しと同じに数える
    ['an empty manifest', monitored, []],
    [
      'a missing image file',
      monitored,
      [
        { filename: '1.jpg', imageHash: h1, bytes: IMG_1 },
        { filename: '2.jpg', imageHash: h2, bytes: null },
      ],
    ],
    [
      'a swapped image',
      monitored,
      [
        { filename: '1.jpg', imageHash: h1, bytes: IMG_1 },
        { filename: '2.jpg', imageHash: h2, bytes: enc.encode('swapped') },
      ],
    ],
    [
      'an image backed only by another proof',
      monitored,
      [
        { filename: '1.jpg', imageHash: h1, bytes: IMG_1 },
        { filename: '3.jpg', imageHash: h3, bytes: enc.encode('three') },
      ],
    ],
    // 離脱と撮影の間隔 (#724): 短い往復・撮影の付かない離脱・共有していない間の離脱・知らない契機
    [
      'short round trips while sharing',
      [
        ev('screenShareStart', 0),
        ev('screenshotCapture', 10, { imageHash: h1, captureType: 'periodic' }),
        ev('focusChange', 1000, { focused: false }),
        ev('screenshotCapture', 1050, { imageHash: h2, captureType: 'focusLost' }),
        ev('focusChange', 2000, { focused: true }),
        ev('focusChange', 2100, { focused: false }),
        ev('focusChange', 2200, { focused: true }),
        ev('screenShareStop', 9000, { reason: 'user_stopped' }),
        ev('focusChange', 9100, { focused: false }),
        ev('focusChange', 9200, { focused: true }),
        ev('screenShareStart', 20000),
        ev('focusChange', 21000, { focused: false }),
        ev('focusChange', 29000, { focused: true }),
        ev('screenshotCapture', 29100, { imageHash: h1, captureType: 'someFutureTrigger' }),
      ],
      [
        { filename: '1.jpg', imageHash: h1, bytes: IMG_1 },
        { filename: '2.jpg', imageHash: h2, bytes: IMG_2 },
      ],
    ],
    ['a refused share', [ev('screenShareOptOut', 0, { reason: 'user_choice' }), ev('contentChange', 100, 'a')], []],
  ];

  it.each(cases)('produces the same summary for %s', async (_name, events, shots) => {
    expect(await webEvidence(events, shots)).toEqual(await cliEvidence(events, shots));
  });

  it('shows the short round trips and the absence without a capture on both sides (#724)', async () => {
    const [, events, shots] = cases.find(([name]) => name === 'short round trips while sharing')!;

    for (const evidence of [await webEvidence(events, shots), await cliEvidence(events, shots)]) {
      expect(evidence.observation).toEqual({
        absences: 3,
        shortAbsences: 2,
        shortAbsenceTotalMs: 1100,
        absencesWithoutCapture: 1,
        longestCaptureIntervalMs: 9100,
      });
    }
  });
});
