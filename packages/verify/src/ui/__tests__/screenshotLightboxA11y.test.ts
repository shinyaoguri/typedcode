// @vitest-environment happy-dom
/**
 * スクリーンショットの拡大表示のキーボードと支援技術での使い方 (#1340)。
 *
 * 名前付きのダイアログとして開き、フォーカスが中に入り、中に留まり、閉じると開いた要素へ戻ること、画像を送るキーがそのまま
 * 使えることを見る。実ブラウザでの Tab の動きは e2e の `verify-web-dialog-a11y.spec.ts` が見る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../../i18n/index.js';
import type { VerifyScreenshot } from '../../types.js';
import { ScreenshotLightbox } from '../ScreenshotLightbox.js';

function screenshot(id: string): VerifyScreenshot {
  return {
    id,
    filename: `${id}.jpg`,
    imageHash: id,
    captureType: 'periodic',
    eventSequence: 0,
    timestamp: 0,
    imageUrl: null,
    imageBlob: null,
    verified: true,
    displayInfo: { width: 1, height: 1, devicePixelRatio: 1 },
    fileSizeBytes: 0,
  };
}

const shots = ['s1', 's2', 's3'].map(screenshot);
const onClose = vi.fn();
let lightbox: ScreenshotLightbox;
let opener: HTMLButtonElement;

const overlay = (): HTMLElement => document.querySelector<HTMLElement>('.lightbox-overlay')!;
const button = (name: 'close' | 'prev' | 'next'): HTMLButtonElement =>
  overlay().querySelector<HTMLButtonElement>(`.lightbox-${name}`)!;
const position = (): string | null | undefined => overlay().querySelector('#lb-counter')?.textContent;
const isOpen = (): boolean => !overlay().classList.contains('hidden');

/** いまフォーカスのある所で押す。既定の動作が止められたら false */
function press(key: string, shiftKey = false): boolean {
  const target = document.activeElement ?? document.body;
  return target.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
}

beforeEach(() => {
  document.body.innerHTML = '<button id="opener"></button><button id="behind"></button>';
  opener = document.querySelector<HTMLButtonElement>('#opener')!;
  opener.focus();
  onClose.mockClear();
  lightbox = new ScreenshotLightbox({ onClose });
  lightbox.setScreenshots(shots);
});

afterEach(() => {
  lightbox.close();
  lightbox.destroy();
  vi.restoreAllMocks();
});

describe('ScreenshotLightbox accessibility', () => {
  it('opens as a named modal dialog with the focus on its close button', () => {
    lightbox.open(shots[1]!);
    const dialog = overlay().querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe(t('lightbox.title'));
    expect(document.activeElement).toBe(button('close'));
  });

  it('calls an image verified only when the proof it belongs to was evaluated (#1442)', () => {
    const verified = { ...shots[0]!, verified: true };
    const status = (evaluated: boolean) => {
      lightbox.setScreenshots([verified], evaluated);
      lightbox.open(verified);
      return overlay().querySelector('#lb-verified')!.textContent;
    };
    expect([status(true), status(false)]).toEqual([t('lightbox.verified'), t('lightbox.unverified')]);
  });

  it('names its buttons with aria-label and the image with a translated alt', () => {
    expect((['close', 'prev', 'next'] as const).map((name) => button(name).getAttribute('aria-label'))).toEqual([
      t('lightbox.close'),
      t('lightbox.prev'),
      t('lightbox.next'),
    ]);
    expect(overlay().querySelector('.lightbox-image')?.getAttribute('alt')).toBe(t('lightbox.alt'));
  });

  it('wraps Tab and Shift+Tab around its own buttons', () => {
    lightbox.open(shots[1]!);
    button('close').focus();
    expect(press('Tab')).toBe(false);
    expect(document.activeElement).toBe(button('prev'));
    expect(press('Tab', true)).toBe(false);
    expect(document.activeElement).toBe(button('close'));
  });

  it.each([
    ['the close button', () => button('close').click()],
    ['a click outside', () => overlay().click()],
    ['Escape', () => press('Escape')],
    ['the displayed tab changing', () => lightbox.clear()],
  ])('closes once and returns the focus to the opener by %s', (_name, close) => {
    lightbox.open(shots[0]!);
    close();
    expect(isOpen()).toBe(false);
    expect(document.activeElement).toBe(opener);
    lightbox.close();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('returns the focus to the opener inside a tab panel, not to the tab that controls the panel (#1442)', () => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<button role="tab" aria-controls="panel"></button><div role="tabpanel" id="panel"><button id="record"></button></div>'
    );
    const record = document.querySelector<HTMLButtonElement>('#record')!;
    record.focus();
    lightbox.open(shots[0]!);
    lightbox.close();
    expect(document.activeElement).toBe(record);
  });

  it('moves through the screenshots with the arrow keys, Home and End', () => {
    lightbox.open(shots[1]!);
    const visited = ['ArrowRight', 'ArrowLeft', 'End', 'Home', 'ArrowLeft'].map((key) => {
      expect(press(key), key).toBe(false);
      return position();
    });
    expect(visited).toEqual(['3 / 3', '2 / 3', '3 / 3', '1 / 3', '1 / 3']);
  });

  it('keeps the focus inside when the pressed button is disabled at the first or the last screenshot', () => {
    lightbox.open(shots[1]!);
    button('next').focus();
    button('next').click();
    expect(button('next').disabled).toBe(true);
    expect(document.activeElement).toBe(button('prev'));
    press('Home');
    expect(document.activeElement).toBe(button('next'));
  });

  it('leaves no document keydown listener behind after being opened twice and closed', () => {
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    lightbox.open(shots[0]!);
    lightbox.open(shots[1]!);
    lightbox.close();
    const live = new Set<unknown>();
    for (const [type, listener] of add.mock.calls) if (type === 'keydown') live.add(listener);
    for (const [type, listener] of remove.mock.calls) if (type === 'keydown') live.delete(listener);
    expect(live.size).toBe(0);
  });
});
