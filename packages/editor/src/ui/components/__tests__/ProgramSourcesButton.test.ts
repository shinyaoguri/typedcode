// @vitest-environment happy-dom
/**
 * ターミナルの見出しの「ソース」ボタンとダイアログ (#713) のテスト。
 *
 * 状態契約 (`#program-sources-btn` の `data-program-sources-count` / `data-program-sources-supported`、
 * `[data-dialog="program-sources"]` の候補・保存・理由) を、ストア (localStorage) を本物のまま確かめる。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStorageNamespace } from '../../../core/storageKeys.js';
import { MAX_PROGRAM_SOURCE_TABS, ProgramSourcesStore } from '../../../services/ProgramSourcesStore.js';
import { ProgramSourcesButton, type ProgramSourcesTab } from '../ProgramSourcesButton.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(tabs: ProgramSourcesTab[], activeId: string | null) {
  document.body.innerHTML = '<button id="program-sources-btn" hidden><span data-role="count">0</span></button>';
  const button = document.getElementById('program-sources-btn') as HTMLButtonElement;
  const state = { tabs, activeId };
  const control = new ProgramSourcesButton(button, {
    getActiveTab: () => state.tabs.find((tab) => tab.id === state.activeId) ?? null,
    getAllTabs: () => state.tabs,
  });
  return {
    button,
    control,
    /** タブの一覧かアクティブなタブを変えて、main.ts と同じく refresh する */
    update: (next: Partial<typeof state>) => {
      Object.assign(state, next);
      control.refresh();
    },
  };
}

const c = (id: string, filename: string): ProgramSourcesTab => ({ id, filename, language: 'c' });
const main = c('main', 'main.c');
const addC = c('add-c', 'add.c');
const addH = c('add-h', 'add.h');
const python = { id: 'py', filename: 'script', language: 'python' };

const overlay = () => document.querySelector<HTMLElement>('[data-dialog="program-sources"]:not(.hidden)');
const boxes = () =>
  Array.from(overlay()?.querySelectorAll<HTMLInputElement>('input[type="checkbox"][data-tab-id]') ?? []);
const click = (name: string) => overlay()?.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)?.click();
const error = () => overlay()?.querySelector<HTMLElement>('[data-role="error"]');

describe('ProgramSourcesButton (#713)', () => {
  beforeEach(() => {
    setStorageNamespace('');
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    localStorage.clear();
  });

  it('shows itself when created (main.ts creates it only in casual)', () => {
    const { button } = setup([main], 'main');
    expect(button.hidden).toBe(false);
  });

  it('counts the selected tabs of the active tab that are open and C, and follows tab switches', () => {
    ProgramSourcesStore.set('main', ['add-c', 'add-h', 'closed', 'py']);
    const { button, update } = setup([main, addC, addH, python], 'main');

    expect(button.dataset.programSourcesCount).toBe('2');
    expect(button.querySelector('[data-role="count"]')?.textContent).toBe('2');
    update({ activeId: 'add-c' });
    expect(button.dataset.programSourcesCount).toBe('0');
  });

  it('drops a selected tab from the count when it is closed or its language is no longer C', () => {
    ProgramSourcesStore.set('main', ['add-c', 'add-h']);
    const { button, update } = setup([main, addC, addH], 'main');

    update({ tabs: [main, addH] });
    expect(button.dataset.programSourcesCount).toBe('1');
    update({ tabs: [main, { ...addH, language: 'cpp' }] });
    expect(button.dataset.programSourcesCount).toBe('0');
  });

  it('is enabled only for a C tab that is not a header, with a different reason for a header', () => {
    const { button, update } = setup([main, addH, python], 'main');
    expect([button.disabled, button.dataset.programSourcesSupported]).toEqual([false, 'true']);
    const supportedTitle = button.title;

    update({ activeId: 'add-h' });
    expect([button.disabled, button.dataset.programSourcesSupported]).toEqual([true, 'false']);
    const headerTitle = button.title;

    update({ activeId: 'py' });
    expect([button.disabled, button.dataset.programSourcesSupported]).toEqual([true, 'false']);
    expect(new Set([supportedTitle, headerTitle, button.title]).size).toBe(3);
  });

  it('counts nothing for a header or a tab of another language, as their runs ignore what is still selected for them', () => {
    ProgramSourcesStore.set('main', ['add-c']);
    const { button, update } = setup([main, addC], 'main');
    expect(button.dataset.programSourcesCount).toBe('1');

    update({ tabs: [{ ...main, filename: 'main.h' }, addC] });
    expect([button.dataset.programSourcesCount, button.querySelector('[data-role="count"]')?.textContent]).toEqual([
      '0',
      '0',
    ]);
    update({ tabs: [{ ...main, language: 'cpp' }, addC] });
    expect(button.dataset.programSourcesCount).toBe('0');
    // 選択は消していないので、.c に戻せばまた数える
    update({ tabs: [main, addC] });
    expect(button.dataset.programSourcesCount).toBe('1');
  });

  it('is disabled with no count when there is no tab', () => {
    ProgramSourcesStore.set('main', ['add-c']);
    const { button } = setup([], null);
    expect([button.disabled, button.dataset.programSourcesSupported, button.dataset.programSourcesCount]).toEqual([
      true,
      'false',
      '0',
    ]);
  });

  it('lists the other C tabs in tab order, with the saved ones checked', () => {
    ProgramSourcesStore.set('main', ['add-h']);
    const { control } = setup([addH, main, python, addC], 'main');

    void control.open();
    expect(overlay()?.dataset.entryTabId).toBe('main');
    expect(boxes().map((box) => [box.dataset.tabId, box.checked])).toEqual([
      ['add-h', true],
      ['add-c', false],
    ]);
    expect(boxes().map((box) => box.closest('label')?.textContent)).toEqual(['add.h', 'add.c']);
    expect(overlay()?.querySelector<HTMLElement>('[data-role="no-candidates"]')?.hidden).toBe(true);
    click('cancel');
  });

  it('saves the checked tabs for the entry tab and updates the count', async () => {
    const { button, control } = setup([main, addC, addH], 'main');

    const opened = control.open();
    for (const box of boxes()) box.checked = true;
    click('save');
    await flush();
    await opened;

    expect(ProgramSourcesStore.get('main')).toEqual(['add-c', 'add-h']);
    expect(button.dataset.programSourcesCount).toBe('2');
  });

  it('leaves the saved tabs untouched on cancel', async () => {
    ProgramSourcesStore.set('main', ['add-c']);
    const { control } = setup([main, addC, addH], 'main');

    const opened = control.open();
    for (const box of boxes()) box.checked = !box.checked;
    click('cancel');
    await opened;

    expect(ProgramSourcesStore.get('main')).toEqual(['add-c']);
  });

  it('tells how to make a candidate when there is no other C tab', () => {
    const { control } = setup([main, python], 'main');

    void control.open();
    expect(boxes()).toEqual([]);
    const hint = overlay()?.querySelector<HTMLElement>('[data-role="no-candidates"]');
    expect(hint?.hidden).toBe(false);
    expect(hint?.textContent).toContain('add.c');
    click('cancel');
  });

  it('keeps the dialog open and says the storage failed when the selection cannot be written', async () => {
    ProgramSourcesStore.set('main', ['add-c']);
    const { button, control } = setup([main, addC, addH], 'main');
    // 読めるが書けない localStorage (happy-dom の localStorage は Storage.prototype の spy では差し替わらない)
    const real = localStorage;
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => real.getItem(key),
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
      removeItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
    });

    void control.open();
    for (const box of boxes()) box.checked = true;
    click('save');
    await flush();

    expect(overlay()).not.toBeNull();
    expect([error()?.hidden, error()?.dataset.reason]).toEqual([false, 'storage']);
    expect(error()?.textContent).not.toBe('');
    expect(button.dataset.programSourcesCount).toBe('1');
    click('cancel');
  });

  it('keeps the dialog open and says why when more tabs than the limit are checked', async () => {
    const many = Array.from({ length: MAX_PROGRAM_SOURCE_TABS + 1 }, (_, i) => c(`t${i}`, `f${i}.c`));
    const { control } = setup([main, ...many], 'main');

    void control.open();
    for (const box of boxes()) box.checked = true;
    click('save');
    await flush();

    expect(overlay()).not.toBeNull();
    expect(error()?.dataset.reason).toBe('tooMany');
    expect(ProgramSourcesStore.get('main')).toEqual([]);
    // 選び直すと理由は消える
    boxes()[0]!.dispatchEvent(new Event('change'));
    expect([error()?.hidden, error()?.dataset.reason]).toEqual([true, undefined]);
    click('cancel');
  });

  it('does not open the dialog for a header tab or a tab of another language', async () => {
    for (const active of ['add-h', 'py']) {
      const { control } = setup([main, addH, python], active);
      await control.open();
      expect(document.querySelector('[data-dialog="program-sources"]')).toBeNull();
    }
  });
});
