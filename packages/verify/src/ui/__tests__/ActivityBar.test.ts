// @vitest-environment happy-dom
/**
 * 設定メニューの検証モードのボタン (`#verify-mode-btn`) の状態契約 `data-verify-mode` (#1074)。
 *
 * E2E はラベルの本文ではなくこの属性で今のモードを読み、押した後に開いた proof の判定 (`data-integrity`) と
 * 突き合わせる。属性が検証キューへ渡すモード (`onVerifyModeChange` の引数) とずれると、E2E が表示と
 * 実際の検証を取り違えるので、両者が常に同じ値であることをここで固定する。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerificationMode } from '../../types';
import { ActivityBar } from '../ActivityBar.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

function modeButton(): HTMLElement {
  return document.getElementById('verify-mode-btn')!;
}

function mountActivityBar(initialVerifyMode: VerificationMode, onVerifyModeChange = vi.fn()): void {
  new ActivityBar({
    onThemeToggle: () => {},
    onVerifyModeChange,
    initialVerifyMode,
  });
}

beforeEach(() => {
  mountVerifyIndexHtml();
});

describe('#verify-mode-btn data-verify-mode (#1074)', () => {
  it('exposes the initial mode before the button is pressed', () => {
    mountActivityBar('fast');

    expect(modeButton().dataset.verifyMode).toBe('fast');
  });

  it('exposes the same mode it hands to the queue on every press, cycling fast → audit → full → fast', () => {
    const onVerifyModeChange = vi.fn();
    mountActivityBar('fast', onVerifyModeChange);

    const exposed: Array<string | undefined> = [];
    for (let i = 0; i < 3; i++) {
      modeButton().click();
      exposed.push(modeButton().dataset.verifyMode);
    }

    expect(exposed).toEqual(['audit', 'full', 'fast']);
    expect(onVerifyModeChange.mock.calls.map(([mode]) => mode)).toEqual(exposed);
  });
});

describe('the parts shared with the other apps (#1551)', () => {
  const settings = () => document.getElementById('settings-btn')!;
  const press = (key: string) => settings().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

  it('reports the settings menu as open and closes it on Escape', () => {
    mountActivityBar('fast');
    expect(settings().getAttribute('aria-expanded')).toBe('false');

    settings().click();
    expect(settings().getAttribute('aria-expanded')).toBe('true');

    press('Escape');
    expect(settings().getAttribute('aria-expanded')).toBe('false');
  });

  it('keeps the menu open while the mode is cycled', () => {
    mountActivityBar('fast');
    settings().click();
    modeButton().click();
    expect(settings().getAttribute('aria-expanded')).toBe('true');
  });

  it('reports whether the explorer is shown', () => {
    mountActivityBar('fast');
    const explorer = document.getElementById('explorer-toggle-btn')!;
    expect(explorer.getAttribute('aria-expanded')).toBe('true');
    explorer.click();
    expect(explorer.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('the two buttons for the Explorer (#1636)', () => {
  it('open and close it together, and both say whether it is open', () => {
    const onExplorerToggle = vi.fn();
    new ActivityBar({ onThemeToggle: () => {}, onExplorerToggle });
    const side = document.getElementById('explorer-toggle-btn')!;
    const top = document.getElementById('sidebar-toggle')!;
    const states = () => [side.getAttribute('aria-expanded'), top.getAttribute('aria-pressed')];

    expect(states()).toEqual(['true', 'true']);
    top.click();
    expect(states()).toEqual(['false', 'false']);
    side.click();
    expect(states()).toEqual(['true', 'true']);
    expect(onExplorerToggle).toHaveBeenCalledTimes(2);
  });
});
