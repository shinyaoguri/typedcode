// @vitest-environment happy-dom
/** ファイル名で開く (`QuickOpen`) と検索のビュー (`SearchView`) の動き (#1512) */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuickOpen } from '../QuickOpen.js';
import { SearchView } from '../SearchView.js';
import { MAX_MATCHES } from '../../workspace/textSearch.js';

const press = (target: Element, key: string, init: KeyboardEventInit = {}): void => {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
};
const type = (input: HTMLInputElement, value: string): void => {
  input.value = value;
  input.dispatchEvent(new Event('input'));
};

beforeEach(() => {
  document.body.replaceChildren();
});

describe('QuickOpen', () => {
  const mount = () => {
    const open = vi.fn();
    const quick = new QuickOpen({ choices: () => ['a.md', '1回/b.md', 'c.md'].map((path) => ({ path })), open });
    const before = document.createElement('button');
    document.body.append(before, quick.element);
    before.focus();
    quick.show();
    const input = quick.element.querySelector('input')!;
    const selected = () => quick.element.querySelector<HTMLElement>('[aria-selected="true"]')?.dataset.quickPath;
    return { quick, open, before, input, selected };
  };

  it('moves through the list, around its ends, with the arrows and with the same shortcut again', () => {
    const { quick, input, selected } = mount();
    const seen = [selected()];
    press(input, 'ArrowUp');
    seen.push(selected());
    press(input, 'ArrowDown');
    seen.push(selected());
    quick.show();
    seen.push(selected());
    expect(seen).toEqual(['a.md', 'c.md', 'a.md', '1回/b.md']);
    expect(document.getElementById(input.getAttribute('aria-activedescendant')!)?.title).toBe('1回/b.md');
  });

  it('opens nothing when nothing matches, and gives the focus back on Escape', () => {
    const { quick, open, before, input } = mount();
    type(input, 'zzz');
    press(input, 'Enter');
    expect([open.mock.calls.length, quick.element.dataset.count, quick.element.hidden]).toEqual([0, '0', false]);
    press(input, 'Escape');
    expect([quick.element.hidden, document.activeElement]).toEqual([true, before]);
  });

  it('does not take the Enter that settles a Japanese conversion', () => {
    const { open, input } = mount();
    press(input, 'Enter', { isComposing: true });
    expect(open).not.toHaveBeenCalled();
    press(input, 'Enter');
    expect(open).toHaveBeenCalledWith('a.md');
  });
});

describe('SearchView', () => {
  const idle = { isDirty: () => false, replace: vi.fn(async () => undefined) };

  it('shows the newest search even when an older one finishes later', async () => {
    let release = (): void => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    let first = true;
    const view = new SearchView({
      files: () => ['a.md'],
      read: async () => {
        if (first) {
          first = false;
          await slow;
        }
        return 'old new new';
      },
      open: vi.fn(),
      ...idle,
    });
    document.body.append(view.element);
    view.focus('old');
    await vi.waitFor(() => expect(first).toBe(false));
    view.focus('new');
    await vi.waitFor(() => expect(view.element.dataset.matchCount).toBe('2'));
    release();
    await slow;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect([view.element.dataset.searchState, view.element.dataset.matchCount]).toEqual(['done', '2']);
  });

  it('empties the result when the query is cleared', async () => {
    const view = new SearchView({ files: () => ['a.md'], read: async () => 'x', open: vi.fn(), ...idle });
    document.body.append(view.element);
    view.focus('x');
    await vi.waitFor(() => expect(view.element.dataset.searchState).toBe('done'));
    view.reset();
    await vi.waitFor(() => expect(view.element.dataset.searchState).toBe('idle'));
    expect(view.element.querySelectorAll('[data-search-path]')).toHaveLength(0);
  });

  it('does not offer to replace all while only a part of the matches is listed, and says why', async () => {
    const view = new SearchView({
      files: () => ['a.md'],
      read: async () => 'x'.repeat(MAX_MATCHES + 1),
      open: vi.fn(),
      ...idle,
    });
    document.body.append(view.element);
    view.showReplace('x');
    await vi.waitFor(() => expect(view.element.dataset.searchState).toBe('done'));
    const button = view.element.querySelector<HTMLButtonElement>('[data-action="replace-all"]')!;
    expect(button.disabled).toBe(true);
    expect(button.title).not.toBe(button.getAttribute('aria-label'));
  });
});
