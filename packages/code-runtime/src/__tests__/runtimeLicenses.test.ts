/**
 * clang の bundle・Pyodide の本体・`p5.min.js` に入っているもののライセンス文 (#1415・#1439)。配信する版だけを変えると落ちることと、
 * 中に入っているソフトウェアが文と一緒に載ることを確かめる。一覧の組み立ては app-ui の `thirdPartyLicenses.test.ts`。
 */

import { describe, expect, it } from 'vitest';
import { codeRuntimeViteConfig, readP5Library } from '../../vite.js';
import { CLANG_VERSION, PYODIDE_VERSION } from '../origins.js';
import { runtimeLicenseEntries } from '../runtimeLicenses.js';

const P5 = readP5Library();
const DELIVERED = { clang: CLANG_VERSION, pyodide: PYODIDE_VERSION, p5: P5.version };

/** `p5.min.js` に束ねた外部のモジュールの名前 (browserify が各モジュールに付ける `{"名前":番号}` の対応表から)。中身が空のものは除く */
function modulesInP5(script: string): string[] {
  // 識別子の形の名前は、minify で引用符が落ちる (`{"./main":283,gifenc:253}`)。後ろに次のモジュールか、表の終わりが続くものだけを読む
  const tables = [...script.matchAll(/\},\{((?:(?:"[^"]+"|[\w$]+):\d+,?)+)\}\](?=,\d+:\[function|\},\{\})/g)].map(
    (match) => match[1] as string
  );
  const modules = tables.flatMap((table) =>
    [...table.matchAll(/(?:"([^"]+)"|([\w$]+)):(\d+)/g)].map(([, quoted, bare, id]) => ({
      name: (quoted ?? bare) as string,
      id: Number(id),
    }))
  );
  const isEmpty = (id: number): boolean => script.includes(`,${id}:[function(e,t,r){},{}]`);
  const external = modules.filter(({ name, id }) => !name.startsWith('.') && !isEmpty(id));
  return [...new Set(external.map(({ name }) => name))].sort();
}

/** 対応表の名前のうち、npm のパッケージ名と違うもの */
const PACKAGE_OF_MODULE: Record<string, string> = { path: 'path-browserify', _process: 'process' };

describe('runtimeLicenseEntries', () => {
  it('has license texts for exactly the versions that are delivered', () => {
    expect(() => runtimeLicenseEntries(DELIVERED)).not.toThrow();
  });

  it.each([
    ['CLANG_VERSION', { ...DELIVERED, clang: '99.0.0' }],
    ['PYODIDE_VERSION', { ...DELIVERED, pyodide: '99.0.0' }],
    ['npm p5', { ...DELIVERED, p5: '99.0.0' }],
  ])('throws when only %s moves to another version', (name, delivered) => {
    expect(() => runtimeLicenseEntries(delivered)).toThrow(`${name} is 99.0.0`);
  });

  it('covers the software found in the clang bundle, in Pyodide and in p5.min.js', () => {
    expect(runtimeLicenseEntries(DELIVERED).map(({ name }) => name)).toEqual([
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
      'base64-js',
      'buffer',
      'core-js',
      'error-stack-parser',
      'es6-promise',
      'fetch-jsonp',
      'file-saver',
      'gifenc',
      'ieee754',
      'libtess',
      'omggif',
      'opentype.js',
      'path-browserify',
      'process',
      'Raphaël',
      'regenerator-runtime',
      'string.prototype.codepointat',
      'tiny-inflate',
      'whatwg-fetch',
    ]);
  });

  it('lists every external module in the p5.min.js that is delivered, and none that its build leaves empty', () => {
    const modules = modulesInP5(P5.script);
    const listed = runtimeLicenseEntries(DELIVERED).map(({ name }) => name);
    const packages = modules.map((name) => PACKAGE_OF_MODULE[name] ?? (name.split('/')[0] as string));
    // 表を読み落とすと「全部載っている」が空のまま通るので、読めた一覧も固定する
    expect(new Set(packages)).toEqual(
      new Set([
        'base64-js',
        'buffer',
        'core-js',
        'es6-promise',
        'fetch-jsonp',
        'file-saver',
        'gifenc',
        'ieee754',
        'libtess',
        'omggif',
        'opentype.js',
        'path-browserify',
        'process',
        'regenerator-runtime',
        'whatwg-fetch',
      ])
    );
    expect(packages.filter((name) => !listed.includes(name))).toEqual([]);
  });

  it('names Pyodide with the license of its repository, not the one in the npm metadata', () => {
    const pyodide = runtimeLicenseEntries(DELIVERED).find(({ name }) => name === 'Pyodide');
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
