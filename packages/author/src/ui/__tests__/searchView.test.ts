// @vitest-environment happy-dom
/** 検索のビュー (`SearchView`) の動き (#1512) */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchView } from '../SearchView.js';
import { MAX_MATCHES } from '../../workspace/textSearch.js';

beforeEach(() => {
  document.body.replaceChildren();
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
