// @vitest-environment happy-dom
/**
 * TabBar のマウス操作 (クリックでの選択・ドラッグでの並べ替え。#1339)。
 *
 * 並べ替えの計算は app-ui の部品が持つので、ここでは検証 Web のタブに正しくつながっていること (選択の通知・並びの反映・
 * 閉じるボタンの除外・ゴーストと区切りのクラス) を、実際の index.html の上で確かめる。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TabBar } from '../TabBar.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

/** 各タブは幅 100px で左から並ぶ (a: 0–100, b: 100–200, c: 200–300)。happy-dom はレイアウトしないので当てる */
const TAB_WIDTH = 100;

const tabs = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('#tabbar .editor-tab')];
const tabEl = (id: string): HTMLElement => tabs().find((el) => el.dataset.id === id)!;
const order = (): string[] => tabs().map((el) => el.dataset.id!);
const placeholder = (): Element | null => document.querySelector('#tabbar .editor-tab-placeholder');

function mouse(target: EventTarget, type: string, clientX: number, button = 0): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 10, button }));
}

/** タブ id の要素を startX で押し、xs を順に動かして最後の位置で離す */
function drag(id: string, startX: number, ...xs: number[]): void {
  mouse(tabEl(id), 'mousedown', startX);
  for (const x of xs) mouse(document, 'mousemove', x);
  mouse(document, 'mouseup', xs.at(-1) ?? startX);
}

function setup() {
  const onTabSelect = vi.fn();
  const onTabClose = vi.fn();
  const bar = new TabBar({ onTabSelect, onTabClose });
  for (const id of ['a', 'b', 'c']) bar.addTab({ id, filename: `${id}_proof.json`, status: 'success' });
  return { bar, onTabSelect, onTabClose };
}

beforeEach(() => {
  mountVerifyIndexHtml();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const left = Math.max(order().indexOf(this.dataset.id ?? ''), 0) * TAB_WIDTH;
    return { left, top: 0, width: TAB_WIDTH, height: 30, right: left + TAB_WIDTH, bottom: 30 } as DOMRect;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  document.body.className = '';
});

describe('TabBar mouse interaction', () => {
  it('selects the clicked tab, also when the pointer moves less than the drag threshold', () => {
    const { bar, onTabSelect } = setup();
    drag('b', 150, 153, 154);
    expect(onTabSelect.mock.calls).toEqual([['b']]);
    expect(bar.getActiveTabId()).toBe('b');
    expect(order()).toEqual(['a', 'b', 'c']);
  });

  it('neither selects nor drags a tab from its close button', () => {
    const { onTabSelect } = setup();
    mouse(tabEl('b').querySelector('.tab-close-btn')!, 'mousedown', 190);
    mouse(document, 'mousemove', 10);
    mouse(document, 'mouseup', 10);
    expect(onTabSelect).not.toHaveBeenCalled();
    expect(order()).toEqual(['a', 'b', 'c']);
  });

  it.each([
    ['to the end', 'a', 50, 280, ['b', 'c', 'a']],
    ['to the front', 'c', 250, 10, ['c', 'a', 'b']],
    ['one step to the right', 'a', 50, 160, ['b', 'a', 'c']],
    ['back to its own place', 'b', 150, 160, ['a', 'b', 'c']],
  ] as const)('moves a dragged tab %s without selecting it', (_name, id, from, to, expected) => {
    const { onTabSelect } = setup();
    drag(id, from, 120, to);
    expect(order()).toEqual([...expected]);
    expect(onTabSelect).not.toHaveBeenCalled();
  });

  it('shows a ghost with the filename and a separator at the drop position only while dragging', () => {
    setup();
    mouse(tabEl('a'), 'mousedown', 50);
    mouse(document, 'mousemove', 160);
    const ghost = document.querySelector<HTMLElement>('.editor-tab-ghost')!;
    expect([...ghost.children].map((el) => el.className)).toEqual(['tab-icon', 'tab-filename']);
    expect(ghost.textContent).toBe('a_proof.json');
    expect(ghost.style.left).toBe('110px');
    expect(tabEl('a').classList.contains('dragging')).toBe(true);
    expect(document.body.classList.contains('tab-dragging')).toBe(true);
    expect(placeholder()?.nextElementSibling).toBe(tabEl('c'));

    mouse(document, 'mousemove', 290);
    expect(placeholder()).toBe(document.getElementById('tabbar')!.lastElementChild);

    mouse(document, 'mouseup', 290);
    expect(document.querySelector('.editor-tab-ghost')).toBeNull();
    expect(placeholder()).toBeNull();
    expect(document.body.classList.contains('tab-dragging')).toBe(false);
  });
});
