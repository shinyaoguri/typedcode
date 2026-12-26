// @vitest-environment happy-dom
/**
 * 下のパネルと右のサイドバーの開閉の保存 (#1442)。壊れた値で画面が開かなくならないこと。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LayoutPreferencesService } from '../LayoutPreferencesService.js';

const KEY = 'typedcode-verify-layout-preferences';
const DEFAULTS = { version: 1, panelOpen: true, sideOpen: null };

beforeEach(() => {
  localStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('LayoutPreferencesService', () => {
  it('returns what was saved', () => {
    LayoutPreferencesService.save({ version: 1, panelOpen: false, sideOpen: true });
    expect(LayoutPreferencesService.load()).toEqual({ version: 1, panelOpen: false, sideOpen: true });
  });

  it.each([
    ['nothing saved', null],
    ['text that is not JSON', '{'],
    ['a value that is not an object', '3'],
    ['another version', '{"version":9,"panelOpen":false,"sideOpen":false}'],
  ])('falls back to the defaults for %s', (_name, saved) => {
    if (saved !== null) localStorage.setItem(KEY, saved);
    expect(LayoutPreferencesService.load()).toEqual(DEFAULTS);
  });

  it('falls back only for the broken field', () => {
    localStorage.setItem(KEY, '{"version":1,"panelOpen":"no","sideOpen":false}');
    expect(LayoutPreferencesService.load()).toEqual({ ...DEFAULTS, sideOpen: false });
  });
});
