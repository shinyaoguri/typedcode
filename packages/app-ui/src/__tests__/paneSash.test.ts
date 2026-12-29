// @vitest-environment happy-dom
/** サイドバーの境目 (#1608)。happy-dom は配置を計算しないので、CSS の `flex-basis` と 1000px の画面をここで真似る */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaneSash } from '../paneSash.js';

const KEY = 'test-pane-width';
const DEFAULT_WIDTH = 240;
const TOTAL = 1000;

let open: boolean;
let sash: HTMLElement;
let pane: HTMLElement;

const create = () => {
  const created = new PaneSash({
    sash,
    pane,
    rest: document.querySelector('main')!,
    storageKey: KEY,
    isOpen: () => open,
    setOpen: (next) => {
      open = next;
      created.refresh();
    },
  });
  return created;
};
const pointer = (type: string, clientX = 0, button = 0) =>
  sash.dispatchEvent(new PointerEvent(type, { clientX, button, pointerId: 1 }));
const dragTo = (from: number, ...to: number[]) => {
  pointer('pointerdown', from);
  for (const x of to) pointer('pointermove', x);
  pointer('pointerup');
};
const press = (key: string) => {
  const event = new KeyboardEvent('keydown', { key, cancelable: true });
  sash.dispatchEvent(event);
  return event.defaultPrevented;
};
const aria = () => ['valuemin', 'valuenow', 'valuemax'].map((name) => sash.getAttribute(`aria-${name}`));

beforeEach(() => {
  localStorage.clear();
  open = true;
  document.body.innerHTML = `
    <aside style="min-width: 170px"></aside><hr id="sash"><main style="min-width: 220px"></main>`;
  sash = document.getElementById('sash')!;
  pane = document.querySelector('aside')!;
  sash.setPointerCapture = vi.fn();
  const paneWidth = () => (open ? Number.parseFloat(pane.style.flexBasis) || DEFAULT_WIDTH : 0);
  Object.defineProperty(pane, 'offsetWidth', { get: paneWidth });
  Object.defineProperty(document.querySelector('main'), 'offsetWidth', { get: () => TOTAL - paneWidth() });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('PaneSash', () => {
  it('follows the pointer, captures it, and keeps the width for the next visit', () => {
    create();
    dragTo(300, 350, 400);
    expect(sash.setPointerCapture).toHaveBeenCalledWith(1);
    expect([pane.offsetWidth, localStorage.getItem(KEY)]).toEqual([340, '340px']);
    pointer('pointermove', 500);
    expect(pane.offsetWidth, 'after the release').toBe(340);

    pane.style.flexBasis = '';
    create();
    expect(pane.offsetWidth).toBe(340);
  });

  it('stops at the limits the stylesheet gives to both sides', () => {
    create();
    dragTo(300, 200);
    expect(pane.offsetWidth).toBe(170);
    dragTo(300, 5000);
    expect(pane.offsetWidth).toBe(780);
  });

  it('closes below half of the minimum, opens again in the same drag, and keeps the width from before the drag', () => {
    create();
    dragTo(300, 320);
    pointer('pointerdown', 260);
    pointer('pointermove', 85); // 260 + (85 - 260) = 85 = 限度の半分
    expect([open, pane.offsetWidth]).toEqual([true, 170]);
    pointer('pointermove', 84);
    expect(open).toBe(false);
    pointer('pointermove', 200);
    expect([open, pane.offsetWidth]).toEqual([true, 200]);
    pointer('pointermove', 0);
    pointer('pointerup');
    expect([open, localStorage.getItem(KEY)]).toEqual([false, '260px']);
    open = true;
    expect(pane.offsetWidth).toBe(260);
  });

  it('opens a closed pane when dragged out far enough', () => {
    open = false;
    create();
    dragTo(50, 100);
    expect(open).toBe(false);
    dragTo(50, 350);
    expect([open, pane.offsetWidth]).toEqual([true, 300]);
  });

  it('ignores a click and the other buttons', () => {
    create();
    dragTo(300);
    pointer('pointerdown', 300, 2);
    pointer('pointermove', 400);
    expect([pane.offsetWidth, localStorage.getItem(KEY)]).toEqual([DEFAULT_WIDTH, null]);
  });

  it('goes back to the default width on a double click', () => {
    create();
    dragTo(300, 400);
    sash.dispatchEvent(new MouseEvent('dblclick'));
    expect([pane.offsetWidth, localStorage.getItem(KEY), aria()[1]]).toEqual([DEFAULT_WIDTH, null, '240']);
  });

  it('changes the width with the arrow keys and leaves the other keys alone', () => {
    create();
    expect([press('ArrowRight'), press('ArrowRight'), press('ArrowLeft'), press('Tab')]).toEqual([
      true,
      true,
      true,
      false,
    ]);
    expect([pane.offsetWidth, localStorage.getItem(KEY)]).toEqual([250, '250px']);
  });

  it('tells the width and its range to assistive technology, and is no tab stop while closed', () => {
    const created = create();
    expect([aria(), sash.tabIndex]).toEqual([['170', '240', '780'], 0]);
    dragTo(300, 400);
    expect(aria()).toEqual(['170', '340', '780']);
    open = false;
    created.refresh();
    expect([aria(), sash.tabIndex]).toEqual([['170', '0', '780'], -1]);
  });

  it('keeps the focus where it was and does not let the browser open a dropped file', () => {
    create();
    for (const type of ['mousedown', 'dragover', 'drop']) {
      const event = new Event(type, { cancelable: true });
      sash.dispatchEvent(event);
      expect(event.defaultPrevented, type).toBe(true);
    }
  });

  it('still changes the width when localStorage is unavailable', () => {
    const fail = () => {
      throw new DOMException('denied', 'SecurityError');
    };
    vi.stubGlobal('localStorage', { getItem: fail, setItem: fail });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    create();
    dragTo(300, 400);
    expect([pane.offsetWidth, warn.mock.calls.length]).toEqual([340, 1]);
  });
});
