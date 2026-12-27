// @vitest-environment happy-dom
/** 行の中での名前の変更 (`inlineEdit.ts`。#1508) を、決める・やめる・決められないときの動き */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { stemEnd } from '../FileCommands.js';
import { startInlineCreate, startInlineEdit } from '../inlineEdit.js';

vi.mock('monaco-editor', () => ({}));

const commit = vi.fn(async (value: string): Promise<string | null> => (value === 'bad' ? 'not allowed' : null));
const onEnd = vi.fn();
let item: HTMLButtonElement;
let input: HTMLInputElement;

const press = (key: string, init: KeyboardEventInit = {}): boolean =>
  input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }));
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  item = document.createElement('button');
  item.innerHTML = '<i></i>old';
  document.body.replaceChildren(item);
  startInlineEdit(item, { kind: 'file', label: 'name', initial: 'old.md', selectionEnd: 3, commit, onEnd });
  input = document.querySelector<HTMLInputElement>('[data-inline-edit="file"]')!;
});

describe('startInlineEdit', () => {
  it('selects the name without its extension', () => {
    expect([input.selectionStart, input.selectionEnd, item.hidden]).toEqual([0, 3, true]);
  });

  it('commits with Enter and puts the row back', async () => {
    input.value = 'new.md';
    press('Enter');
    await settle();
    expect(commit).toHaveBeenCalledWith('new.md');
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(true);
    expect([item.hidden, input.isConnected]).toEqual([false, false]);
  });

  it('does not commit with the Enter that ends a conversion', async () => {
    input.value = '本文';
    press('Enter', { isComposing: true });
    await settle();
    expect(commit).not.toHaveBeenCalled();
    expect(input.isConnected).toBe(true);
  });

  it.each([
    ['Escape', 'new.md'],
    ['Enter', 'old.md'],
  ])('ends without committing on %s with %j', async (key, value) => {
    input.value = value;
    press(key);
    await settle();
    expect(commit).not.toHaveBeenCalled();
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('keeps the input and shows the reason when the name is refused', async () => {
    input.value = 'bad';
    press('Enter');
    await settle();
    const error = document.querySelector<HTMLElement>('[data-inline-error]')!;
    expect([input.value, input.readOnly, error.hidden, error.textContent]).toEqual([
      'bad',
      false,
      false,
      'not allowed',
    ]);
    input.dispatchEvent(new Event('input'));
    expect(error.hidden).toBe(true);
  });

  it('commits when the focus leaves, and gives up a refused name', async () => {
    input.value = 'bad';
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(onEnd).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('keeps editing when only the window loses focus', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    input.value = 'new.md';
    input.dispatchEvent(new Event('blur'));
    await settle();
    expect(commit).not.toHaveBeenCalled();
  });
});

describe('stemEnd', () => {
  it.each([
    ['最大値.problem.yaml', 3],
    ['中間.exam.yaml', 2],
    ['a.cases.yaml', 1],
    ['解答.tar.gz', 6],
    ['README', 6],
  ])('%s → %i', (name, end) => {
    expect(stemEnd(name)).toBe(end);
  });
});

describe('startInlineCreate', () => {
  it('opens the input inside the folder, one level deeper, and leaves nothing behind when it ends', () => {
    item.setAttribute('aria-level', '2');
    press('Escape');
    const list = document.createElement('div');
    list.append(item);
    document.body.replaceChildren(list);
    startInlineCreate(list, item, { kind: 'new-file', label: 'name', initial: '', commit, onEnd });
    input = document.querySelector<HTMLInputElement>('[data-inline-edit="new-file"]')!;
    const place = input.parentElement!;
    expect([place.previousElementSibling, place.style.getPropertyValue('--file-tree-level')]).toEqual([item, '3']);
    press('Enter');
    expect(commit).not.toHaveBeenCalled();
    expect([...list.children]).toEqual([item]);
  });
});
