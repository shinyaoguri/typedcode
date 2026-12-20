// @vitest-environment happy-dom
/**
 * ScreenCaptureService の離脱・復帰の撮影のテスト (#724)。
 *
 * 短い往復が遅延タイマーの取り消しだけで観測対象から外れないこと、撮影中・上限・共有の停止をまたいだ要求が
 * 溜まらず・別の共有の記録へ混ざらないことを、fake timer で確かめる。getDisplayMedia・video・canvas は
 * ブラウザの部品なので差し替え、JPEG への変換 (toBlob) にかかる時間だけをテストが決める。撮影の失敗の理由 (#1143) も
 * 同じ差し替えで確かめる。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenshotCaptureType } from '@typedcode/shared';
import { ScreenCaptureService, type CaptureFailureReason } from '../ScreenCaptureService.js';

/** toBlob にかかる時間 (ミリ秒) */
let encodeMs = 0;
/** toBlob が返すもの。null は変換の失敗 */
let encode: () => Blob | null = () => new Blob(['img']);
let endStream: () => void = () => undefined;
/** 共有中の画面の大きさ。0 はフレームがまだ無い */
let frameSize = { width: 1280, height: 720 };
let drawImage: () => void = () => undefined;

function fakeStream(): MediaStream {
  const listeners: Array<() => void> = [];
  const track = {
    getSettings: () => ({ displaySurface: 'monitor', ...frameSize }),
    addEventListener: (_type: string, listener: () => void) => listeners.push(listener),
    stop: () => undefined,
  };
  endStream = () => {
    for (const listener of listeners) listener();
  };
  return { getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
}

function installBrowserFakes(): void {
  vi.stubGlobal('navigator', {
    ...navigator,
    mediaDevices: { getDisplayMedia: vi.fn(async () => fakeStream()) },
  });
  const realCreate = document.createElement.bind(document);
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string) => {
    if (tag === 'video') {
      const video = {
        play: async () => undefined,
        set onloadedmetadata(handler: () => void) {
          queueMicrotask(handler);
        },
      };
      return video;
    }
    if (tag === 'canvas') {
      return {
        getContext: () => ({ drawImage: () => drawImage() }),
        toBlob: (callback: (blob: Blob | null) => void) => {
          const blob = encode();
          if (encodeMs === 0) callback(blob);
          else setTimeout(() => callback(blob), encodeMs);
        },
      };
    }
    return realCreate(tag);
  }) as typeof document.createElement);
  // 本物の digest は Node のスレッドで終わるので、fake timer では進まない
  vi.spyOn(crypto.subtle, 'digest').mockImplementation(async () => new ArrayBuffer(32));
}

interface Shot {
  type: ScreenshotCaptureType;
  at: number;
}

/** 共有を始め、以降の撮影を記録する。定期撮影は別に確かめるので始めない */
async function share(service = new ScreenCaptureService()): Promise<{ service: ScreenCaptureService; shots: Shot[] }> {
  const shots: Shot[] = [];
  const origin = performance.now();
  service.setCallback((_blob, _hash, type) => shots.push({ type, at: Math.round(performance.now() - origin) }));
  await expect(service.requestPermission()).resolves.toMatchObject({ granted: true });
  return { service, shots };
}

const advance = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const types = (shots: Shot[]): ScreenshotCaptureType[] => shots.map((s) => s.type);

beforeEach(() => {
  vi.useFakeTimers();
  encodeMs = 0;
  encode = () => new Blob(['img']);
  frameSize = { width: 1280, height: 720 };
  drawImage = () => undefined;
  installBrowserFakes();
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ScreenCaptureService focus-triggered captures (#724)', () => {
  it.each([0, 1_000, 4_999])('captures both the leave and the return of a %i ms round trip', async (awayMs) => {
    const { service, shots } = await share();

    service.handleFocusLost();
    await advance(awayMs);
    service.handleFocusRegained();
    await advance(30_000);

    expect(types(shots)).toEqual(['focusLost', 'focusRegained']);
  });

  it('requests the first capture at the moment of leaving instead of after the 5-second delay', async () => {
    const { service, shots } = await share();

    service.handleFocusLost();
    await advance(1);

    expect(shots).toEqual([{ type: 'focusLost', at: 0 }]);
  });

  it('keeps capturing every 5 seconds from 5,000 ms away until the return', async () => {
    const { service, shots } = await share();

    service.handleFocusLost();
    await advance(5_000);
    expect(shots).toEqual([
      { type: 'focusLost', at: 0 },
      { type: 'focusLost', at: 5_000 },
    ]);

    await advance(6_000);
    service.handleFocusRegained();
    await advance(30_000);

    expect(shots.slice(2)).toEqual([
      { type: 'focusLost', at: 10_000 },
      { type: 'focusRegained', at: 11_000 },
    ]);
  });

  it('does not capture a return that no leave preceded', async () => {
    const { service, shots } = await share();

    service.handleFocusRegained();
    await advance(10_000);

    expect(shots).toEqual([]);
  });

  it('delays a return inside the minimum interval instead of dropping it', async () => {
    const { service, shots } = await share();

    service.handleFocusLost();
    await advance(300);
    service.handleFocusRegained();
    await advance(10_000);

    expect(shots).toEqual([
      { type: 'focusLost', at: 0 },
      { type: 'focusRegained', at: 2_000 },
    ]);
  });

  it('folds the requests that arrive while the limit holds into one capture of the latest kind', async () => {
    const { service, shots } = await share();

    for (let i = 0; i < 5; i++) {
      service.handleFocusLost();
      await advance(100);
      service.handleFocusRegained();
      await advance(100);
    }
    service.handleFocusLost();
    await advance(1_500);

    expect(shots).toEqual([
      { type: 'focusLost', at: 0 },
      { type: 'focusLost', at: 2_000 },
    ]);
  });

  it('caps rapid round trips at 12 captures per minute and takes the waiting one when the window opens', async () => {
    const { service, shots } = await share();

    for (let t = 0; t < 60_000; t += 1_000) {
      if (t % 2_000 === 0) service.handleFocusLost();
      else service.handleFocusRegained();
      await advance(1_000);
    }
    expect(shots.filter((s) => s.at < 60_000)).toHaveLength(12);

    await advance(10_000);
    expect(shots.slice(12)).toEqual([{ type: 'focusRegained', at: 60_000 }]);
  });

  it('keeps the 5-second captures of a long absence even after rapid round trips used up the limit', async () => {
    const { service, shots } = await share();
    for (let i = 0; i < 12; i++) {
      service.handleFocusLost();
      await advance(1_000);
      service.handleFocusRegained();
      await advance(1_000);
    }
    const before = shots.length;

    service.handleFocusLost();
    await advance(16_000);

    expect(types(shots.slice(before))).toEqual(['focusLost', 'focusLost', 'focusLost']);
  });

  it('leaves the periodic captures outside the limit', async () => {
    const { service, shots } = await share(
      new ScreenCaptureService({ focusCaptureLimits: { minIntervalMs: 2_000, maxPerMinute: 1 } })
    );
    service.startPeriodicCapture();
    service.handleFocusLost();
    service.handleFocusRegained();
    await advance(59_000);
    service.stopPeriodicCapture();

    expect(shots.filter((s) => s.type === 'periodic').map((s) => s.at)).toEqual([0, 30_000]);
  });

  it('does not let a periodic capture delay or use up the limit of the leave that follows it', async () => {
    const { service, shots } = await share(
      new ScreenCaptureService({ focusCaptureLimits: { minIntervalMs: 2_000, maxPerMinute: 1 } })
    );
    service.startPeriodicCapture();
    await advance(1_000);
    service.handleFocusLost();
    await advance(100);

    expect(shots).toEqual([
      { type: 'periodic', at: 0 },
      { type: 'focusLost', at: 1_000 },
    ]);
  });

  it('takes one return capture after the capture in progress finishes', async () => {
    encodeMs = 3_000;
    const { service, shots } = await share();

    service.handleFocusLost();
    await advance(1_000);
    service.handleFocusRegained();
    service.handleFocusLost();
    service.handleFocusRegained();
    await advance(20_000);

    expect(shots).toEqual([
      { type: 'focusLost', at: 3_000 },
      { type: 'focusRegained', at: 6_000 },
    ]);
  });

  it('folds periodic requests that arrive during a capture into one', async () => {
    encodeMs = 1_000;
    const { service, shots } = await share();

    void service.captureNow('manual');
    void service.captureNow('periodic');
    void service.captureNow('periodic');
    await advance(10_000);

    expect(types(shots)).toEqual(['manual', 'periodic']);
  });

  it('leaves no focus timer running after the share ends while away', async () => {
    const { service, shots } = await share();
    service.handleFocusLost();
    await advance(1_000);

    endStream();
    const before = shots.length;
    await advance(30_000);

    expect(shots).toHaveLength(before);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['the share ends', () => endStream()],
    ['the service is disposed', (service: ScreenCaptureService) => service.dispose()],
  ])('discards a capture in progress when %s', async (_name, stop) => {
    encodeMs = 1_000;
    const { service, shots } = await share();
    const callback = vi.fn();
    service.setCallback(callback);
    const result = service.captureNow('focusLost');
    await advance(500);

    stop(service);
    await advance(5_000);

    await expect(result).resolves.toMatchObject({ success: false });
    expect(callback).not.toHaveBeenCalled();
    expect(shots).toEqual([]);
  });

  it('never hands a capture started in the previous share to the next share', async () => {
    encodeMs = 5_000;
    const { service } = await share();
    void service.captureNow('focusLost');
    await advance(100);
    endStream();
    encodeMs = 1_000;

    const { shots } = await share(service);
    void service.captureNow('periodic');
    await advance(20_000);

    expect(types(shots)).toEqual(['periodic']);
  });

  it('ignores the end of the previous stream after sharing again', async () => {
    const { service } = await share();
    const endPrevious = endStream;
    endPrevious();
    const { shots } = await share(service);

    endPrevious();
    void service.captureNow('manual');
    await advance(10);

    expect(service.getPermissionState()).toBe('granted');
    expect(types(shots)).toEqual(['manual']);
  });

  it('calls no callback for a failed capture and still takes the next request', async () => {
    const { service, shots } = await share();
    encode = () => null;
    service.handleFocusLost();
    await advance(2_500);
    expect(shots).toEqual([]);

    encode = () => new Blob(['img']);
    service.handleFocusRegained();
    await advance(10);

    expect(types(shots)).toEqual(['focusRegained']);
  });

  it('survives an exception while encoding the frame', async () => {
    const { service, shots } = await share();
    encode = () => {
      throw new Error('canvas lost');
    };
    service.handleFocusLost();
    await advance(2_500);

    encode = () => new Blob(['img']);
    service.handleFocusRegained();
    await advance(10);

    expect(types(shots)).toEqual(['focusRegained']);
  });
});

describe('ScreenCaptureService capture failures (#1143)', () => {
  type Failure = [ScreenshotCaptureType, CaptureFailureReason];

  async function shareReportingFailures() {
    const failures: Failure[] = [];
    const service = new ScreenCaptureService({ onFailure: (type, reason) => failures.push([type, reason]) });
    const { shots } = await share(service);
    return { service, shots, failures };
  }
  const breakDigest = (): void => {
    vi.spyOn(crypto.subtle, 'digest').mockRejectedValueOnce(new Error('digest failed'));
  };

  it.each<[string, CaptureFailureReason, () => void]>([
    ['the shared screen has no frame yet', 'frame-unavailable', () => (frameSize = { width: 0, height: 0 })],
    [
      'drawing the frame throws',
      'frame-unavailable',
      () => {
        drawImage = () => {
          throw new Error('frame lost');
        };
      },
    ],
    ['the encoder returns nothing', 'encode-failed', () => (encode = () => null)],
    [
      'the encoder throws',
      'encode-failed',
      () => {
        encode = () => {
          throw new Error('canvas lost');
        };
      },
    ],
    ['hashing the image fails', 'other', breakDigest],
  ])('reports one failure when %s, with the reason %s, and takes the next capture', async (_label, reason, fail) => {
    const { service, shots, failures } = await shareReportingFailures();
    fail();
    await service.captureNow('periodic');
    expect(failures).toEqual([['periodic', reason]]);

    frameSize = { width: 1280, height: 720 };
    drawImage = () => undefined;
    encode = () => new Blob(['img']);
    await service.captureNow('manual');

    expect(types(shots)).toEqual(['manual']);
    expect(failures).toHaveLength(1);
  });

  it.each<[string, () => Blob | null]>([
    ['would have succeeded', () => new Blob(['img'])],
    ['fails to encode', () => null],
  ])('reports share-ended when the share ends during a capture that %s', async (_label, result) => {
    encodeMs = 1_000;
    encode = result;
    const { service, failures } = await shareReportingFailures();

    void service.captureNow('focusLost');
    await advance(100);
    endStream();
    await advance(5_000);

    expect(failures).toEqual([['focusLost', 'share-ended']]);
  });

  it('reports no failure for a request merged into the capture that follows the running one', async () => {
    encodeMs = 1_000;
    const { service, shots, failures } = await shareReportingFailures();

    void service.captureNow('periodic');
    await service.captureNow('manual');
    await advance(5_000);

    expect(types(shots)).toEqual(['periodic', 'manual']);
    expect(failures).toEqual([]);
  });

  it('reports no failure for a request made while nothing is shared', async () => {
    const { service, failures } = await shareReportingFailures();
    endStream();

    await service.captureNow('manual');

    expect(failures).toEqual([]);
  });
});
