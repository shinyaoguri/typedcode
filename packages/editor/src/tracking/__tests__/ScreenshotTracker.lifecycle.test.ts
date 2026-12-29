// @vitest-environment happy-dom
/**
 * ScreenshotTracker の画面共有ライフサイクルのテスト (#931)。
 *
 * 画面共有の開始・再開・停止・オプトアウトと撮影は、どれもハッシュチェーンのイベントとして記録される。
 * 共有を始められなかったときにイベントを出さないこと、出すイベントの種類・理由・画像との対応 (imageHash) が
 * 正しいことを確かめる。撮影 (getDisplayMedia)・ストレージ・ガイド UI は本題でないので差し替える。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisplayInfo, ScreenshotCaptureType, typingProofV2 } from '@typedcode/shared';

type CaptureCallback = (blob: Blob, hash: string, type: ScreenshotCaptureType, info: DisplayInfo) => void;

/** テストから操作する撮影サービスの差し替え (直近に作られたもの) */
interface FakeCapture {
  requestPermission: ReturnType<typeof vi.fn>;
  setCallback: (cb: CaptureCallback) => void;
  setStreamEndedCallback: (cb: () => void) => void;
  startPeriodicCapture: ReturnType<typeof vi.fn>;
  stopPeriodicCapture: ReturnType<typeof vi.fn>;
  handleFocusLost: ReturnType<typeof vi.fn>;
  handleFocusRegained: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  stopSharing: ReturnType<typeof vi.fn>;
  captureCallback: CaptureCallback | null;
  streamEnded: (() => void) | null;
  onFailure: (type: ScreenshotCaptureType, reason: typingProofV2.ScreenshotFailureReasonV2) => void;
}

const fakes: FakeCapture[] = [];
const storage = {
  initialize: vi.fn<() => Promise<void>>(),
  count: vi.fn<() => Promise<number>>(),
  save: vi.fn<(s: Record<string, unknown>) => Promise<string>>(),
  delete: vi.fn<(id: string) => Promise<void>>(),
  close: vi.fn(),
};
const guideShow = vi.fn();

vi.mock('../../services/ScreenCaptureService.js', () => ({
  ScreenCaptureService: class {
    static isSupported(): boolean {
      return true;
    }
    requestPermission = vi.fn();
    startPeriodicCapture = vi.fn();
    stopPeriodicCapture = vi.fn();
    handleFocusLost = vi.fn();
    handleFocusRegained = vi.fn();
    dispose = vi.fn();
    stopSharing = vi.fn();
    captureCallback: CaptureCallback | null = null;
    streamEnded: (() => void) | null = null;
    onFailure: unknown;
    constructor(options: { onFailure: unknown }) {
      this.onFailure = options.onFailure;
      fakes.push(this as unknown as FakeCapture);
    }
    setCallback(cb: CaptureCallback): void {
      this.captureCallback = cb;
    }
    setStreamEndedCallback(cb: () => void): void {
      this.streamEnded = cb;
    }
  },
}));
vi.mock('../../services/ScreenshotStorageService.js', () => ({
  ScreenshotStorageService: class {
    initialize = storage.initialize;
    count = storage.count;
    save = storage.save;
    delete = storage.delete;
    close = storage.close;
  },
}));
vi.mock('../../ui/components/ScreenShareGuide.js', () => ({
  ScreenShareGuide: class {
    show = guideShow;
    hide = vi.fn();
  },
}));
vi.mock('../../i18n/index.js', () => ({
  t: (): string | undefined => undefined,
}));

import { ScreenshotTracker, type ScreenshotFailedEvent, type ScreenshotTrackerEvent } from '../ScreenshotTracker.js';
import type { SessionStorageService } from '../../services/SessionStorageService.js';

const displayInfo: DisplayInfo = { width: 800, height: 600, devicePixelRatio: 2 };

function setup(): { tracker: ScreenshotTracker; capture: FakeCapture; events: ScreenshotTrackerEvent[] } {
  const tracker = new ScreenshotTracker({} as SessionStorageService);
  const capture = fakes[fakes.length - 1]!;
  const events: ScreenshotTrackerEvent[] = [];
  tracker.setCallback((e) => events.push(e));
  return { tracker, capture, events };
}

/** 撮影サービスが 1 枚撮ったときと同じ経路で、トラッカーに渡す */
async function shoot(capture: FakeCapture, type: ScreenshotCaptureType): Promise<void> {
  capture.captureCallback?.(new Blob(['img']), 'b'.repeat(64), type, displayInfo);
  // handleCapture は save を await してからイベントを出す
  await vi.waitFor(() => expect(storage.save).toHaveBeenCalled());
  await Promise.resolve();
}

beforeEach(() => {
  fakes.length = 0;
  storage.initialize.mockReset().mockResolvedValue(undefined);
  storage.count.mockReset().mockResolvedValue(0);
  storage.save.mockReset().mockResolvedValue('key-1');
  storage.delete.mockReset().mockResolvedValue(undefined);
  guideShow.mockReset();
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
});

describe('ScreenshotTracker.requestPermissionAndAttach', () => {
  it('asks for the screen in the same task as the call, before the storage is ready (#1588)', () => {
    const { tracker, capture } = setup();
    storage.initialize.mockReturnValue(new Promise(() => undefined));
    capture.requestPermission.mockReturnValue(new Promise(() => undefined));

    void tracker.requestPermissionAndAttach();

    expect(capture.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('stops the share, fails with storage_init_failed and records nothing when storage cannot be opened', async () => {
    const { tracker, capture, events } = setup();
    storage.initialize.mockRejectedValue(new Error('idb down'));
    capture.requestPermission.mockResolvedValue({ granted: true, displaySurface: 'monitor' });

    await expect(tracker.requestPermissionAndAttach()).resolves.toEqual({
      success: false,
      error: 'storage_init_failed',
    });
    expect(capture.stopSharing).toHaveBeenCalledTimes(1);
    expect(capture.startPeriodicCapture).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('returns the refusal and records nothing when the screen share is not granted', async () => {
    const { tracker, capture, events } = setup();
    capture.requestPermission.mockResolvedValue({
      granted: false,
      error: 'monitor_required',
      displaySurface: 'window',
    });

    await expect(tracker.requestPermissionAndAttach(true)).resolves.toEqual({
      success: false,
      error: 'monitor_required',
      displaySurface: 'window',
    });
    expect(capture.requestPermission).toHaveBeenCalledWith(true);
    expect(capture.startPeriodicCapture).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('records one screenShareStart with the chosen surface and starts periodic capture once granted', async () => {
    const { tracker, capture, events } = setup();
    capture.requestPermission.mockResolvedValue({ granted: true, displaySurface: 'monitor' });

    await expect(tracker.requestPermissionAndAttach()).resolves.toEqual({ success: true, displaySurface: 'monitor' });

    expect(capture.startPeriodicCapture).toHaveBeenCalledTimes(1);
    expect(guideShow).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'screenShareStart',
      description: 'Screen sharing started',
      data: { displaySurface: 'monitor', displayInfo: { displaySurface: 'monitor' } },
    });
  });

  it('records the surface as unknown when the browser does not report it', async () => {
    const { tracker, capture, events } = setup();
    capture.requestPermission.mockResolvedValue({ granted: true });

    await tracker.requestPermissionAndAttach(false);

    expect(events[0]?.data).toMatchObject({ displaySurface: 'unknown' });
  });

  it('does not ask again or record a second start while already attached', async () => {
    const { tracker, capture, events } = setup();
    capture.requestPermission.mockResolvedValue({ granted: true, displaySurface: 'monitor' });
    await tracker.requestPermissionAndAttach();

    await expect(tracker.requestPermissionAndAttach()).resolves.toEqual({ success: true });

    expect(capture.requestPermission).toHaveBeenCalledTimes(1);
    expect(events).toHaveLength(1);
  });

  it('records screenShareStop(stream_ended) when the share ends, then a resumed start on re-attach', async () => {
    const { tracker, capture, events } = setup();
    const stopped = vi.fn();
    tracker.setStreamStoppedCallback(stopped);
    capture.requestPermission.mockResolvedValue({ granted: true, displaySurface: 'monitor' });
    await tracker.requestPermissionAndAttach();

    capture.streamEnded?.();

    expect(stopped).toHaveBeenCalledTimes(1);
    expect(events[1]).toMatchObject({ type: 'screenShareStop', data: { reason: 'stream_ended' } });

    await tracker.requestPermissionAndAttach();

    expect(capture.requestPermission).toHaveBeenCalledTimes(2);
    expect(events).toHaveLength(3);
    expect(events[2]).toMatchObject({ type: 'screenShareStart', description: 'Screen sharing resumed' });
  });
});

describe('ScreenshotTracker share started before the callback is set (#978)', () => {
  function setupWithoutCallback(): { tracker: ScreenshotTracker; capture: FakeCapture } {
    const tracker = new ScreenshotTracker({} as SessionStorageService);
    return { tracker, capture: fakes[fakes.length - 1]! };
  }

  it('records the boot-time screenShareStart once, after the callback is set', async () => {
    const { tracker, capture } = setupWithoutCallback();
    capture.requestPermission.mockResolvedValue({ granted: true, displaySurface: 'monitor' });
    await tracker.requestPermissionAndAttach();
    const events: ScreenshotTrackerEvent[] = [];
    tracker.setCallback((e) => events.push(e));

    tracker.emitPendingScreenShareStartEvent();
    tracker.emitPendingScreenShareStartEvent();

    expect(events.map((e) => e.type)).toEqual(['screenShareStart']);
    expect(events[0]?.data).toMatchObject({ displaySurface: 'monitor' });
  });

  it('does not record a start for a share that ended before the callback was set', async () => {
    const { tracker, capture } = setupWithoutCallback();
    tracker.setStreamStoppedCallback(() => undefined);
    capture.requestPermission.mockResolvedValue({ granted: true, displaySurface: 'monitor' });
    await tracker.requestPermissionAndAttach();
    capture.streamEnded?.();
    const events: ScreenshotTrackerEvent[] = [];
    tracker.setCallback((e) => events.push(e));

    tracker.emitPendingScreenShareStartEvent();

    expect(events).toEqual([]);
  });

  it('records nothing extra when the start was already recorded through the callback', async () => {
    const { tracker, capture, events } = setup();
    capture.requestPermission.mockResolvedValue({ granted: true, displaySurface: 'monitor' });
    await tracker.requestPermissionAndAttach();

    tracker.emitPendingScreenShareStartEvent();

    expect(events.map((e) => e.type)).toEqual(['screenShareStart']);
  });
});

describe('ScreenshotTracker capture recording', () => {
  async function attached(): Promise<ReturnType<typeof setup>> {
    const ctx = setup();
    ctx.capture.requestPermission.mockResolvedValue({ granted: true, displaySurface: 'monitor' });
    await ctx.tracker.requestPermissionAndAttach();
    ctx.events.length = 0;
    return ctx;
  }

  it('records the same image hash in the saved screenshot and in the event, with its storage key', async () => {
    const { capture, events } = await attached();

    await shoot(capture, 'periodic');

    expect(storage.save).toHaveBeenCalledWith(
      expect.objectContaining({ imageHash: 'b'.repeat(64), captureType: 'periodic', eventSequence: 0 })
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: 'screenshotCapture',
      data: { storageKey: 'key-1', imageHash: 'b'.repeat(64), fileSizeBytes: 3, displayInfo },
    });
  });

  it.each([
    ['periodic', 'Periodic screenshot captured'],
    ['focusLost', 'Screenshot captured after focus lost'],
    ['focusRegained', 'Screenshot captured on return to the editor'],
    ['manual', 'Manual screenshot captured'],
    ['other' as ScreenshotCaptureType, 'Screenshot captured'],
  ] as const)('describes a %s capture as "%s"', async (type, description) => {
    const { capture, events } = await attached();

    await shoot(capture, type);

    expect(events[0]?.description).toBe(description);
  });

  it('neither saves nor records a capture while capture is disabled', async () => {
    const { tracker, capture, events } = await attached();
    tracker.setCaptureEnabled(false);

    capture.captureCallback?.(new Blob(['img']), 'c'.repeat(64), 'periodic', displayInfo);
    await Promise.resolve();

    expect(storage.save).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it.each([
    ['recording is suspended', (tracker: ScreenshotTracker) => tracker.setCaptureEnabled(false)],
    ['the tracker is disposed', (tracker: ScreenshotTracker) => tracker.dispose()],
  ])(
    'removes the image instead of leaving it without a chain event when %s during the save (#724)',
    async (_name, stop) => {
      const { tracker, capture, events } = await attached();
      let finishSave: (key: string) => void = () => undefined;
      storage.save.mockReturnValue(new Promise((resolve) => (finishSave = resolve)));
      capture.captureCallback?.(new Blob(['img']), 'e'.repeat(64), 'focusLost', displayInfo);

      stop(tracker);
      finishSave('key-9');
      await vi.waitFor(() => expect(storage.delete).toHaveBeenCalledWith('key-9'));

      expect(events).toEqual([]);
    }
  );

  it('records no event when saving the screenshot fails', async () => {
    const { capture, events } = await attached();
    storage.save.mockRejectedValue(new Error('quota'));

    await shoot(capture, 'periodic');
    await Promise.resolve();

    expect(events).toEqual([]);
  });
});

describe('ScreenshotTracker opt-out, focus and teardown', () => {
  it('records a screenShareOptOut and marks the tracker opted out', () => {
    const { tracker, events } = setup();

    tracker.emitScreenShareOptOutEvent();

    expect(tracker.isOptedOut()).toBe(true);
    expect(events).toEqual([
      expect.objectContaining({
        type: 'screenShareOptOut',
        data: expect.objectContaining({ reason: 'user_choice', acknowledged: true }),
      }),
    ]);
  });

  it('does not mark the tracker opted out when the opt-out cannot be recorded to the chain', () => {
    const tracker = new ScreenshotTracker({} as SessionStorageService);

    tracker.emitScreenShareOptOutEvent();

    expect(tracker.isOptedOut()).toBe(false);
  });

  it('forwards focus changes and detach to the capture service only while attached', async () => {
    const { tracker, capture } = setup();
    tracker.notifyFocusLost();
    tracker.notifyFocusRegained();
    tracker.detach();
    expect(capture.handleFocusLost).not.toHaveBeenCalled();
    expect(capture.handleFocusRegained).not.toHaveBeenCalled();
    expect(capture.stopPeriodicCapture).not.toHaveBeenCalled();

    capture.requestPermission.mockResolvedValue({ granted: true, displaySurface: 'monitor' });
    await tracker.requestPermissionAndAttach();
    tracker.notifyFocusLost();
    tracker.notifyFocusRegained();
    tracker.detach();

    expect(capture.handleFocusLost).toHaveBeenCalledTimes(1);
    expect(capture.handleFocusRegained).toHaveBeenCalledTimes(1);
    expect(capture.stopPeriodicCapture).toHaveBeenCalledTimes(1);
  });

  it('stops recording to the chain after dispose', async () => {
    const { tracker, capture, events } = setup();
    capture.requestPermission.mockResolvedValue({ granted: true, displaySurface: 'monitor' });
    await tracker.requestPermissionAndAttach();
    events.length = 0;

    tracker.dispose();
    capture.captureCallback?.(new Blob(['img']), 'd'.repeat(64), 'periodic', displayInfo);
    await Promise.resolve();

    expect(capture.dispose).toHaveBeenCalledTimes(1);
    expect(storage.close).toHaveBeenCalledTimes(1);
    expect(storage.save).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });
});

describe('ScreenshotTracker capture failures (#1143)', () => {
  async function attachedWithFailures() {
    const { tracker, capture, events } = setup();
    const failures: ScreenshotFailedEvent['data'][] = [];
    tracker.setFailureCallback((event) => failures.push(event.data));
    capture.requestPermission.mockResolvedValue({ granted: true, displaySurface: 'monitor' });
    await tracker.requestPermissionAndAttach();
    events.length = 0;
    return { tracker, capture, events, failures };
  }

  it('hands a failed capture over with its trigger and reason, apart from the events for every tab', async () => {
    const { capture, events, failures } = await attachedWithFailures();

    capture.onFailure('periodic', 'frame-unavailable');

    expect(failures).toEqual([{ captureType: 'periodic', reason: 'frame-unavailable' }]);
    expect(events).toEqual([]);
  });

  it('hands over a screenshot that could not be saved as a failure with the reason other', async () => {
    const { capture, failures } = await attachedWithFailures();
    storage.save.mockRejectedValue(new Error('quota'));

    await shoot(capture, 'focusLost');

    await vi.waitFor(() => expect(failures).toEqual([{ captureType: 'focusLost', reason: 'other' }]));
  });

  it('hands over no failure while capturing is disabled', async () => {
    const { tracker, capture, failures } = await attachedWithFailures();
    tracker.setCaptureEnabled(false);

    capture.onFailure('periodic', 'encode-failed');

    expect(failures).toEqual([]);
  });

  it('hands over no failure when the tracker was disposed while saving', async () => {
    const { tracker, capture, failures } = await attachedWithFailures();
    let failSave: (error: Error) => void = () => undefined;
    storage.save.mockReturnValue(new Promise((_resolve, reject) => (failSave = reject)));
    capture.captureCallback?.(new Blob(['img']), 'e'.repeat(64), 'periodic', displayInfo);
    const later: ScreenshotFailedEvent['data'][] = [];

    tracker.dispose();
    tracker.setFailureCallback((event) => later.push(event.data));
    failSave(new Error('closed'));
    await vi.waitFor(() => expect(console.error).toHaveBeenCalled());

    expect([...failures, ...later]).toEqual([]);
  });
});
