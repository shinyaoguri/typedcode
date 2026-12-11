// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setStorageNamespace } from '../../../core/storageKeys.js';
import { MAX_RUN_ARGS } from '../../../execution/runArgs.js';
import { RunArgsStore } from '../../../services/RunArgsStore.js';
import { RunArgsButton, type RunArgsTab } from '../RunArgsButton.js';

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(initial: RunArgsTab | null) {
  document.body.innerHTML = '<button id="run-args-btn"><span data-role="count">0</span></button>';
  const button = document.getElementById('run-args-btn') as HTMLButtonElement;
  let active = initial;
  const control = new RunArgsButton(button, { getActiveTab: () => active });
  return {
    button,
    control,
    switchTo: (tab: RunArgsTab | null) => {
      active = tab;
      control.refresh();
    },
  };
}

const overlay = () => document.querySelector<HTMLElement>('[data-dialog="run-args"]:not(.hidden)');
const inputs = () => Array.from(overlay()?.querySelectorAll<HTMLInputElement>('input[data-role="arg"]') ?? []);
const click = (name: string) => overlay()?.querySelector<HTMLButtonElement>(`[data-action="${name}"]`)?.click();
const error = () => overlay()?.querySelector<HTMLElement>('[data-role="error"]');

describe('RunArgsButton (#712)', () => {
  beforeEach(() => {
    setStorageNamespace('casual');
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
    localStorage.clear();
  });

  it('shows the argument count of the active tab and follows tab switches', () => {
    RunArgsStore.set('tab-a', ['x', 'y', 'z']);
    const { button, switchTo } = setup({ id: 'tab-a', language: 'c' });

    expect(button.dataset.runArgsCount).toBe('3');
    switchTo({ id: 'tab-b', language: 'cpp' });
    expect(button.dataset.runArgsCount).toBe('0');
    switchTo({ id: 'tab-a', language: 'c' });
    expect(button.dataset.runArgsCount).toBe('3');
    expect(button.querySelector('[data-role="count"]')?.textContent).toBe('3');
  });

  it('is disabled for a language that cannot take arguments, and for no tab at all', () => {
    const { button, switchTo } = setup({ id: 'tab-a', language: 'python' });

    expect([button.disabled, button.dataset.runArgsSupported]).toEqual([true, 'false']);
    switchTo({ id: 'tab-a', language: 'c' });
    expect([button.disabled, button.dataset.runArgsSupported]).toEqual([false, 'true']);
    switchTo(null);
    expect([button.disabled, button.dataset.runArgsSupported, button.dataset.runArgsCount]).toEqual([
      true,
      'false',
      '0',
    ]);
  });

  it('opens the dialog with one field per saved argument and saves the edited values for that tab', async () => {
    RunArgsStore.set('tab-a', ['hello world', '']);
    const { button, control } = setup({ id: 'tab-a', language: 'c' });

    const opened = control.open();
    expect(inputs().map((i) => i.value)).toEqual(['hello world', '']);
    click('add');
    inputs()[2]!.value = '日本語';
    click('save');
    await flush();
    await opened;

    expect(RunArgsStore.get('tab-a')).toEqual(['hello world', '', '日本語']);
    expect(button.dataset.runArgsCount).toBe('3');
  });

  it('removes a field and leaves the saved arguments untouched on cancel', async () => {
    RunArgsStore.set('tab-a', ['a', 'b']);
    const { control } = setup({ id: 'tab-a', language: 'c' });

    const opened = control.open();
    overlay()?.querySelector<HTMLButtonElement>('[data-action="remove"]')?.click();
    expect(overlay()?.dataset.rowCount).toBe('1');
    click('cancel');
    await opened;

    expect(RunArgsStore.get('tab-a')).toEqual(['a', 'b']);
  });

  it('stops adding fields at the maximum number of arguments', () => {
    const { control } = setup({ id: 'tab-a', language: 'c' });

    void control.open();
    for (let i = 0; i < MAX_RUN_ARGS + 3; i++) click('add');

    expect(inputs()).toHaveLength(MAX_RUN_ARGS);
    expect(overlay()?.querySelector<HTMLButtonElement>('[data-action="add"]')?.disabled).toBe(true);
    click('cancel');
  });

  it('does not save an argument with a NUL character, keeps the dialog open and says which argument', async () => {
    RunArgsStore.set('tab-a', ['kept']);
    const { control } = setup({ id: 'tab-a', language: 'c' });

    void control.open();
    click('add');
    inputs()[1]!.value = 'a\0b';
    click('save');
    await flush();

    expect(overlay()).not.toBeNull();
    expect([error()?.hidden, error()?.dataset.reason, error()?.dataset.index]).toEqual([false, 'nul', '1']);
    expect(RunArgsStore.get('tab-a')).toEqual(['kept']);
    click('cancel');
  });

  it('keeps the dialog open and says the storage failed when the arguments cannot be written', async () => {
    RunArgsStore.set('tab-a', ['kept']);
    const { button, control } = setup({ id: 'tab-a', language: 'c' });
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
    click('add');
    click('save');
    await flush();

    expect(overlay()).not.toBeNull();
    expect([error()?.hidden, error()?.dataset.reason, error()?.dataset.index]).toEqual([false, 'storage', undefined]);
    expect(error()?.textContent).not.toBe('');
    expect(button.dataset.runArgsCount).toBe('1');
    click('cancel');
  });

  it('does not open the dialog for a language that cannot take arguments', async () => {
    const { control } = setup({ id: 'tab-a', language: 'javascript' });

    await control.open();

    expect(document.querySelector('[data-dialog="run-args"]')).toBeNull();
  });
});
