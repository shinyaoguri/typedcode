// @vitest-environment happy-dom
/**
 * 検証 1 件の画面の枠の開閉とタブ (#1442)。ブラウザでの見え方・フォーカスの見た目・再読み込みは
 * E2E (`verify-web-workbench.spec.ts`) が見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCardExpanded, wireResultCards } from '../resultCards.js';
import { WorkbenchLayout, type PanelView } from '../WorkbenchLayout.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const byId = (id: string) => document.getElementById(id)!;
const panelOpen = () => byId('result-panel').dataset.open === 'true';
const sideOpen = () => byId('result-side').dataset.open === 'true';

/** `altGraph` は AltGr を押しているか (happy-dom は Alt を AltGr と答えるので、ここで決める) */
function press(
  key: string,
  { altGraph = false, ...init }: KeyboardEventInit & { altGraph?: boolean } = {},
  target: Element = document.body
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  event.getModifierState = (name) => name === 'AltGraph' && altGraph;
  target.dispatchEvent(event);
  return event;
}

/** 画面の幅。`matchMedia` の `max-width` だけを読む */
function screenWidth(width: number): void {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) => ({ matches: width <= Number(/max-width: (\d+)px/.exec(query)![1]), addEventListener: () => {} }) as never
  );
}

/** 前のテストの document のリスナーを残さない */
let listeners: AbortController;

function open(): { layout: WorkbenchLayout; shown: PanelView[] } {
  const layout = new WorkbenchLayout();
  const shown: PanelView[] = [];
  layout.onViewShown = (view) => shown.push(view);
  layout.setResultShown(true);
  return { layout, shown };
}

beforeEach(() => {
  localStorage.clear();
  mountVerifyIndexHtml();
  screenWidth(1280);
  listeners = new AbortController();
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, 'addEventListener').mockImplementation(((type: string, listener: EventListener) =>
    add(type, listener, { signal: listeners.signal })) as never);
});

afterEach(() => {
  listeners.abort();
  vi.restoreAllMocks();
});

describe('opening and closing the areas around the code', () => {
  it('starts with both open on a wide screen', () => {
    open();
    expect([panelOpen(), sideOpen()]).toEqual([true, true]);
  });

  it('starts with the right sidebar closed on a narrow screen, and still opens it', () => {
    screenWidth(1000);
    open();
    expect([panelOpen(), sideOpen()]).toEqual([true, false]);

    byId('result-side-toggle').click();
    expect(sideOpen()).toBe(true);
  });

  it.each([
    ['result-panel-toggle', [false, true]],
    ['result-side-toggle', [true, false]],
  ])('comes back the way it was left after %s', (toggle, expected) => {
    open();
    byId(toggle).click();

    mountVerifyIndexHtml();
    open();

    expect([panelOpen(), sideOpen()]).toEqual(expected);
  });

  it('tells assistive technology whether each area is open', () => {
    open();
    byId('result-panel-toggle').click();
    expect(byId('result-panel-toggle').getAttribute('aria-pressed')).toBe('false');
    expect(byId('result-side-toggle').getAttribute('aria-pressed')).toBe('true');
  });

  it('returns the focus to the button when the area with the focus is closed', () => {
    open();
    byId('panel-tab-process').focus();
    press('j', { ctrlKey: true });
    expect(document.activeElement).toBe(byId('result-panel-toggle'));

    byId('show-evidence-btn').focus();
    press('b', { ctrlKey: true, altKey: true });
    expect(document.activeElement).toBe(byId('result-side-toggle'));
  });

  it('leaves the focus alone when it is outside the closed area', () => {
    open();
    byId('code-preview').focus();
    press('j', { ctrlKey: true });
    expect(document.activeElement).toBe(byId('code-preview'));
  });
});

describe('the keyboard shortcuts', () => {
  it('reads the position of the key when Option turns the letter into another character', () => {
    open();
    press('∫', { code: 'KeyB', metaKey: true, altKey: true });
    expect(sideOpen()).toBe(false);
  });

  it.each([
    ['the letter alone', { key: 'j' }],
    ['the shortcut with Shift', { key: 'j', ctrlKey: true, shiftKey: true }],
    ['a held key', { key: 'j', ctrlKey: true, repeat: true }],
    ['a key used by an input method', { key: 'j', ctrlKey: true, isComposing: true }],
    ['a character typed with AltGr', { key: 'b', ctrlKey: true, altKey: true, altGraph: true }],
    ['Ctrl+B', { key: 'b', ctrlKey: true }],
  ])('does nothing and leaves the key to others for %s', (_name, { key, ...init }) => {
    open();
    expect(press(key, init).defaultPrevented).toBe(false);
    expect([panelOpen(), sideOpen()]).toEqual([true, true]);
  });

  it('does nothing while no result is shown', () => {
    const { layout } = open();
    layout.setResultShown(false);
    expect(press('j', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(panelOpen()).toBe(true);
    // ボタンは残して押せなくする (並びの位置を変えない。#1636)
    for (const id of ['result-panel-toggle', 'result-side-toggle']) {
      expect((byId(id) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it('does not move the areas behind an open dialog', () => {
    open();
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div role="dialog" aria-modal="true"><button id="ok"></button></div>'
    );
    byId('ok').focus();
    press('j', { ctrlKey: true }, byId('ok'));
    expect(panelOpen()).toBe(true);
  });
});

describe('the tabs of the panel', () => {
  const visible = () => [...document.querySelectorAll<HTMLElement>('.panel-view')].filter((v) => !v.hidden);

  it('moves with the arrow keys around the four tabs, and shows only the selected one', () => {
    const { shown } = open();
    byId('panel-tab-process').focus();
    for (const key of ['ArrowRight', 'End', 'ArrowRight', 'ArrowLeft']) press(key, {}, document.activeElement!);

    expect(shown).toEqual(['operations', 'screens', 'process', 'screens']);
    expect(document.activeElement).toBe(byId('panel-tab-screens'));
    expect(visible().map(({ id }) => id)).toEqual(['panel-view-screens']);
    expect(byId('result-panel').dataset.view).toBe('screens');
  });

  it('keeps only the selected tab in the Tab order', () => {
    open();
    byId('panel-tab-evidence').click();
    const stops = [...document.querySelectorAll<HTMLElement>('.panel-tab')].filter((tab) => tab.tabIndex === 0);
    expect(stops.map(({ id }) => id)).toEqual(['panel-tab-evidence']);
  });

  it('opens a closed panel at the asked tab and moves the focus there', () => {
    const { layout, shown } = open();
    byId('result-panel-toggle').click();
    expect(layout.visibleView()).toBeNull();

    layout.openView('evidence');

    expect(panelOpen()).toBe(true);
    expect(layout.visibleView()).toBe('evidence');
    expect(shown).toEqual(['evidence']);
    expect(document.activeElement).toBe(byId('panel-tab-evidence'));
  });

  it.each([
    ['closes the right sidebar that covers the panel', 600, false],
    ['keeps the right sidebar that stands beside the panel', 800, true],
  ])('%s when the asked tab is opened', (_, width, stays) => {
    screenWidth(width);
    const { layout } = open();
    byId('result-side-toggle').click();
    expect(sideOpen()).toBe(true);

    layout.openView('evidence');

    expect(sideOpen()).toBe(stays);
    expect(document.activeElement).toBe(byId('panel-tab-evidence'));
  });
});

describe('the sections of the result', () => {
  const card = () => byId('card-chain');
  const header = () => card().querySelector<HTMLElement>('.result-card-header')!;

  it('open and close from the header, which says whether they are open', () => {
    wireResultCards();
    setCardExpanded(card(), false);

    header().click();
    expect([card().classList.contains('expanded'), header().getAttribute('aria-expanded')]).toEqual([true, 'true']);
    header().click();
    expect([card().classList.contains('expanded'), header().getAttribute('aria-expanded')]).toEqual([false, 'false']);
  });
});
