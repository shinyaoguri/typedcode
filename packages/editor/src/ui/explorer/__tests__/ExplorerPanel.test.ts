// @vitest-environment happy-dom
/** エクスプローラー (#1394) の状態契約 (`#explorer[data-open]` と行の data-*) と、落としたファイルの扱い */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExplorerPanel } from '../ExplorerPanel.js';
import type { SourceEntry } from '../explorerNodes.js';
import { EXPLORER_HTML, items, panel } from './explorerDom.js';

const source = (tabId: string, extra: Partial<SourceEntry> = {}): SourceEntry => ({
  tabId,
  filename: `${tabId}.c`,
  language: 'c',
  open: true,
  active: false,
  ...extra,
});

let sources: SourceEntry[];
const onOpenSource = vi.fn<(tabId: string) => void>();
const onDeleteSource = vi.fn<(tabId: string, filename: string) => void>();
const toggle = () => document.getElementById('toggle-explorer-btn')!;
const create = () =>
  ExplorerPanel.fromDocument({
    getSources: () => sources,
    onOpenSource,
    onDeleteSource,
    download: () => {},
    basePath: '/',
  })!;

beforeEach(() => {
  localStorage.clear();
  onOpenSource.mockReset();
  onDeleteSource.mockReset();
  sources = [source('a'), source('b', { active: true })];
  document.body.innerHTML = EXPLORER_HTML;
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('ExplorerPanel', () => {
  it('exposes each source with its tab id, full name, open state and selection', () => {
    create();
    expect(items().map((el) => [{ ...el.dataset }, el.getAttribute('aria-selected')])).toEqual([
      [{ explorerItem: 'source', tabId: 'a', filename: 'a.c', open: 'true' }, 'false'],
      [{ explorerItem: 'source', tabId: 'b', filename: 'b.c', open: 'true' }, 'true'],
    ]);
  });

  it('opens and closes from the title bar as well, and both buttons say whether it is open (#1636)', () => {
    const explorer = create();
    const top = document.getElementById('toggle-sidebar-btn')!;
    const states = () => [explorer.isOpen, toggle().getAttribute('aria-expanded'), top.getAttribute('aria-pressed')];
    const before = states();
    top.click();
    const after = states();
    toggle().click();
    expect([before, after, states()]).toEqual([
      [false, 'false', 'false'],
      [true, 'true', 'true'],
      [false, 'false', 'false'],
    ]);
  });

  it('follows the sources on refresh and shows the empty message only when there are none', () => {
    const explorer = create();
    const empty = document.querySelector<HTMLElement>('[data-role="empty"]')!;
    expect(empty.hidden).toBe(true);
    sources = [];
    explorer.refresh();
    expect([items().length, empty.hidden]).toEqual([0, false]);
  });

  it('asks to open the tab of the chosen source', () => {
    create();
    items()[0]!.click();
    expect(onOpenSource.mock.calls).toEqual([['a']]);
  });

  it('keeps a closed file in the list and tells it apart from the open ones (#1311)', () => {
    sources = [source('a', { open: false }), source('b', { active: true })];
    create();
    const [closed, open] = items();
    expect([closed!.dataset.open, open!.dataset.open]).toEqual(['false', 'true']);
    expect(closed!.textContent).not.toBe('a.c');
    closed!.click();
    expect(onOpenSource.mock.calls).toEqual([['a']]);
  });

  it('asks to delete a source with its own button, without opening it (#1311)', () => {
    create();
    items()[0]!.querySelector<HTMLElement>('[data-action="delete"]')!.click();
    expect(onDeleteSource.mock.calls).toEqual([['a', 'a.c']]);
    expect(onOpenSource).not.toHaveBeenCalled();
  });

  it('offers no delete button where files cannot be deleted (exam)', () => {
    ExplorerPanel.fromDocument({
      getSources: () => sources,
      onOpenSource,
      onDeleteSource: null,
      download: () => {},
      basePath: '/',
    });
    expect([items().length, panel().querySelector('[data-action="delete"]')]).toEqual([2, null]);
  });

  it('opens and moves the focus to the first file when revealed', () => {
    create().reveal();
    expect([panel().dataset.open, document.activeElement]).toEqual(['true', items()[0]]);
  });

  it('starts closed, toggles with the button, and reopens in the state it was left in', () => {
    create();
    expect([panel().dataset.open, toggle().getAttribute('aria-expanded')]).toEqual(['false', 'false']);
    toggle().click();
    expect([panel().dataset.open, toggle().getAttribute('aria-expanded')]).toEqual(['true', 'true']);
    expect(create().isOpen).toBe(true);
  });

  it('closes with its own button and returns the focus to the toggle button', () => {
    create();
    toggle().click();
    panel().querySelector<HTMLElement>('[data-action="close"]')!.click();
    expect([panel().dataset.open, document.activeElement]).toEqual(['false', toggle()]);
  });

  it('still opens and closes when the browser storage cannot be used', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    create();
    toggle().click();
    expect(panel().dataset.open).toBe('true');
  });

  it.each(['dragover', 'drop'])('stops the browser from opening a file on %s', (type) => {
    create();
    const event = new Event(type, { bubbles: true, cancelable: true });
    items()[0]!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });
});
