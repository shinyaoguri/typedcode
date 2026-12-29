// @vitest-environment happy-dom
/** ファイルの一覧の部品 (#1394): 階層の示し方・キー操作・描き直しの前後のフォーカス */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileTree, type FileTreeNode } from '../fileTree.js';

const icon = { className: 'codicon codicon-file' };
const file = (id: string, extra: Partial<FileTreeNode> = {}): FileTreeNode => ({ id, label: id, icon, ...extra });
const folder = (id: string, children: FileTreeNode[]): FileTreeNode => ({ id, label: id, icon, children });

const TREE = [file('a.c', { selected: true }), folder('output', [file('r.txt'), file('s.txt')]), file('z.c')];

let onSelect: ReturnType<typeof vi.fn<(id: string) => void>>;
let tree: FileTree;

const rows = () => [...document.querySelectorAll<HTMLElement>('[role="treeitem"]')];
const labels = () => rows().map((row) => row.textContent);
const row = (label: string) => rows().find((el) => el.textContent === label)!;
const focused = () => document.activeElement?.textContent;
const press = (key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  document.activeElement!.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  document.body.innerHTML = '<div id="tree"></div><button id="outside"></button>';
  onSelect = vi.fn<(id: string) => void>();
  tree = new FileTree({ container: document.getElementById('tree')!, label: 'Files', onSelect });
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('FileTree', () => {
  it('describes the hierarchy, the position and the selection of every visible row to assistive technology', () => {
    tree.render(TREE);
    const describeRow = (el: HTMLElement) =>
      ['level', 'posinset', 'setsize', 'selected', 'expanded'].map((name) => el.getAttribute(`aria-${name}`));
    expect(document.getElementById('tree')!.getAttribute('role')).toBe('tree');
    expect(Object.fromEntries(rows().map((el) => [el.textContent, describeRow(el)]))).toEqual({
      'a.c': ['1', '1', '3', 'true', null],
      output: ['1', '2', '3', null, 'true'],
      'r.txt': ['2', '1', '2', 'false', null],
      's.txt': ['2', '2', '2', 'false', null],
      'z.c': ['1', '3', '3', 'false', null],
    });
  });

  it('shows names as plain text and never as markup', () => {
    const name = '<img src=x onerror=alert(1)>.c';
    tree.render([file(name, { title: name })]);
    expect(labels()).toEqual([name]);
    expect(document.querySelector('#tree img')).toBeNull();
  });

  it('a folder that starts collapsed hides its children until the user opens it, and then stays open', () => {
    const closed = (label: string): FileTreeNode[] => [
      { ...folder('output', [file('r.txt')]), startsCollapsed: true },
      file(label),
    ];
    tree.render(closed('a.c'));
    const before = labels();
    row('output').click();
    tree.render(closed('b.c'));
    expect([before, labels()]).toEqual([
      ['output', 'a.c'],
      ['output', 'r.txt', 'b.c'],
    ]);
  });

  it('keeps the same elements when nothing changed, so that a dialog can return the focus to the button that opened it', () => {
    tree.render(TREE);
    const before = rows();
    tree.render(structuredClone(TREE));
    expect(rows()).toEqual(before);
    expect(before.every((el) => el.isConnected)).toBe(true);
  });

  it('puts the data-* of a node on its row', () => {
    tree.render([file('a.c', { dataset: { explorerItem: 'source', tabId: 't1' } })]);
    expect({ ...row('a.c').dataset }).toEqual({ explorerItem: 'source', tabId: 't1' });
  });

  it('selects a file on click and only toggles a folder', () => {
    tree.render(TREE);
    row('r.txt').click();
    expect(onSelect.mock.calls).toEqual([['r.txt']]);
    row('output').click();
    expect(labels()).toEqual(['a.c', 'output', 'z.c']);
    row('output').click();
    expect(labels()).toEqual(['a.c', 'output', 'r.txt', 's.txt', 'z.c']);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it('moves with the arrow keys, Home and End, and stays in place at both ends', () => {
    tree.render(TREE);
    row('a.c').focus();
    const visited = ['ArrowUp', 'ArrowDown', 'ArrowDown', 'End', 'ArrowDown', 'Home'].map((key) => {
      press(key);
      return focused();
    });
    expect(visited).toEqual(['a.c', 'output', 'r.txt', 'z.c', 'z.c', 'a.c']);
  });

  it('opens and closes folders and moves between parent and child with the left and right arrows', () => {
    tree.render(TREE);
    row('s.txt').focus();
    press('ArrowLeft');
    expect(focused()).toBe('output');
    press('ArrowLeft');
    expect([focused(), labels()]).toEqual(['output', ['a.c', 'output', 'z.c']]);
    press('ArrowRight');
    expect([focused(), rows().length]).toEqual(['output', 5]);
    press('ArrowRight');
    expect(focused()).toBe('r.txt');
  });

  it.each(['Enter', ' '])('selects the focused file with the key "%s"', (key) => {
    tree.render(TREE);
    row('z.c').focus();
    expect(press(key).defaultPrevented).toBe(true);
    expect(onSelect.mock.calls).toEqual([['z.c']]);
  });

  it('leaves keys pressed with a modifier to the application', () => {
    tree.render(TREE);
    row('z.c').focus();
    expect(press('Enter', { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('is a single tab stop, which is the selected file until the user moves inside the list', () => {
    const tabStops = () =>
      rows()
        .filter((el) => el.tabIndex === 0)
        .map((el) => el.textContent);
    tree.render(TREE);
    expect(tabStops()).toEqual(['a.c']);
    tree.render([file('a.c'), file('z.c', { selected: true })]);
    expect(tabStops()).toEqual(['z.c']);
    row('a.c').focus();
    expect(tabStops()).toEqual(['a.c']);
  });

  it('keeps the focus on the same item when the list is drawn again, or moves it to the item now at that position', () => {
    tree.render(TREE);
    row('z.c').focus();
    tree.render([file('new.c'), ...TREE]);
    expect(focused()).toBe('z.c');
    tree.render([file('new.c'), file('a.c', { selected: true })]);
    expect(focused()).toBe('a.c');
  });

  it('does not take the focus when it is outside the list', () => {
    tree.render(TREE);
    document.getElementById('outside')!.focus();
    tree.render([file('b.c', { selected: true })]);
    expect(document.activeElement?.id).toBe('outside');
  });

  it('remembers which folders are closed when the list is drawn again', () => {
    tree.render(TREE);
    row('output').click();
    tree.render([...TREE]);
    expect(labels()).toEqual(['a.c', 'output', 'z.c']);
  });

  describe('with action buttons and descriptions', () => {
    const remove = { id: 'remove', label: 'Remove', icon: 'codicon codicon-close' };
    const input = (id: string) => file(id, { description: '3 B', actions: [remove] });
    const onAction = vi.fn<(id: string, action: string) => void>();
    const buttons = () => [...document.querySelectorAll<HTMLButtonElement>('[data-action="remove"]')];

    beforeEach(() => {
      onAction.mockReset();
      document.body.innerHTML = '<div id="tree"></div>';
      tree = new FileTree({ container: document.getElementById('tree')!, label: 'Files', onSelect, onAction });
      tree.render([input('a'), input('b'), input('c')]);
    });

    it('names the row by its label and description, and reports the button without choosing the row', () => {
      expect(rows().map((el) => el.getAttribute('aria-label'))).toEqual(['a 3 B', 'b 3 B', 'c 3 B']);
      buttons()[1]!.click();
      expect([onAction.mock.calls, onSelect.mock.calls]).toEqual([[['b', 'remove']], []]);
    });

    it('lets Tab reach only the buttons of the current row, and leaves their keys to them', () => {
      rows()[1]!.focus();
      expect(buttons().map(({ tabIndex }) => tabIndex)).toEqual([-1, 0, -1]);
      buttons()[1]!.focus();
      expect(press('Enter').defaultPrevented).toBe(false);
      expect(onSelect).not.toHaveBeenCalled();
    });

    it('keeps the focus on the same kind of button after its row is gone, and on the row when there is none', () => {
      buttons()[1]!.focus();
      tree.render([input('a'), input('c')]);
      expect(document.activeElement).toBe(buttons()[1]);
      tree.render([input('a')]);
      expect(document.activeElement).toBe(buttons()[0]);
      tree.render([file('z')]);
      expect(document.activeElement).toBe(rows()[0]);
    });
  });
});

/** 作問画面のエクスプローラーのために足した動き (#1509) */
describe('FileTree entries that open and also have children', () => {
  const NESTED = [
    { ...folder('src', [{ ...folder('app', [file('main.c')]), opens: true }, file('api.c')]) },
    file('apple.c'),
  ];

  it('opens with a click, and folds with its chevron or the left arrow', () => {
    tree.render(NESTED);
    row('app').click();
    expect(onSelect).toHaveBeenCalledExactlyOnceWith('app');
    expect(labels()).toContain('main.c');
    row('app').querySelector<HTMLElement>('.file-tree-chevron')!.click();
    expect(labels()).not.toContain('main.c');
    row('app').focus();
    press('ArrowRight');
    expect(labels()).toContain('main.c');
    press('ArrowLeft');
    expect(labels()).not.toContain('main.c');
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it('moves to the row that starts with the typed letters', () => {
    vi.useFakeTimers();
    tree.render(NESTED);
    row('src').focus();
    const type = (...keys: string[]) => {
      for (const key of keys) press(key);
      return focused();
    };
    expect(type('a')).toBe('app');
    expect(type('p', 'i')).toBe('api.c');
    vi.advanceTimersByTime(1000);
    expect([type('a'), type('a'), type('A')]).toEqual(['apple.c', 'app', 'api.c']);
    vi.advanceTimersByTime(1000);
    expect(type('?')).toBe('api.c');
    expect(press('a', { ctrlKey: true }).defaultPrevented).toBe(false);
    vi.useRealTimers();
  });

  it('reveal opens the folders above a hidden row, and collapseAll closes everything', () => {
    tree.render(NESTED);
    tree.collapseAll();
    expect(labels()).toEqual(['src', 'apple.c']);
    tree.reveal('main.c');
    expect(labels()).toEqual(['src', 'app', 'main.c', 'api.c', 'apple.c']);
    tree.reveal('no such row');
    expect(tree.idAt(row('main.c').firstElementChild)).toBe('main.c');
  });

  it('keeps the element of a row that did not change while the others are redrawn', () => {
    tree.render(NESTED);
    const [kept, changed] = [row('main.c'), row('apple.c')];
    tree.render([NESTED[0]!, file('apple.c', { description: 'new' })]);
    expect(kept.isConnected).toBe(true);
    expect(changed.isConnected).toBe(false);
  });
});

it('marks the highlighted part of a name and keeps the rest as text (#1512)', () => {
  tree.render([file('a', { label: 'x <b>y</b>', highlight: [2, 5] })]);
  expect(document.querySelector('mark')?.textContent).toBe('<b>');
  expect(labels()).toEqual(['x <b>y</b>']);
});

describe('FileTree with several rows picked', () => {
  const click = (label: string, init: MouseEventInit = {}) =>
    row(label).dispatchEvent(new MouseEvent('click', { bubbles: true, ...init }));
  const picked = () => rows().flatMap((el) => (el.getAttribute('aria-selected') === 'true' ? [el.textContent] : []));
  const NAMES = ['a', 'b', 'c', 'd'];
  const mount = (nodes = NAMES.map((id) => file(id))) => {
    document.body.innerHTML = '<div id="tree"></div>';
    tree = new FileTree({ container: document.getElementById('tree')!, label: 'Files', onSelect, multiple: true });
    tree.render(nodes);
  };

  it('adds and removes rows with Ctrl or Cmd, starting from the opened one, and opens none of them', () => {
    mount(NAMES.map((id) => file(id, { selected: id === 'a' })));
    expect(document.getElementById('tree')!.getAttribute('aria-multiselectable')).toBe('true');
    click('d', { ctrlKey: true });
    click('c', { metaKey: true });
    expect(picked()).toEqual(['a', 'c', 'd']);
    click('d', { ctrlKey: true });
    expect([picked(), tree.selectionAt('c'), tree.selectionAt('d')]).toEqual([['a', 'c'], ['a', 'c'], ['d']]);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('picks a range from the last clicked row, and a plain click ends it', () => {
    mount();
    click('c');
    click('a', { shiftKey: true });
    expect(picked()).toEqual(['a', 'b', 'c']);
    click('d', { shiftKey: true });
    expect(picked()).toEqual(['c', 'd']);
    click('b');
    expect([picked(), onSelect.mock.calls]).toEqual([[], [['c'], ['b']]]);
  });

  it('extends and shrinks the range with Shift and the arrows, and ends it with Escape', () => {
    mount();
    row('b').focus();
    press('ArrowDown', { shiftKey: true });
    press('ArrowDown', { shiftKey: true });
    expect([picked(), focused()]).toEqual([['b', 'c', 'd'], 'd']);
    press('ArrowUp', { shiftKey: true });
    expect(picked()).toEqual(['b', 'c']);
    expect([press('Escape').defaultPrevented, picked()]).toEqual([true, []]);
    expect(press('Escape').defaultPrevented).toBe(false);
  });

  it('drops the rows that are no longer shown, and all of them when another item is opened', () => {
    mount([folder('f', [file('x')]), file('y'), file('z')]);
    click('x', { ctrlKey: true });
    click('y', { ctrlKey: true });
    tree.setExpanded('f', false);
    expect(tree.selectionAt('y')).toEqual(['y']);
    tree.render([file('y'), file('z', { selected: true })]);
    expect(picked()).toEqual(['z']);
  });

  it('leaves the modifiers alone unless it is asked to pick several', () => {
    tree.render(TREE);
    click('z.c', { ctrlKey: true });
    expect(onSelect).toHaveBeenCalledWith('z.c');
    expect(document.getElementById('tree')!.hasAttribute('aria-multiselectable')).toBe(false);
  });
});
