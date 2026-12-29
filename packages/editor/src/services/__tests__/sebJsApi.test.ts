/** SEB の JS API の読み取り (#1043 / #1052) */
import { describe, expect, it } from 'vitest';
import { callUpdateKeys, readSebJsApi, stripFragment } from '../sebJsApi.js';

describe('stripFragment', () => {
  it('removes everything from the first # and leaves fragment-less URLs untouched', () => {
    expect(stripFragment('https://a.test/p?q=1#x#y')).toBe('https://a.test/p?q=1');
    expect(stripFragment('https://a.test/p?q=1')).toBe('https://a.test/p?q=1');
  });
});

describe('readSebJsApi', () => {
  it('reads version, keys and updateKeys from a SafeExamBrowser object', () => {
    const seb = {
      version: 'SEB_macOS_3.7.2',
      security: { configKey: 'c1', browserExamKey: 'b1', appVersion: '3.7.2', updateKeys: () => {} },
    };
    expect(readSebJsApi(seb)).toEqual({
      present: true,
      version: 'SEB_macOS_3.7.2',
      configKey: 'c1',
      browserExamKey: 'b1',
      appVersion: '3.7.2',
      hasUpdateKeys: true,
    });
  });

  it('reports absence for undefined and fills malformed fields with null', () => {
    expect(readSebJsApi(undefined)).toMatchObject({ present: false, configKey: null, hasUpdateKeys: false });
    expect(readSebJsApi({ version: 3, security: 'x' })).toEqual({
      present: true,
      version: null,
      configKey: null,
      browserExamKey: null,
      appVersion: null,
      hasUpdateKeys: false,
    });
  });
});

describe('callUpdateKeys', () => {
  const never = (): void => {};

  it('resolves updated once SEB calls the callback', async () => {
    const seb = { security: { updateKeys: (cb: () => void) => cb() } };
    expect(await callUpdateKeys(seb, 2000, never)).toBe('updated');
  });

  it('resolves timeout when SEB never calls back', async () => {
    const seb = { security: { updateKeys: () => {} } };
    expect(await callUpdateKeys(seb, 2000, (fn) => fn())).toBe('timeout');
  });

  it('resolves unavailable without updateKeys and error when it throws', async () => {
    expect(await callUpdateKeys(undefined, 2000, never)).toBe('unavailable');
    const throwing = {
      security: {
        updateKeys: () => {
          throw new Error('boom');
        },
      },
    };
    expect(await callUpdateKeys(throwing, 2000, never)).toBe('error');
  });
});
