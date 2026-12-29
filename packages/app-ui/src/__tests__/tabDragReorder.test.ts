// @vitest-environment happy-dom
/**
 * タブのドラッグでの並べ替え (#1339)。落とした位置から並べ替えの番号を決めること、押しただけ・閾値未満の動きをクリックとして
 * 伝えること、途中でやめても何も残さないことを見る。各アプリのタブ列とのつながりは editor の `TabUIController.interaction.test.ts`
 * と検証 Web の `tabBarInteraction.test.ts` が見る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TabDragReorder, type TabDragReorderOptions } from '../tabDragReorder.js';

/** 各タブは幅 100px で左から並ぶ (a: 0–100, b: 100–200, c: 200–300)。happy-dom はレイアウトしないので当てる */
const TAB_WIDTH = 100;

let container: HTMLElement;
const tabs = (): HTMLElement[] => [...container.querySelectorAll<HTMLElement>('.t')];
const tabEl = (id: string): HTMLElement => tabs().find((el) => el.dataset.key === id)!;
const separator = (): Element | null => container.querySelector('.sep');

function mouse(target: EventTarget, type: string, clientX: number, button = 0): void {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY: 10, button }));
}

function setup(overrides: Partial<TabDragReorderOptions> = {}) {
  const ids = ['a', 'b', 'c'];
  const calls: string[] = [];
  const reorder = vi.fn();
  const drag = new TabDragReorder({
    container,
    tabSelector: '.t',
    tabIdOf: (el) => el.dataset.key,
    ignoreSelector: '.x',
    ghost: { className: 'ghost', parts: ['.name', '.icon', '.absent'] },
    placeholderClassName: 'sep',
    order: () => ids,
    reorder,
    onClick: (id) => calls.push(`click ${id}`),
    render: () => calls.push('render'),
    ...overrides,
  });
  for (const id of ids) {
    const el = document.createElement('div');
    el.className = 't';
    el.dataset.key = id;
    el.innerHTML = `<i class="icon"></i><span class="name">${id}</span><button class="x"></button>`;
    container.append(el);
    drag.attach(el, id);
  }
  return { drag, calls, reorder };
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const left = Math.max(tabs().indexOf(this), 0) * TAB_WIDTH;
    return { left, top: 0, width: TAB_WIDTH } as DOMRect;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  document.body.className = '';
});

describe('TabDragReorder', () => {
  it.each([
    ['past the last midpoint', 'a', 50, 260, [0, 2]],
    ['before the first midpoint', 'c', 250, 40, [2, 0]],
    ['between the next two tabs', 'a', 50, 160, [0, 1]],
    ['between the previous two tabs', 'c', 250, 140, [2, 1]],
  ] as const)('reports the index after the move when dropped %s', (_name, id, from, to, expected) => {
    const { reorder, calls } = setup();
    mouse(tabEl(id), 'mousedown', from);
    mouse(document, 'mousemove', to);
    mouse(document, 'mouseup', to);
    expect(reorder.mock.calls).toEqual([expected]);
    expect(calls).toEqual(['render']);
  });

  it('does not reorder when dropped back at the original place', () => {
    const { reorder, calls } = setup();
    mouse(tabEl('b'), 'mousedown', 150);
    mouse(document, 'mousemove', 240);
    mouse(document, 'mouseup', 160);
    expect(reorder).not.toHaveBeenCalled();
    expect(calls).toEqual(['render']);
  });

  it('reports a press that moves less than 5px as a click, after rendering', () => {
    const { reorder, calls } = setup();
    mouse(tabEl('b'), 'mousedown', 150);
    mouse(document, 'mousemove', 154);
    expect(document.querySelector('.ghost')).toBeNull();
    mouse(document, 'mouseup', 154);
    expect(calls).toEqual(['render', 'click b']);
    expect(reorder).not.toHaveBeenCalled();
  });

  it('ignores a press on an ignored part, a press with another button and a tab that is not in the order', () => {
    const { drag, calls } = setup();
    const stranger = document.createElement('div');
    container.append(stranger);
    drag.attach(stranger, 'unknown');
    mouse(tabEl('a').querySelector('.x')!, 'mousedown', 50);
    mouse(document, 'mouseup', 50);
    mouse(tabEl('a'), 'mousedown', 50, 2);
    mouse(document, 'mouseup', 50, 2);
    mouse(stranger, 'mousedown', 350);
    mouse(document, 'mouseup', 350);
    expect(calls).toEqual([]);
  });

  it('copies the listed parts of the tab into a ghost that follows the pointer', () => {
    setup();
    mouse(tabEl('b'), 'mousedown', 130);
    mouse(document, 'mousemove', 200);
    const ghost = document.querySelector<HTMLElement>('body > .ghost')!;
    expect([...ghost.children].map((el) => el.className)).toEqual(['name', 'icon']);
    expect([ghost.style.left, ghost.style.top]).toEqual(['170px', '0px']);
  });

  it('puts the separator before the tab that would follow, and before the trailing element at the end', () => {
    setup({ trailingSelector: '.add' });
    container.insertAdjacentHTML('beforeend', '<button class="add"></button>');
    mouse(tabEl('a'), 'mousedown', 50);
    mouse(document, 'mousemove', 160);
    expect(separator()?.nextElementSibling).toBe(tabEl('c'));
    mouse(document, 'mousemove', 290);
    expect(separator()?.nextElementSibling?.className).toBe('add');
  });

  it('puts the separator last when nothing follows the tabs', () => {
    setup();
    mouse(tabEl('a'), 'mousedown', 50);
    mouse(document, 'mousemove', 290);
    expect(container.lastElementChild).toBe(separator());
  });

  it('removes every trace of the drag and stops following the pointer when cancelled', () => {
    const { drag, reorder, calls } = setup();
    mouse(tabEl('a'), 'mousedown', 50);
    mouse(document, 'mousemove', 160);
    expect(tabEl('a').classList.contains('dragging')).toBe(true);
    expect(document.body.classList.contains('tab-dragging')).toBe(true);

    drag.cancel();
    mouse(document, 'mousemove', 260);
    mouse(document, 'mouseup', 260);
    expect(document.querySelector('.ghost, .sep, .dragging, .tab-dragging')).toBeNull();
    expect(reorder).not.toHaveBeenCalled();
    expect(calls).toEqual(['render']);
  });

  it('leaves no document listener behind after a click and a drop', () => {
    setup();
    const add = vi.spyOn(document, 'addEventListener');
    const remove = vi.spyOn(document, 'removeEventListener');
    for (const to of [50, 260]) {
      mouse(tabEl('a'), 'mousedown', 50);
      mouse(document, 'mousemove', to);
      mouse(document, 'mouseup', to);
    }
    const listeners = (spy: typeof add) => spy.mock.calls.map(([type, listener]) => [type, listener]);
    expect(listeners(add)).toHaveLength(4);
    expect(listeners(remove)).toEqual(listeners(add));
  });

  describe('with another row of tabs', () => {
    let other: HTMLElement;
    /** もう 1 つの列は y が 100–130、タブは幅 100px の x・y・z */
    const y = 110;
    const at = (type: string, clientX: number, clientY: number): void => {
      document.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX, clientY }));
    };

    beforeEach(() => {
      other = document.createElement('div');
      for (const key of ['x', 'y']) {
        const el = document.createElement('div');
        el.className = 't';
        el.dataset.key = key;
        other.append(el);
      }
      document.body.append(other);
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        if (this === other) return { left: 0, right: 300, top: 100, bottom: 130 } as DOMRect;
        const left = [...this.parentElement!.querySelectorAll('.t')].indexOf(this) * TAB_WIDTH;
        return { left, top: 0, width: TAB_WIDTH } as DOMRect;
      });
    });

    it.each([
      ['between its tabs', 120, 'y'],
      ['after its last tab', 280, null],
    ])('reports the tab that follows when dropped %s', (_name, x, before) => {
      const onDrop = vi.fn();
      const { reorder } = setup({ other: { container: () => other, onDrop } });
      mouse(tabEl('b'), 'mousedown', 150);
      at('mousemove', x, y);
      expect(other.querySelector('.sep')?.nextElementSibling?.getAttribute('data-key') ?? null).toBe(before);
      at('mouseup', x, y);
      expect([onDrop.mock.calls, reorder.mock.calls, document.querySelector('.sep')]).toEqual([
        [['b', before]],
        [],
        null,
      ]);
    });

    it('reorders its own tabs when dropped outside the other row, or while there is no other row', () => {
      const onDrop = vi.fn();
      const row = { current: other as HTMLElement | null };
      const { reorder } = setup({ other: { container: () => row.current, onDrop } });
      for (const [current, clientY] of [
        [other, 10],
        [null, y],
      ] as const) {
        row.current = current;
        mouse(tabEl('a'), 'mousedown', 50);
        at('mousemove', 260, clientY);
        at('mouseup', 260, clientY);
      }
      expect([onDrop.mock.calls, reorder.mock.calls]).toEqual([
        [],
        [
          [0, 2],
          [0, 2],
        ],
      ]);
    });
  });
});
