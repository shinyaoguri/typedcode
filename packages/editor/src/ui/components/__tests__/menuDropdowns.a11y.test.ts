// @vitest-environment happy-dom
/**
 * Activity Bar の設定メニューのボタン (`#settings-btn`) の a11y (#743)。
 * popup を持つことを `aria-haspopup` で示し、`aria-expanded` が開閉 (`.visible`) に追従する。
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DropdownMenu } from '../DropdownMenu.js';

const buttonId = 'settings-btn';
const dropdownId = 'settings-dropdown';

describe('SettingsDropdown aria-expanded', () => {
  let menu: DropdownMenu;
  const button = (): HTMLElement => document.getElementById(buttonId)!;
  const expanded = (): string | null => button().getAttribute('aria-expanded');

  beforeEach(() => {
    document.body.innerHTML = `
      <button id="${buttonId}" aria-controls="${dropdownId}">menu</button>
      <div id="${dropdownId}"><button id="item">item</button></div>
      <button id="outside">outside</button>`;
    menu = new DropdownMenu('SettingsDropdown');
    menu.initialize({ buttonId, dropdownId });
  });

  afterEach(() => {
    menu.dispose();
    document.body.innerHTML = '';
  });

  it('marks the button as opening a popup and starts collapsed', () => {
    expect(button().getAttribute('aria-haspopup')).toBe('true');
    expect(expanded()).toBe('false');
  });

  it('reports "true" while the menu is open and "false" after the button closes it again', () => {
    button().click();
    expect(menu.isVisible).toBe(true);
    expect(expanded()).toBe('true');
    button().click();
    expect(menu.isVisible).toBe(false);
    expect(expanded()).toBe('false');
  });

  it('reports "false" after a click outside the menu closes it', () => {
    button().click();
    document.getElementById('outside')!.click();
    expect(menu.isVisible).toBe(false);
    expect(expanded()).toBe('false');
  });

  it('follows open() and close() called by menu items', () => {
    menu.open();
    expect(expanded()).toBe('true');
    menu.close();
    expect(expanded()).toBe('false');
  });

  it('closes on Escape and returns the focus from the menu to its button (#1513)', () => {
    button().click();
    document.getElementById('item')!.focus();
    document.getElementById('item')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(menu.isVisible).toBe(false);
    expect(expanded()).toBe('false');
    expect(document.activeElement).toBe(button());
  });

  it('closes when the button of another menu is pressed (#1513)', () => {
    document.body.insertAdjacentHTML('beforeend', '<button id="other-btn"></button><div id="other-menu"></div>');
    const other = new DropdownMenu('Other');
    other.initialize({ buttonId: 'other-btn', dropdownId: 'other-menu' });
    button().click();
    document.getElementById('other-btn')!.click();
    expect(other.isVisible).toBe(true);
    expect(menu.isVisible).toBe(false);
    other.dispose();
  });
});
