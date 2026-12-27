// @vitest-environment happy-dom
/** 右クリックのメニュー (`contextMenu.ts`。#1508) のキー操作・閉じ方・フォーカスの戻し先 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { showContextMenu } from '../contextMenu.js';

let opener: HTMLButtonElement;
const run = { open: vi.fn(), rename: vi.fn(), remove: vi.fn() };

function show(): HTMLElement {
  showContextMenu({
    name: 'test',
    label: 'actions',
    groups: [
      [{ action: 'open', label: 'Open', run: run.open }],
      [],
      [
        { action: 'rename', label: 'Rename', shortcut: 'F2', run: run.rename },
        { action: 'delete', label: 'Delete', run: run.remove },
      ],
    ],
    x: 10,
    y: 10,
  });
  return document.querySelector<HTMLElement>('[data-menu="test"]')!;
}

const press = (key: string): boolean =>
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
const focused = (): string | undefined => (document.activeElement as HTMLElement).dataset.action;

beforeEach(() => {
  opener = document.createElement('button');
  document.body.replaceChildren(opener);
  opener.focus();
  vi.clearAllMocks();
});

afterEach(() => document.dispatchEvent(new Event('pointerdown')));

describe('showContextMenu', () => {
  it('focuses the first item and separates only the groups that have items', () => {
    const menu = show();
    expect(focused()).toBe('open');
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(1);
  });

  it.each([
    [['ArrowDown'], 'rename'],
    [['ArrowUp'], 'delete'],
    [['End', 'ArrowDown'], 'open'],
    [['End', 'Home'], 'open'],
    [['d'], 'delete'],
  ])('moves with %j to %s', (keys, action) => {
    show();
    for (const key of keys) press(key);
    expect(focused()).toBe(action);
  });

  it('runs the focused item after closing and returning the focus', () => {
    run.rename.mockImplementation(() => expect(document.activeElement).toBe(opener));
    const menu = show();
    press('ArrowDown');
    press('Enter');
    expect(run.rename).toHaveBeenCalledOnce();
    expect(menu.isConnected).toBe(false);
  });

  it('runs a clicked item once', () => {
    const menu = show();
    menu.querySelector<HTMLElement>('[data-action="delete"]')!.click();
    expect(run.remove).toHaveBeenCalledOnce();
  });

  it.each(['Escape', 'Tab'])('closes with %s without running anything', (key) => {
    const menu = show();
    press(key);
    expect(menu.isConnected).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(run.open).not.toHaveBeenCalled();
  });

  it('closes when something outside is pressed, and when another menu opens', () => {
    const first = show();
    const second = show();
    expect(first.isConnected).toBe(false);
    opener.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(second.isConnected).toBe(false);
  });
});
