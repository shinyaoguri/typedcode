// @vitest-environment happy-dom
/**
 * FullscreenTracker が何を記録し、いつ警告バナーを出すか (ADR-0008 / ADR-0014、#1351)。
 *
 * 全画面の状態は 3 つの検出 (`fullscreenchange`・表示モードのメディアクエリ・`resize`) と窓の大きさから決まるので、
 * それぞれをブラウザの代わりに差し替え、証明に残るイベントを見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecordEventInput } from '@typedcode/shared';

vi.mock('../../i18n/index.js', () => ({ t: (key: string) => key }));

import { FullscreenTracker } from '../FullscreenTracker.js';

const SCREEN = { width: 1920, height: 1080 };

/** ブラウザの全画面の状態。テストが書き換え、下で差し替えた API がこれを読む */
const browser = {
  fullscreenEnabled: true,
  fullscreenElement: null as Element | null,
  innerWidth: 0,
  innerHeight: 0,
  requestFullscreen: vi.fn<() => Promise<void>>(),
};
/** `(display-mode: fullscreen)` のメディアクエリの代わり */
class DisplayMode extends EventTarget {
  matches = false;
}

let displayMode: DisplayMode;
let recorded: RecordEventInput[];
let tracker: FullscreenTracker;
let restoreGlobals: Array<() => void>;

/** 自前のプロパティとして差し替え、後で元の定義に戻す */
function override(target: object, property: string, descriptor: PropertyDescriptor): void {
  const original = Object.getOwnPropertyDescriptor(target, property);
  Object.defineProperty(target, property, { configurable: true, ...descriptor });
  restoreGlobals.push(() => {
    if (original) Object.defineProperty(target, property, original);
    else Reflect.deleteProperty(target, property);
  });
}

/** 窓が画面全体を覆う / 覆わない大きさにする */
function coverScreen(covers: boolean): void {
  browser.innerWidth = covers ? SCREEN.width : 1280;
  browser.innerHeight = covers ? SCREEN.height : 720;
}

/** HTML Fullscreen API での全画面の出入り。ブラウザと同じく `fullscreenchange` と `resize` が続けて来る */
function toggleHtmlFullscreen(on: boolean): void {
  browser.fullscreenElement = on ? document.documentElement : null;
  coverScreen(on);
  document.dispatchEvent(new Event('fullscreenchange'));
  window.dispatchEvent(new Event('resize'));
}

const start = (showBanner = true): void => {
  tracker.initialize(showBanner);
  recorded.length = 0;
};
const data = (): unknown[] => recorded.map((event) => event.data);
const bannerVisible = (): boolean =>
  document.getElementById('fullscreen-warning-banner')!.classList.contains('visible');
/** 押した後の要求の完了 (成功・失敗) まで進める */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const clickEnter = (): void => document.getElementById('enter-fullscreen-btn')!.click();

beforeEach(() => {
  restoreGlobals = [];
  document.body.innerHTML = `
    <div id="fullscreen-warning-banner"><button id="enter-fullscreen-btn">enter</button></div>`;
  browser.fullscreenEnabled = true;
  browser.fullscreenElement = null;
  coverScreen(false);
  browser.requestFullscreen = vi.fn(async () => toggleHtmlFullscreen(true));
  displayMode = new DisplayMode();

  override(document, 'fullscreenEnabled', { get: () => browser.fullscreenEnabled });
  override(document, 'fullscreenElement', { get: () => browser.fullscreenElement });
  override(document.documentElement, 'requestFullscreen', { value: () => browser.requestFullscreen() });
  override(window, 'innerWidth', { get: () => browser.innerWidth });
  override(window, 'innerHeight', { get: () => browser.innerHeight });
  override(window, 'matchMedia', { value: () => displayMode });
  override(globalThis, 'screen', { value: SCREEN });

  recorded = [];
  tracker = new FullscreenTracker();
  tracker.setRecordCallback((event) => recorded.push(event));
});

afterEach(() => {
  tracker.dispose();
  for (const restore of restoreGlobals.reverse()) restore();
  document.body.innerHTML = '';
});

describe('FullscreenTracker initial state', () => {
  it.each([
    { covers: false, name: 'windowed' },
    { covers: true, name: 'fullscreen' },
  ])('records the $name state once as "initial"', ({ covers }) => {
    browser.fullscreenElement = covers ? document.documentElement : null;
    coverScreen(covers);

    tracker.initialize();

    expect(recorded.map((event) => event.type)).toEqual(['fullscreenChange']);
    expect(data()).toEqual([{ fullscreen: covers, available: true, reason: 'initial', requestGranted: null }]);
    expect(bannerVisible()).toBe(!covers);
  });
});

describe('FullscreenTracker state changes', () => {
  it('records exactly one "change" when leaving fires fullscreenchange, display-mode and resize in a row', () => {
    browser.fullscreenElement = document.documentElement;
    displayMode.matches = true;
    coverScreen(true);
    start();

    displayMode.matches = false;
    displayMode.dispatchEvent(new Event('change'));
    toggleHtmlFullscreen(false);

    expect(data()).toEqual([{ fullscreen: false, available: true, reason: 'change', requestGranted: null }]);
  });

  it('records exactly one "change" when leaving fires fullscreenchange and resize in a row', () => {
    browser.fullscreenElement = document.documentElement;
    coverScreen(true);
    start();

    toggleHtmlFullscreen(false);

    expect(data()).toEqual([{ fullscreen: false, available: true, reason: 'change', requestGranted: null }]);
  });

  it('records native fullscreen, which only the display mode reports', () => {
    start();

    displayMode.matches = true;
    displayMode.dispatchEvent(new Event('change'));

    expect(data()).toEqual([{ fullscreen: true, available: true, reason: 'change', requestGranted: null }]);
    expect(bannerVisible()).toBe(false);
  });

  it('treats a lingering fullscreenElement as left, and warns, once the window is smaller than the screen', () => {
    browser.fullscreenElement = document.documentElement;
    coverScreen(true);
    start();
    expect(bannerVisible()).toBe(false);

    coverScreen(false); // fullscreenElement は残ったまま (macOS のネイティブ全画面の解除)
    window.dispatchEvent(new Event('resize'));

    expect(data()).toEqual([{ fullscreen: false, available: true, reason: 'change', requestGranted: null }]);
    expect(bannerVisible()).toBe(true);
  });

  it('records nothing for a resize that does not change the fullscreen state', () => {
    start();

    window.dispatchEvent(new Event('resize'));

    expect(recorded).toEqual([]);
  });

  it('records nothing after dispose', () => {
    start();
    tracker.dispose();

    toggleHtmlFullscreen(true);
    displayMode.dispatchEvent(new Event('change'));

    expect(recorded).toEqual([]);
  });
});

describe('FullscreenTracker requests from the banner button', () => {
  it('records a granted request once, with requestGranted true', async () => {
    start();

    clickEnter();
    await vi.waitFor(() => expect(recorded).not.toEqual([]));

    expect(data()).toEqual([{ fullscreen: true, available: true, reason: 'request', requestGranted: true }]);
    expect(bannerVisible()).toBe(false);
  });

  it('records a denied request with requestGranted false and keeps the banner', async () => {
    browser.requestFullscreen = vi.fn(() => Promise.reject(new TypeError('denied')));
    start();

    clickEnter();
    await vi.waitFor(() => expect(recorded).not.toEqual([]));

    expect(data()).toEqual([{ fullscreen: false, available: true, reason: 'request', requestGranted: false }]);
    expect(recorded[0]!.description).toBe('exam.fsDenied');
    expect(bannerVisible()).toBe(true);
  });

  it('records an unsupported request with requestGranted false and available false, without calling the API', () => {
    browser.fullscreenEnabled = false;
    start();

    clickEnter();

    expect(data()).toEqual([{ fullscreen: false, available: false, reason: 'request', requestGranted: false }]);
    expect(recorded[0]!.description).toBe('exam.fsUnavailable');
    expect(browser.requestFullscreen).not.toHaveBeenCalled();
  });

  it('records a granted request once even when the window grows only after the request has settled', async () => {
    browser.requestFullscreen = vi.fn(async () => {
      browser.fullscreenElement = document.documentElement;
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    start();

    clickEnter();
    await settle();
    expect(data()).toEqual([]);
    coverScreen(true);
    window.dispatchEvent(new Event('resize'));

    expect(data()).toEqual([{ fullscreen: true, available: true, reason: 'request', requestGranted: true }]);
  });

  it('records entering by the student as "change" after a request that changed nothing (lingering fullscreenElement)', async () => {
    toggleHtmlFullscreen(true);
    start();
    // macOS: ネイティブの操作で抜けても fullscreenElement が残る。既に全画面の要素への要求は、イベントを出さずに成功する
    coverScreen(false);
    window.dispatchEvent(new Event('resize'));
    browser.requestFullscreen = vi.fn(async () => undefined);
    clickEnter();
    await settle();
    recorded.length = 0;

    displayMode.matches = true;
    displayMode.dispatchEvent(new Event('change'));

    expect(data()).toEqual([{ fullscreen: true, available: true, reason: 'change', requestGranted: null }]);
  });

  it('forgets a request that left fullscreen again before the window covered the screen', async () => {
    browser.requestFullscreen = vi.fn(async () => {
      browser.fullscreenElement = document.documentElement;
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    start();
    clickEnter();
    await settle();
    toggleHtmlFullscreen(false);

    displayMode.matches = true;
    displayMode.dispatchEvent(new Event('change'));

    expect(data()).toEqual([{ fullscreen: true, available: true, reason: 'change', requestGranted: null }]);
  });

  it('records entering by the student after a denied request as "change", not as the request', async () => {
    browser.requestFullscreen = vi.fn(() => Promise.reject(new TypeError('denied')));
    start();
    clickEnter();
    await vi.waitFor(() => expect(recorded).not.toEqual([]));
    recorded.length = 0;

    toggleHtmlFullscreen(true);

    expect(data()).toEqual([{ fullscreen: true, available: true, reason: 'change', requestGranted: null }]);
  });
});

describe('FullscreenTracker without the banner (class mode)', () => {
  it('records the state but touches neither the banner nor its button', () => {
    tracker.initialize(false);
    toggleHtmlFullscreen(true);
    toggleHtmlFullscreen(false);
    clickEnter();

    expect(data()).toEqual([
      { fullscreen: false, available: true, reason: 'initial', requestGranted: null },
      { fullscreen: true, available: true, reason: 'change', requestGranted: null },
      { fullscreen: false, available: true, reason: 'change', requestGranted: null },
    ]);
    expect(bannerVisible()).toBe(false);
    expect(browser.requestFullscreen).not.toHaveBeenCalled();
  });
});
