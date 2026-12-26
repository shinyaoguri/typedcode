// @vitest-environment happy-dom
/**
 * TabUIController のマウス操作 (クリック・ダブルクリック・ドラッグでの並べ替え)・認証状態の表示・
 * Untitled 番号のテスト (#931)。
 *
 * タブのクリックは記録先のタブを切り替え、ドラッグは export の順序になるタブの並びを変える。
 * 閾値未満の動きをドラッグにしないこと、落とした位置から正しい並べ替えを TabManager に渡すこと、
 * 認証の失敗理由をタブに出すことを確かめる。翻訳はキーのまま返す。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerificationState } from '@typedcode/shared';
import type { TabManager } from '../TabManager.js';

vi.mock('../../../i18n/index.js', () => ({ t: (key: string) => key }));

const { TabUIController } = await import('../TabUIController.js');

interface FakeTab {
  id: string;
  filename: string;
  language: string;
  verificationState: VerificationState;
  verificationDetails?: { timestamp?: string; failureReason?: string };
}

/** 各タブは幅 100px で左から並ぶ (a: 0–100, b: 100–200, c: 200–300)。happy-dom はレイアウトしないので当てる */
const TAB_WIDTH = 100;

function layoutTabs(container: HTMLElement): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const tabs = [...container.querySelectorAll<HTMLElement>('.editor-tab')];
    const index = tabs.findIndex((el) => el.dataset.tabId === this.dataset.tabId);
    const left = Math.max(index, 0) * TAB_WIDTH;
    return {
      left,
      top: 0,
      width: TAB_WIDTH,
      height: 30,
      right: left + TAB_WIDTH,
      bottom: 30,
      x: left,
      y: 0,
    } as DOMRect;
  });
}

function setup(tabs: FakeTab[] = ['a', 'b', 'c'].map((id) => tab(id))) {
  const container = document.getElementById('editor-tabs')!;
  let activeId = tabs[0]?.id ?? null;
  const switchTab = vi.fn((id: string) => {
    activeId = id;
    return Promise.resolve(true);
  });
  const reorderTab = vi.fn((from: number, to: number) => {
    const [moved] = tabs.splice(from, 1);
    tabs.splice(to, 0, moved!);
  });
  const renameTab = vi.fn((id: string, name: string) => {
    const target = tabs.find((t) => t.id === id);
    if (target) target.filename = name;
    return true;
  });
  const closeTab = vi.fn((_tabId: string) => true);
  const manager = {
    getAllTabs: () => tabs,
    getOpenTabs: () => tabs,
    getActiveTab: () => tabs.find((t) => t.id === activeId) ?? null,
    getTab: (id: string) => tabs.find((t) => t.id === id) ?? null,
    switchTab,
    reorderTab,
    renameTab,
    closeTab,
  } as unknown as TabManager;
  const ui = new TabUIController({ container, tabManager: manager, basePath: '/base/' });
  ui.updateUI();
  layoutTabs(container);
  return { ui, container, tabs, switchTab, reorderTab, renameTab, closeTab };
}

function tab(id: string, overrides: Partial<FakeTab> = {}): FakeTab {
  return { id, filename: `file-${id}`, language: 'c', verificationState: 'skipped', ...overrides };
}

const tabEl = (id: string): HTMLElement => document.querySelector<HTMLElement>(`.editor-tab[data-tab-id="${id}"]`)!;
const order = (container: HTMLElement): string[] =>
  [...container.querySelectorAll<HTMLElement>('.editor-tab')].map((el) => el.dataset.tabId!);

function mouse(target: EventTarget, type: string, clientX: number, button = 0): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 10, button }));
}

/** タブ id の要素を startX で押し、xs を順に動かして最後の位置で離す */
function drag(id: string, startX: number, ...xs: number[]): void {
  mouse(tabEl(id), 'mousedown', startX);
  for (const x of xs) mouse(document, 'mousemove', x);
  mouse(document, 'mouseup', xs.at(-1) ?? startX);
}

beforeEach(() => {
  document.body.innerHTML = '<div id="editor-tabs"><button class="add-tab-btn">+</button></div>';
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  document.body.innerHTML = '';
  document.body.className = '';
});

describe('TabUIController clicks', () => {
  it('switches to a tab on a single click without reordering', () => {
    const { switchTab, reorderTab } = setup();

    drag('b', 150);

    expect(switchTab).toHaveBeenCalledWith('b');
    expect(reorderTab).not.toHaveBeenCalled();
  });

  it('treats a move below the 5px threshold as a click, not a drag', () => {
    const { switchTab, reorderTab } = setup();

    drag('b', 150, 153, 154);

    expect(switchTab).toHaveBeenCalledWith('b');
    expect(reorderTab).not.toHaveBeenCalled();
    expect(document.querySelector('.editor-tab-ghost')).toBeNull();
  });

  it('ignores a right-button press', () => {
    const { switchTab } = setup();

    drag('b', 150);
    switchTab.mockClear();
    mouse(tabEl('c'), 'mousedown', 250, 2);
    mouse(document, 'mouseup', 250, 2);

    expect(switchTab).not.toHaveBeenCalled();
  });

  it('does not start a click or drag from the close button', () => {
    const { switchTab } = setup();

    mouse(tabEl('b').querySelector('.tab-close-btn')!, 'mousedown', 190);
    mouse(document, 'mouseup', 190);

    expect(switchTab).not.toHaveBeenCalled();
  });

  it('opens the filename editor on a double click within 300ms on the same tab', () => {
    vi.useFakeTimers();
    const { switchTab } = setup();

    drag('b', 150);
    vi.advanceTimersByTime(100);
    drag('b', 150);

    expect(switchTab).toHaveBeenCalledTimes(1);
    const input = tabEl('b').querySelector<HTMLInputElement>('.tab-filename-input');
    expect(input?.value).toBe('file-b');
  });

  it('treats two clicks 300ms apart as two single clicks', () => {
    vi.useFakeTimers();
    const { switchTab } = setup();

    drag('b', 150);
    vi.advanceTimersByTime(300);
    drag('b', 150);

    expect(switchTab).toHaveBeenCalledTimes(2);
    expect(document.querySelector('.tab-filename-input')).toBeNull();
  });

  it('does not treat clicks on two different tabs as a double click', () => {
    const { switchTab } = setup();

    drag('a', 50);
    drag('b', 150);

    expect(switchTab.mock.calls.map((c) => c[0])).toEqual(['a', 'b']);
    expect(document.querySelector('.tab-filename-input')).toBeNull();
  });
});

describe('TabUIController drag to reorder', () => {
  it('moves the first tab to the end when dropped past the last tab midpoint', () => {
    const { container, reorderTab } = setup();

    drag('a', 50, 120, 280);

    expect(reorderTab).toHaveBeenCalledWith(0, 2);
    expect(order(container)).toEqual(['b', 'c', 'a']);
  });

  it('moves the last tab to the front when dropped before the first tab midpoint', () => {
    const { container, reorderTab } = setup();

    drag('c', 250, 200, 10);

    expect(reorderTab).toHaveBeenCalledWith(2, 0);
    expect(order(container)).toEqual(['c', 'a', 'b']);
  });

  it('moves a tab one step right when dropped between the next two tabs', () => {
    const { container, reorderTab } = setup();

    drag('a', 50, 100, 160);

    expect(reorderTab).toHaveBeenCalledWith(0, 1);
    expect(order(container)).toEqual(['b', 'a', 'c']);
  });

  it('does not reorder when the tab is dropped back at its own position', () => {
    const { reorderTab, switchTab } = setup();

    drag('b', 150, 120, 160);

    expect(reorderTab).not.toHaveBeenCalled();
    expect(switchTab).not.toHaveBeenCalled();
  });

  it('shows a ghost and a drop separator before the target while dragging, and removes both on drop', () => {
    const { container } = setup();

    mouse(tabEl('a'), 'mousedown', 50);
    mouse(document, 'mousemove', 160);

    const ghost = document.querySelector<HTMLElement>('.editor-tab-ghost');
    expect(ghost?.querySelector('.tab-filename')?.textContent).toBe('file-a');
    expect(ghost?.style.left).toBe('110px');
    expect(document.body.classList.contains('tab-dragging')).toBe(true);
    const placeholder = container.querySelector('.editor-tab-placeholder');
    expect(placeholder?.nextElementSibling).toBe(tabEl('c'));

    mouse(document, 'mousemove', 290);
    expect(container.querySelector('.editor-tab-placeholder')?.nextElementSibling?.className).toBe('add-tab-btn');

    mouse(document, 'mouseup', 290);
    expect(document.querySelector('.editor-tab-ghost')).toBeNull();
    expect(container.querySelector('.editor-tab-placeholder')).toBeNull();
    expect(document.body.classList.contains('tab-dragging')).toBe(false);
  });

  it('stops following the mouse after the drop', () => {
    const { reorderTab } = setup();

    drag('a', 50, 120, 280);
    mouse(document, 'mousemove', 10);
    mouse(document, 'mouseup', 10);

    expect(reorderTab).toHaveBeenCalledTimes(1);
  });

  it('leaves no document mousemove or mouseup listener behind after a click or a drop', () => {
    setup();
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    const balance = (type: string): number =>
      add.mock.calls.filter((c) => c[0] === type).length - remove.mock.calls.filter((c) => c[0] === type).length;

    drag('b', 150);
    drag('a', 50, 120, 280);

    expect(balance('mousemove')).toBe(0);
    expect(balance('mouseup')).toBe(0);
  });
});

describe('TabUIController verification indicator', () => {
  const indicator = (id: string): HTMLElement | null => tabEl(id).querySelector<HTMLElement>('.tab-verification');

  it('shows a verified indicator with the verification time', () => {
    const timestamp = '2026-01-02T03:04:05.000Z';
    setup([tab('a', { verificationState: 'verified', verificationDetails: { timestamp } })]);

    expect(indicator('a')?.classList.contains('verified')).toBe(true);
    expect(indicator('a')?.title).toBe(`✓ tabs.verifiedTooltip\n${new Date(timestamp).toLocaleString()}`);
  });

  it('shows a verified indicator without a time when none was recorded', () => {
    setup([tab('a', { verificationState: 'verified' })]);

    expect(indicator('a')?.title).toBe('✓ tabs.verifiedTooltip');
  });

  it.each([
    ['timeout', 'tabs.failureTimeout'],
    ['network_error', 'tabs.failureNetworkError'],
    ['challenge_failed', 'tabs.failureChallengeFailed'],
    ['token_acquisition_failed', 'tabs.failureTokenFailed'],
    [undefined, 'tabs.failureUnknown'],
  ])('names the failure reason %s in the failed indicator', (failureReason, text) => {
    setup([tab('a', { verificationState: 'failed', verificationDetails: { failureReason } })]);

    expect(indicator('a')?.classList.contains('failed')).toBe(true);
    expect(indicator('a')?.title).toBe(`✗ tabs.failedTooltip\n${text}`);
  });

  it('appends the failure time to the failed indicator', () => {
    const timestamp = '2026-01-02T03:04:05.000Z';
    setup([tab('a', { verificationState: 'failed', verificationDetails: { failureReason: 'timeout', timestamp } })]);

    expect(indicator('a')?.title).toBe(
      `✗ tabs.failedTooltip\ntabs.failureTimeout\n${new Date(timestamp).toLocaleString()}`
    );
  });

  it.each(['skipped', 'pending'] as const)('shows no indicator for a %s tab', (verificationState) => {
    setup([tab('a', { verificationState })]);

    expect(indicator('a')).toBeNull();
  });
});

describe('TabUIController rendering details', () => {
  it('uses the language SVG icon under the base path when the language has one, and a generic icon otherwise', () => {
    setup([tab('a', { language: 'python' }), tab('b', { language: 'no-such-language' })]);

    expect(tabEl('a').querySelector('img.tab-icon')?.getAttribute('src')).toBe('/base/icons/python.svg');
    expect(tabEl('b').querySelector('img.tab-icon')).toBeNull();
    expect(tabEl('b').querySelector('i.tab-icon')).not.toBeNull();
  });

  it('appends tabs at the end when the strip has no add button', () => {
    document.body.innerHTML = '<div id="editor-tabs"></div>';
    const { container } = setup();

    expect(order(container)).toEqual(['a', 'b', 'c']);
  });

  it('falls back to "untitled" when the filename editor is confirmed empty', () => {
    const { ui, renameTab } = setup();

    ui.startFilenameEdit(tabEl('a'), 'a');
    const input = tabEl('a').querySelector<HTMLInputElement>('.tab-filename-input')!;
    input.value = '   ';
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }));

    expect(renameTab).toHaveBeenCalledWith('a', 'untitled');
  });

  it('empties the strip and stops dragging on dispose', () => {
    const { ui, container, reorderTab } = setup();
    mouse(tabEl('a'), 'mousedown', 50);
    mouse(document, 'mousemove', 280);

    ui.dispose();
    mouse(document, 'mouseup', 280);

    expect(container.innerHTML).toBe('');
    expect(reorderTab).not.toHaveBeenCalled();
    expect(document.querySelector('.editor-tab-ghost')).toBeNull();
  });
});

/** 閉じるとファイルが残るので、確認は出さない (#1311) */
describe('TabUIController close button', () => {
  const closeButton = (id: string) => tabEl(id).querySelector<HTMLElement>('.tab-close-btn')!;

  it('closes the tab at once, and moves focus to the close button of the active tab', () => {
    const { ui, tabs, closeTab } = setup();
    closeTab.mockImplementation(() => {
      tabs.splice(1, 1);
      ui.updateUI();
      return true;
    });

    closeButton('b').focus();
    closeButton('b').click();

    expect(closeTab.mock.calls).toEqual([['b']]);
    expect(document.activeElement).toBe(closeButton('a'));
  });

  it('keeps focus where it is when the tab cannot be closed (exam lock)', () => {
    const { closeTab } = setup();
    closeTab.mockReturnValue(false);

    closeButton('b').focus();
    closeButton('b').click();

    expect(document.activeElement).toBe(closeButton('b'));
  });
});

describe('TabUIController.getNextUntitledNumber', () => {
  it('returns 1 when no tab is named Untitled-N', () => {
    const { ui } = setup([tab('a', { filename: 'main' })]);

    expect(ui.getNextUntitledNumber()).toBe(1);
  });

  it('returns one more than the highest Untitled-N, case-insensitively, ignoring other names', () => {
    const { ui } = setup([
      tab('a', { filename: 'Untitled-2' }),
      tab('b', { filename: 'untitled-7' }),
      tab('c', { filename: 'Untitled-9.c' }),
      tab('d', { filename: 'notes' }),
    ]);

    expect(ui.getNextUntitledNumber()).toBe(8);
  });
});
