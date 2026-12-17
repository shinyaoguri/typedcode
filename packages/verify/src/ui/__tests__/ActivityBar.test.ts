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
    onOpenFile: () => {},
    onOpenFolder: () => {},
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
