/**
 * 自分の配信物に置く Pyodide の lock file の書き換え (#1414)。書き換えた `file_name` を Pyodide 0.27.0 がどう読むか
 * (取得する URL・wheel の名前・同梱の共有ライブラリの置き場) を、Pyodide と同じ計算で確かめる。実物の Pyodide での import は
 * e2e の `production-build.spec.ts` (`@nightly`) が見る。
 */

import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PYODIDE_CDN_URL, PYODIDE_VERSION } from '../../../origins.js';
import { pyodideNotice, pyodidePackageUrl, rewritePyodideLock } from '../pyodideLibrary.js';

const CDN = 'https://cdn.example/pyodide/v1/full/';
const H5PY = 'h5py-3.12.1-cp312-cp312-pyodide_2024_0_wasm32.whl';

interface Lock {
  packages: Record<string, { file_name: string }>;
}
const npmLock = () =>
  readFileSync(
    fileURLToPath(new URL('../../../../../../node_modules/pyodide/pyodide-lock.json', import.meta.url)),
    'utf-8'
  );

describe('pyodidePackageUrl', () => {
  it('resolves to the file below the CDN whatever the indexURL is', () => {
    for (const indexURL of ['https://typedcode.example/runner/python/pyodide-1/', 'http://localhost:5173/x/']) {
      expect(new URL(pyodidePackageUrl(CDN, H5PY), indexURL).href).toBe(`${CDN}${H5PY}`);
    }
  });

  it('keeps the wheel name as the last path segment, which Pyodide installs the package from', () => {
    expect(pyodidePackageUrl(CDN, H5PY).split('/').at(-1)).toBe(H5PY);
  });

  it('keeps pointing Pyodide at the shared libraries bundled in the wheel (<site-packages>/h5py.libs)', () => {
    // Pyodide の loadDynlibsFromPackage: `<site-packages>/${file_name.split('-')[0]}.libs` と共有ライブラリの名前をつないで正規化する
    const searchDir = `/lib/site-packages/${pyodidePackageUrl(CDN, H5PY).split('-')[0]}.libs`;
    expect(posix.normalize(`${searchDir}/libhdf5.so`)).toBe('/lib/site-packages/h5py.libs/libhdf5.so');
  });
});

describe('rewritePyodideLock', () => {
  it('moves only the file_name of every package in the real lock file to the CDN and keeps the rest', () => {
    const before = JSON.parse(npmLock()) as Lock;
    const after = JSON.parse(rewritePyodideLock(npmLock(), PYODIDE_VERSION, PYODIDE_CDN_URL)) as Lock;
    expect(Object.keys(before.packages).length).toBeGreaterThan(300);
    for (const [name, entry] of Object.entries(after.packages)) {
      const original = before.packages[name]?.file_name;
      expect(new URL(entry.file_name).href, name).toBe(`${PYODIDE_CDN_URL}${original}`);
      entry.file_name = original ?? '';
    }
    expect(after).toEqual(before);
  });

  it('refuses a lock file of another Pyodide version', () => {
    const lock = JSON.stringify({ info: { version: '0.27.1' }, packages: {} });
    expect(() => rewritePyodideLock(lock, '0.27.0', CDN)).toThrow(/0\.27\.1, expected 0\.27\.0/);
  });

  it('refuses a file_name that is already a URL or a path', () => {
    for (const file_name of ['https://other.example/a.whl', '../a.whl', 'dir/a.whl', '']) {
      const lock = JSON.stringify({ info: { version: '1' }, packages: { a: { file_name } } });
      expect(() => rewritePyodideLock(lock, '1', CDN), file_name).toThrow(/unexpected file_name of a/);
    }
  });
});

describe('pyodideNotice', () => {
  it('names the license, the source of that version and the modified file', () => {
    const notice = pyodideNotice('0.27.0');
    expect(notice).toContain('Mozilla Public License 2.0');
    expect(notice).toContain('https://github.com/pyodide/pyodide/tree/0.27.0');
    expect(notice).toContain('pyodide-lock.json is modified');
  });
});
