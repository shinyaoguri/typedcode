/**
 * clang の bundle と Pyodide の本体のライセンス文 (#1415)。配信する版 (`origins.ts`) だけを変えると落ちることと、中に入っている
 * ソフトウェアが文と一緒に載ることを確かめる。一覧の組み立ては app-ui の `thirdPartyLicenses.test.ts`。
 */

import { describe, expect, it } from 'vitest';
import { codeRuntimeViteConfig } from '../../vite.js';
import { CLANG_VERSION, PYODIDE_VERSION } from '../origins.js';
import { runtimeLicenseEntries } from '../runtimeLicenses.js';

describe('runtimeLicenseEntries', () => {
  it('has license texts for exactly the clang and Pyodide versions in origins.ts', () => {
    expect(() => runtimeLicenseEntries()).not.toThrow();
  });

  it.each([
    ['CLANG_VERSION', { clang: '99.0.0', pyodide: PYODIDE_VERSION }],
    ['PYODIDE_VERSION', { clang: CLANG_VERSION, pyodide: '99.0.0' }],
  ])('throws when only %s moves to another version', (name, delivered) => {
    expect(() => runtimeLicenseEntries(delivered)).toThrow(`${name} is 99.0.0`);
  });

  it('covers the software found in the clang bundle and in Pyodide', () => {
    expect(runtimeLicenseEntries().map(({ name }) => name)).toEqual([
      'LLVM, Clang and LLD',
      'compiler-rt',
      'libc++',
      'libc++abi',
      'wasi-libc',
      '@yowasp/clang',
      'Pyodide',
      'CPython',
      'hiwire',
      'libffi',
      'zlib',
      'bzip2',
      'Emscripten system libraries',
    ]);
  });

  it('names Pyodide with the license of its repository, not the one in the npm metadata', () => {
    const pyodide = runtimeLicenseEntries().find(({ name }) => name === 'Pyodide');
    expect(pyodide?.license).toBe('MPL-2.0');
    expect(pyodide?.texts[0]?.text).toContain('Mozilla Public License Version 2.0');
  });
});

describe('codeRuntimeViteConfig', () => {
  it('hands the app the p5 package that it copies into the runner page without bundling it', () => {
    const { packageDirs } = codeRuntimeViteConfig({ assetsDir: 'assets' }).licenses;
    expect(packageDirs.map((dir) => dir.replaceAll('\\', '/').split('/node_modules/').pop())).toEqual(['p5']);
  });
});
