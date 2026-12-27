/** キーの割り当て (`shortcuts.ts`。#1512) */

import { describe, expect, it } from 'vitest';
import { commandFor } from '../shortcuts.js';

const press = (key: string, modifiers: Partial<KeyboardEvent> = {}): KeyboardEvent =>
  ({
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    ...modifiers,
  }) as KeyboardEvent;

describe('commandFor', () => {
  it.each([
    ['p', {}, 'quick-open'],
    ['F', { shiftKey: true }, 'view-search'],
    ['f', {}, undefined],
    ['P', { shiftKey: true }, undefined],
    ['\\', {}, 'split'],
    ['¥', {}, 'split'],
    ['w', {}, undefined],
    ['b', { altKey: true }, undefined],
  ])('Ctrl+%s %j is %s', (key, modifiers, command) => {
    expect(commandFor(press(key, { ctrlKey: true, ...modifiers }), false)).toBe(command);
  });

  it('leaves the cursor keys of a Mac text field (Ctrl+P, Ctrl+B) alone, and takes Cmd instead', () => {
    expect(commandFor(press('p', { ctrlKey: true }), true)).toBeUndefined();
    expect(commandFor(press('b', { ctrlKey: true }), true)).toBeUndefined();
    expect(commandFor(press('p', { metaKey: true }), true)).toBe('quick-open');
  });

  it('saves with either key everywhere, because losing work costs more than a stolen key', () => {
    for (const isMac of [true, false]) {
      expect(commandFor(press('s', { ctrlKey: true }), isMac)).toBe('save');
      expect(commandFor(press('S', { metaKey: true, shiftKey: true }), isMac)).toBe('save-all');
    }
  });
});
