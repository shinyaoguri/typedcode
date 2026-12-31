// @vitest-environment happy-dom
/** ファイル名で開く (`quickOpen.ts`。#1512 / #1636)。ダイアログの後ろで出さないことは、E2E の titlebar.spec.ts が見る */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isQuickOpenKey, QuickOpen, wireQuickOpen } from '../quickOpen.js';

const LABELS = { label: 'Go to file', placeholder: 'Type a name', empty: 'Nothing' };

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
    const quick = new QuickOpen({
      labels: LABELS,
      choices: () => ['a.md', '1回/b.md', 'c.md'].map((path) => ({ path })),
      open,
    });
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
    expect(open).toHaveBeenCalledWith({ path: 'a.md' });
  });
});

describe('wireQuickOpen', () => {
  const wire = (isReady?: () => boolean) => {
    const quick = new QuickOpen({ labels: LABELS, choices: () => [{ path: 'a.md' }], open: vi.fn() });
    const button = document.createElement('button');
    document.body.append(button);
    wireQuickOpen(quick, button, LABELS.label, isReady);
    return { quick, button };
  };
  const pressShortcut = () => {
    const event = new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
    return event;
  };

  it('opens the list from the button and says the shortcut on it', () => {
    const { quick, button } = wire();
    expect([button.title, button.getAttribute('aria-keyshortcuts')]).toEqual(['Go to file (Ctrl+P)', 'Control+P']);
    button.click();
    expect(quick.element.hidden).toBe(false);
  });

  it('keeps the print dialog of the browser away even while the list cannot be shown', () => {
    let ready = false;
    const { quick } = wire(() => ready);
    expect([pressShortcut().defaultPrevented, quick.element.hidden]).toEqual([true, true]);
    ready = true;
    expect([pressShortcut().defaultPrevented, quick.element.hidden]).toEqual([true, false]);
  });

  it.each([
    ['Ctrl+P', { ctrlKey: true }, [true, false]],
    ['Cmd+P', { metaKey: true }, [false, true]],
    ['Ctrl+Shift+P', { ctrlKey: true, shiftKey: true }, [false, false]],
    ['P alone', {}, [false, false]],
  ])('takes %s only where it means "go to file" (other, Mac)', (_name, init, expected) => {
    const event = new KeyboardEvent('keydown', { key: 'p', ...init });
    expect([isQuickOpenKey(event, false), isQuickOpenKey(event, true)]).toEqual(expected);
  });
});
