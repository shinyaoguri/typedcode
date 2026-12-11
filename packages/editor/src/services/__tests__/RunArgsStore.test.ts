// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runArgsKey, setStorageNamespace } from '../../core/storageKeys.js';
import { MAX_RUN_ARG_LENGTH, MAX_RUN_ARGS } from '../../execution/runArgs.js';
import { RunArgsStore } from '../RunArgsStore.js';

/**
 * 書き込めない localStorage。happy-dom の localStorage は `Storage.prototype` を spy しても差し替わらないので、
 * グローバルごと差し替える
 */
function unwritableStorage(): Storage {
  const fail = () => {
    throw new DOMException('full', 'QuotaExceededError');
  };
  return { getItem: () => null, setItem: fail, removeItem: fail, clear: () => {}, key: () => null, length: 0 };
}

describe('RunArgsStore (#712)', () => {
  beforeEach(() => {
    setStorageNamespace('casual');
    localStorage.clear();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
    setStorageNamespace('casual');
  });

  it('returns the saved arguments verbatim, including spaces, Japanese and empty strings', () => {
    RunArgsStore.set('tab-a', ['hello world', '日本語', '', '"q"']);
    expect(RunArgsStore.get('tab-a')).toEqual(['hello world', '日本語', '', '"q"']);
  });

  it('keeps the arguments of each tab apart', () => {
    RunArgsStore.set('tab-a', ['A']);
    RunArgsStore.set('tab-b', ['B1', 'B2']);
    expect(RunArgsStore.get('tab-a')).toEqual(['A']);
    expect(RunArgsStore.get('tab-b')).toEqual(['B1', 'B2']);
    expect(RunArgsStore.get('tab-c')).toEqual([]);
  });

  it('keeps the arguments of one mode out of the other modes', () => {
    RunArgsStore.set('tab-a', ['A']);
    setStorageNamespace('exam');
    expect(RunArgsStore.get('tab-a')).toEqual([]);
  });

  it('removes the entry of a tab when its arguments are saved empty or deleted', () => {
    RunArgsStore.set('tab-a', ['A']);
    RunArgsStore.set('tab-a', []);
    expect(localStorage.getItem(runArgsKey())).toBeNull();
    RunArgsStore.set('tab-b', ['B']);
    RunArgsStore.delete('tab-b');
    expect(RunArgsStore.get('tab-b')).toEqual([]);
  });

  it('refuses to save arguments over the limits and leaves the saved ones as they were', () => {
    RunArgsStore.set('tab-a', ['kept']);
    expect(
      RunArgsStore.set(
        'tab-a',
        Array.from({ length: MAX_RUN_ARGS + 1 }, () => 'x')
      )
    ).toBe(false);
    expect(RunArgsStore.set('tab-a', ['x'.repeat(MAX_RUN_ARG_LENGTH + 1)])).toBe(false);
    expect(RunArgsStore.set('tab-a', ['a\0b'])).toBe(false);
    expect(RunArgsStore.get('tab-a')).toEqual(['kept']);
  });

  it('treats a stored value that is not JSON, not a map, not strings or over the limits as no arguments', () => {
    for (const raw of [
      '{broken',
      '["a"]',
      JSON.stringify({ 'tab-a': 'a b' }),
      JSON.stringify({ 'tab-a': ['a', 1] }),
      JSON.stringify({ 'tab-a': Array.from({ length: MAX_RUN_ARGS + 1 }, () => 'x') }),
      JSON.stringify({ 'tab-a': ['a\0b'] }),
    ]) {
      localStorage.setItem(runArgsKey(), raw);
      expect(RunArgsStore.get('tab-a')).toEqual([]);
    }
  });

  it('does not throw when localStorage cannot be read or written', () => {
    vi.stubGlobal('localStorage', {
      ...unwritableStorage(),
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    expect(RunArgsStore.get('tab-a')).toEqual([]);
    expect(() => RunArgsStore.set('tab-a', ['A'])).not.toThrow();
    expect(() => RunArgsStore.delete('tab-a')).not.toThrow();
  });

  it('reports a save as failed when localStorage cannot be written', () => {
    vi.stubGlobal('localStorage', unwritableStorage());
    expect(RunArgsStore.set('tab-a', ['A'])).toBe(false);
    expect(RunArgsStore.set('tab-a', [])).toBe(false);
    expect(() => RunArgsStore.clearAll()).not.toThrow();
  });

  it('clears the arguments of every tab of the current mode only', () => {
    RunArgsStore.set('tab-a', ['A']);
    setStorageNamespace('exam');
    RunArgsStore.set('tab-x', ['X']);
    RunArgsStore.clearAll();
    expect(localStorage.getItem(runArgsKey())).toBeNull();
    setStorageNamespace('casual');
    expect(RunArgsStore.get('tab-a')).toEqual(['A']);
  });

  it('returns a copy, so changing it does not change what is saved', () => {
    RunArgsStore.set('tab-a', ['A']);
    RunArgsStore.get('tab-a').push('B');
    expect(RunArgsStore.get('tab-a')).toEqual(['A']);
  });
});
