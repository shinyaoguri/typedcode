// @vitest-environment happy-dom
/** エクスプローラー (#1394) の状態契約 (`#explorer[data-open]` と行の data-*) と、落としたファイルの扱い */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExplorerPanel } from '../ExplorerPanel.js';
import type { SourceEntry } from '../explorerNodes.js';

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
const panel = () => document.getElementById('explorer')!;
const toggle = () => document.getElementById('toggle-explorer-btn')!;
const items = () => [...document.querySelectorAll<HTMLElement>('[data-explorer-item]')];
const create = () => ExplorerPanel.fromDocument({ getSources: () => sources, onOpenSource, basePath: '/' })!;

beforeEach(() => {
  localStorage.clear();
  onOpenSource.mockReset();
  sources = [source('a'), source('b', { active: true })];
  document.body.innerHTML = `
    <button id="toggle-explorer-btn"></button>
    <aside id="explorer" data-open="false">
      <button data-action="close"></button>
      <div data-role="tree"></div>
      <p data-role="empty"></p>
    </aside>`;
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
