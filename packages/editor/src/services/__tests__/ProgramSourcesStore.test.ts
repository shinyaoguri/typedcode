// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { programSourcesKey, setStorageNamespace } from '../../core/storageKeys.js';
import { MAX_PROGRAM_SOURCE_TABS, ProgramSourcesStore } from '../ProgramSourcesStore.js';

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

const ids = (n: number) => Array.from({ length: n }, (_, i) => `tab-${i}`);

describe('ProgramSourcesStore (#713)', () => {
  beforeEach(() => {
    setStorageNamespace('');
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    setStorageNamespace('');
  });

  it('returns the saved tab ids of an entry tab in the saved order', () => {
    ProgramSourcesStore.set('main', ['add-c', 'add-h']);
    expect(ProgramSourcesStore.get('main')).toEqual(['add-c', 'add-h']);
  });

  it('keeps the selection of each entry tab apart', () => {
    ProgramSourcesStore.set('main-1', ['add-c']);
    ProgramSourcesStore.set('main-2', ['lines-c', 'lines-h']);
    expect(ProgramSourcesStore.get('main-1')).toEqual(['add-c']);
    expect(ProgramSourcesStore.get('main-2')).toEqual(['lines-c', 'lines-h']);
    expect(ProgramSourcesStore.get('other')).toEqual([]);
  });

  it('keeps the selection of one mode out of the other modes', () => {
    ProgramSourcesStore.set('main', ['add-c']);
    setStorageNamespace('-class');
    expect(ProgramSourcesStore.get('main')).toEqual([]);
  });

  it('drops duplicates and the entry tab itself when saving and when reading', () => {
    ProgramSourcesStore.set('main', ['add-c', 'main', 'add-c', 'add-h']);
    expect(ProgramSourcesStore.get('main')).toEqual(['add-c', 'add-h']);
    localStorage.setItem(programSourcesKey(), JSON.stringify({ main: ['main', 'x', 'x', 'y'] }));
    expect(ProgramSourcesStore.get('main')).toEqual(['x', 'y']);
  });

  it('removes the entry when nothing is selected or when deleted', () => {
    ProgramSourcesStore.set('main', ['add-c']);
    ProgramSourcesStore.set('main', []);
    expect(localStorage.getItem(programSourcesKey())).toBeNull();
    ProgramSourcesStore.set('other', ['x']);
    ProgramSourcesStore.delete('other');
    expect(ProgramSourcesStore.get('other')).toEqual([]);
  });

  it('refuses to save more tabs than the limit and leaves the saved ones as they were', () => {
    ProgramSourcesStore.set('main', ['kept']);
    expect(ProgramSourcesStore.set('main', ids(MAX_PROGRAM_SOURCE_TABS + 1))).toBe(false);
    expect(ProgramSourcesStore.get('main')).toEqual(['kept']);
    expect(ProgramSourcesStore.set('main', ids(MAX_PROGRAM_SOURCE_TABS))).toBe(true);
  });

  it('reads at most the limit of tabs from a stored value over the limit', () => {
    localStorage.setItem(programSourcesKey(), JSON.stringify({ main: ids(MAX_PROGRAM_SOURCE_TABS + 5) }));
    expect(ProgramSourcesStore.get('main')).toEqual(ids(MAX_PROGRAM_SOURCE_TABS));
  });

  it('treats a stored value that is not JSON, not a map or not an array of strings as nothing selected', () => {
    for (const raw of [
      '{broken',
      '["a"]',
      'null',
      JSON.stringify({ main: 'add-c' }),
      JSON.stringify({ main: ['add-c', 1] }),
      JSON.stringify({ main: { 0: 'add-c' } }),
    ]) {
      localStorage.setItem(programSourcesKey(), raw);
      expect(ProgramSourcesStore.get('main')).toEqual([]);
    }
  });

  it('reads only the selections saved in storage, not a property inherited from the object prototype', () => {
    localStorage.setItem(programSourcesKey(), JSON.stringify({ main: ['add-c'] }));
    Object.defineProperty(Object.prototype, 'inherited-tab', { value: ['x'], configurable: true });
    try {
      expect(ProgramSourcesStore.get('inherited-tab')).toEqual([]);
    } finally {
      delete (Object.prototype as Record<string, unknown>)['inherited-tab'];
    }
  });

  it('does not throw when localStorage cannot be read or written', () => {
    vi.stubGlobal('localStorage', {
      ...unwritableStorage(),
      getItem: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    expect(ProgramSourcesStore.get('main')).toEqual([]);
    expect(() => ProgramSourcesStore.set('main', ['add-c'])).not.toThrow();
    expect(() => ProgramSourcesStore.delete('main')).not.toThrow();
    expect(() => ProgramSourcesStore.clearAll()).not.toThrow();
  });

  it('reports a save as failed when localStorage cannot be written', () => {
    vi.stubGlobal('localStorage', unwritableStorage());
    expect(ProgramSourcesStore.set('main', ['add-c'])).toBe(false);
    expect(ProgramSourcesStore.set('main', [])).toBe(false);
  });

  it('clears the selections of every entry tab of the current mode only', () => {
    ProgramSourcesStore.set('main', ['add-c']);
    setStorageNamespace('-assignment');
    ProgramSourcesStore.set('other', ['x']);
    ProgramSourcesStore.clearAll();
    expect(localStorage.getItem(programSourcesKey())).toBeNull();
    setStorageNamespace('');
    expect(ProgramSourcesStore.get('main')).toEqual(['add-c']);
  });
});
