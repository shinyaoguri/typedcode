// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { isBrowserSaveShortcut, preventBrowserSave } from '../browserSaveShortcut.js';

const key = (over: Partial<KeyboardEventInit>): KeyboardEvent =>
  new KeyboardEvent('keydown', { key: 's', bubbles: true, cancelable: true, ...over });

describe('isBrowserSaveShortcut', () => {
  it.each<[string, KeyboardEventInit]>([
    ['Ctrl+S', { ctrlKey: true }],
    ['Cmd+S', { metaKey: true }],
    ['Ctrl+Shift+S', { ctrlKey: true, shiftKey: true, key: 'S' }],
    ['Cmd+Shift+S', { metaKey: true, shiftKey: true, key: 'S' }],
    ['Ctrl+S with Caps Lock', { ctrlKey: true, key: 'S' }],
  ])('matches %s', (_name, init) => {
    expect(isBrowserSaveShortcut(key(init))).toBe(true);
  });

  it.each<[string, KeyboardEventInit]>([
    ['s alone', {}],
    ['Shift+S', { shiftKey: true, key: 'S' }],
    ['Option+S, which types a character on macOS', { altKey: true, key: 'ß' }],
    ['AltGr+S, which arrives as Ctrl+Alt on Windows', { ctrlKey: true, altKey: true }],
    ['Cmd+Option+S', { metaKey: true, altKey: true }],
    ['another shortcut', { ctrlKey: true, key: 'a' }],
  ])('does not match %s', (_name, init) => {
    expect(isBrowserSaveShortcut(key(init))).toBe(false);
  });
});

describe('preventBrowserSave', () => {
  beforeAll(() => preventBrowserSave());
  afterEach(() => document.body.replaceChildren());

  it('prevents the default and still delivers the key to the focused element', () => {
    const field = document.body.appendChild(document.createElement('textarea'));
    const received = vi.fn();
    field.addEventListener('keydown', received);
    const save = key({ metaKey: true });
    field.dispatchEvent(save);
    expect(save.defaultPrevented).toBe(true);
    expect(received).toHaveBeenCalledTimes(1);
  });

  it('leaves other keys alone', () => {
    const plain = key({});
    document.body.dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
  });

  it('applies even when the focused element stops the propagation', () => {
    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.addEventListener('keydown', (e) => e.stopPropagation());
    const save = key({ ctrlKey: true });
    dialog.dispatchEvent(save);
    expect(save.defaultPrevented).toBe(true);
  });
});
