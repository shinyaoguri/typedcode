/**
 * 実行系の配信物のうち、npm の依存として見えないもの (clang の bundle・Pyodide の本体・`p5.min.js`) に入っている外部の
 * ソフトウェアの、版・出所・ライセンス文 (#1415・#1439)。
 *
 * ビルド (`vite.ts` の `codeRuntimeViteConfig` の `licenses`) だけが読む。文は `packages/code-runtime/licenses/` に、上流の
 * 原文のまま置く (書き写し・要約をしない)。`*-source-notices.txt` は、専用のファイルを持たないソースの先頭などのコメントを、
 * ファイルのパスを添えてそのまま集めたもの。
 *
 * **何が入っているかは、配信物の中身で確かめる** (推測で足さない・外さない)。
 * - clang の bundle: npm の `@yowasp/clang` の tarball のうち `gen/llvm.core.wasm` と `gen/llvm-resources.tar` だけ
 *   (`gen/bundle.js` は配らない)。LLVM の版とコミットは wasm の中の文字列 (`LLD 22.1.6 (…)`)、libc++ の版は
 *   `__config` の `_LIBCPP_VERSION`、wasi-libc は sysroot のヘッダ (生成される 3 つ以外の 203 個すべて) が一致する
 *   コミットから決めた。取り込まれているもの (dlmalloc・cloudlibc・musl・musl-fts) は `libc.a` のオブジェクトの一覧で見た
 * - Pyodide: 版とコミットは上流の `Makefile.envs` と `cpython/Makefile`、zlib・expat などが入っていることは
 *   `pyodide.asm.wasm` の中の文字列
 * - p5: 配信する `lib/p5.min.js` の先頭にある、束ねたモジュールの対応表 (ユニットテストも同じ表を読む)。版は p5 のタグの
 *   `package-lock.json`。対応表に出ないもの (opentype.js が束ねているもの・p5 のソースに写されているもの) は、両方のソースの
 *   コメントから拾った。`i18next`・`i18next-browser-languagedetector` は載せない (`lib/p5.js` にはあるが、min のビルドは空の
 *   モジュールに差し替える。`@babel/runtime` もこの 2 つだけが読むので入らない)
 *
 * `CLANG_VERSION`・`PYODIDE_VERSION`・p5 の版のどれかを変えたら、中身を同じやり方で確かめて文を取り直し、下の `*_LICENSES_FOR` を合わせる。
 * 合っていなければ投げる (ユニットテストとビルドが止まる)。
 */

import { readFileSync } from 'node:fs';

/** この文を確かめた `@yowasp/clang` の版。`CLANG_VERSION` を import して書かない (版だけを変えたときに気付くため) */
const CLANG_LICENSES_FOR = '22.0.0-git20695-13';
/** この文を確かめた Pyodide の版。同上 */
const PYODIDE_LICENSES_FOR = '0.27.0';
/** この文を確かめた p5 の版。同上 (配信する版は npm の `p5` の `package.json`) */
const P5_LICENSES_FOR = '1.11.10';

/** 文を上流から取った日 */
const RETRIEVED = '2026-12-26';

/** app-ui の `ThirdPartyEntry` と同じ形 (code-runtime は app-ui に依存しないので、ここにも書く) */
export interface RuntimeLicenseEntry {
  name: string;
  version: string;
  license: string;
  source: string;
  note?: string;
  texts: { origin: string; text: string }[];
}

function text(file: string, origin: string): { origin: string; text: string } {
  return {
    origin: `${origin} (retrieved ${RETRIEVED})`,
    text: readFileSync(new URL(`../licenses/${file}`, import.meta.url), 'utf8'),
  };
}

const RAW = 'https://raw.githubusercontent.com';
const LLVM = `${RAW}/llvm/llvm-project/llvmorg-22.1.6`;
const LLVM_SOURCE = 'https://github.com/llvm/llvm-project/tree/llvmorg-22.1.6';
/** wasm の中の `LLD 22.1.6 (…)` が名乗る、YoWASP の LLVM のコミット */
const YOWASP_LLVM_COMMIT = 'a8982d303c49a9e9f0ec66fd2ab6de2180f58ccc';
const WASI_LIBC_COMMIT = '2fc32bc81b9f07f8d9525edea59bfbaf760c06d6';
const WASI_LIBC = `${RAW}/WebAssembly/wasi-libc/${WASI_LIBC_COMMIT}`;
const PYODIDE = `${RAW}/pyodide/pyodide/0.27.0`;
const CPYTHON = `${RAW}/python/cpython/v3.12.7`;
const HIWIRE_COMMIT = '49f3450e34f3f50d4b8296e782dc321bb2e3264e';
const LIBFFI_COMMIT = 'f08493d249d2067c8b3207ba46693dd858f95db3';
const P5 = `${RAW}/processing/p5.js/v1.11.10`;
const TINY_INFLATE_COMMIT = 'f4999b9c77263a97eb3a6942be247ece85a3d457';
const EMSCRIPTEN = `${RAW}/emscripten-core/emscripten/3.1.58`;

const APACHE_LLVM = 'Apache-2.0 WITH LLVM-exception';
const IN_CLANG = 'Part of the C/C++ toolchain (npm @yowasp/clang) that is downloaded when a C or C++ program runs.';
const IN_PYODIDE = 'Compiled into the Python runtime (Pyodide).';
const IN_P5 = 'Included in the distributed file of p5.js (p5.min.js).';
const IN_OPENTYPE = `${IN_P5} Part of opentype.js.`;

/** clang の bundle に入っているもの */
function clangEntries(): RuntimeLicenseEntry[] {
  return [
    {
      name: 'LLVM, Clang and LLD',
      version: '22.1.6',
      license: APACHE_LLVM,
      source: LLVM_SOURCE,
      note: `${IN_CLANG} Built by YoWASP from its fork of LLVM (https://codeberg.org/YoWASP/llvm-project, commit ${YOWASP_LLVM_COMMIT}).`,
      texts: [
        text('llvm.txt', `${LLVM}/LICENSE.TXT`),
        text('llvm-blake3.txt', `${LLVM}/llvm/lib/Support/BLAKE3/LICENSE`),
        text('llvm-regex.txt', `${LLVM}/llvm/lib/Support/COPYRIGHT.regex`),
        text('llvm-source-notices.txt', `Notices in source files of ${LLVM_SOURCE}`),
      ],
    },
    {
      name: 'compiler-rt',
      version: '22.1.6',
      license: APACHE_LLVM,
      source: `${LLVM_SOURCE}/compiler-rt`,
      note: IN_CLANG,
      texts: [text('compiler-rt.txt', `${LLVM}/compiler-rt/LICENSE.TXT`)],
    },
    {
      name: 'libc++',
      version: '22.1.6',
      license: APACHE_LLVM,
      source: `${LLVM_SOURCE}/libcxx`,
      note: IN_CLANG,
      texts: [text('libcxx.txt', `${LLVM}/libcxx/LICENSE.TXT`)],
    },
    {
      name: 'libc++abi',
      version: '22.1.6',
      license: APACHE_LLVM,
      source: `${LLVM_SOURCE}/libcxxabi`,
      note: IN_CLANG,
      texts: [text('libcxxabi.txt', `${LLVM}/libcxxabi/LICENSE.TXT`)],
    },
    {
      name: 'wasi-libc',
      version: `wasi-sdk-32 (${WASI_LIBC_COMMIT.slice(0, 8)})`,
      license: `(${APACHE_LLVM} OR Apache-2.0 OR MIT) AND MIT AND BSD-2-Clause AND BSD-3-Clause AND CC0-1.0`,
      source: `https://github.com/WebAssembly/wasi-libc/tree/${WASI_LIBC_COMMIT}`,
      note: `${IN_CLANG} Includes musl, cloudlibc, musl-fts and dlmalloc.`,
      texts: [
        text('wasi-libc.txt', `${WASI_LIBC}/LICENSE`),
        text('wasi-libc-apache-llvm.txt', `${WASI_LIBC}/LICENSE-APACHE-LLVM`),
        text('wasi-libc-apache.txt', `${WASI_LIBC}/LICENSE-APACHE`),
        text('wasi-libc-mit.txt', `${WASI_LIBC}/LICENSE-MIT`),
        text('wasi-libc-cloudlibc.txt', `${WASI_LIBC}/libc-bottom-half/cloudlibc/LICENSE`),
        text('musl.txt', `${WASI_LIBC}/libc-top-half/musl/COPYRIGHT`),
        text('wasi-libc-musl-fts.txt', `${WASI_LIBC}/fts/musl-fts/COPYING`),
        text(
          'wasi-libc-source-notices.txt',
          `Notices in source files of https://github.com/WebAssembly/wasi-libc/tree/${WASI_LIBC_COMMIT}`
        ),
      ],
    },
    {
      name: '@yowasp/clang',
      version: CLANG_LICENSES_FOR,
      // npm の license 欄は ISC、リポジトリの LICENSE.txt は Apache-2.0。ISC の文は上流のどこにも無いので、リポジトリの文を載せる
      license: 'Apache-2.0',
      source: 'https://github.com/YoWASP/clang',
      note: 'The packaging of the C/C++ toolchain. The npm package metadata says ISC; the text below is the one in its repository.',
      texts: [text('yowasp-clang.txt', `${RAW}/YoWASP/clang/944dd7c774954180e621cc8e12984023a7f8bcbe/LICENSE.txt`)],
    },
  ];
}

/** Pyodide の本体 (wasm・標準ライブラリ・JS) に入っているもの */
function pyodideEntries(): RuntimeLicenseEntry[] {
  return [
    {
      name: 'Pyodide',
      version: PYODIDE_LICENSES_FOR,
      // npm の license 欄は Apache-2.0 だが、上流のリポジトリの LICENSE は MPL-2.0 (#1414 の pyodideNotice も同じ)
      license: 'MPL-2.0',
      source: 'https://github.com/pyodide/pyodide/tree/0.27.0',
      note: 'The Python runtime. pyodide-lock.json is modified (the file_name of each package points to the Pyodide CDN).',
      texts: [
        text('mpl-2.0.txt', `${PYODIDE}/LICENSE`),
        text('pyodide-stackframe.txt', `${PYODIDE}/src/js/vendor/stackframe/LICENSE`),
      ],
    },
    {
      name: 'CPython',
      version: '3.12.7',
      license: 'PSF-2.0',
      source: 'https://github.com/python/cpython/tree/v3.12.7',
      note: 'The Python interpreter and the standard library in Pyodide, with the software that they incorporate.',
      texts: [
        text('cpython.txt', `${CPYTHON}/LICENSE`),
        text('cpython-incorporated.txt', `${CPYTHON}/Doc/license.rst`),
        text('cpython-expat.txt', `${CPYTHON}/Modules/expat/COPYING`),
        text('cpython-hacl.txt', 'Notices in source files of https://github.com/python/cpython/tree/v3.12.7'),
      ],
    },
    {
      name: 'hiwire',
      version: HIWIRE_COMMIT.slice(0, 8),
      license: 'MPL-2.0',
      source: `https://github.com/hoodmane/hiwire/tree/${HIWIRE_COMMIT}`,
      note: IN_PYODIDE,
      texts: [text('mpl-2.0.txt', `${RAW}/hoodmane/hiwire/${HIWIRE_COMMIT}/LICENSE`)],
    },
    {
      name: 'libffi',
      version: LIBFFI_COMMIT.slice(0, 8),
      license: 'MIT',
      source: `https://github.com/libffi/libffi/tree/${LIBFFI_COMMIT}`,
      note: IN_PYODIDE,
      texts: [text('libffi.txt', `${RAW}/libffi/libffi/${LIBFFI_COMMIT}/LICENSE`)],
    },
    {
      name: 'zlib',
      version: '1.2.13',
      license: 'Zlib',
      source: 'https://github.com/madler/zlib/tree/v1.2.13',
      note: IN_PYODIDE,
      texts: [text('zlib.txt', `${RAW}/madler/zlib/v1.2.13/LICENSE`)],
    },
    {
      name: 'bzip2',
      version: '1.0.6',
      license: 'bzip2-1.0.6',
      source: 'https://github.com/emscripten-ports/bzip2/tree/1.0.6',
      note: IN_PYODIDE,
      texts: [text('bzip2.txt', `${RAW}/emscripten-ports/bzip2/1.0.6/LICENSE`)],
    },
    {
      name: 'Emscripten system libraries',
      version: '3.1.58',
      license: `(MIT OR NCSA) AND MIT AND ${APACHE_LLVM}`,
      source: 'https://github.com/emscripten-core/emscripten/tree/3.1.58',
      note: `${IN_PYODIDE} Includes musl, compiler-rt, libc++ and libc++abi.`,
      texts: [
        text('emscripten.txt', `${EMSCRIPTEN}/LICENSE`),
        text('musl.txt', `${EMSCRIPTEN}/system/lib/libc/musl/COPYRIGHT`),
        text('compiler-rt.txt', `${EMSCRIPTEN}/system/lib/compiler-rt/LICENSE.TXT`),
        text('libcxx.txt', `${EMSCRIPTEN}/system/lib/libcxx/LICENSE.TXT`),
        text('libcxxabi.txt', `${EMSCRIPTEN}/system/lib/libcxxabi/LICENSE.TXT`),
        text(
          'emscripten-source-notices.txt',
          'Notices in source files of https://github.com/emscripten-core/emscripten/tree/3.1.58'
        ),
      ],
    },
  ];
}

/** p5 に入っている npm のパッケージで、ライセンス文が npm の配布物の中にあるもの */
function inP5(
  name: string,
  version: string,
  license: string,
  repository: string,
  file: string,
  upstreamFile = 'LICENSE',
  note = IN_P5
): RuntimeLicenseEntry {
  return {
    name,
    version,
    license,
    source: `https://github.com/${repository}`,
    note,
    texts: [text(file, `https://cdn.jsdelivr.net/npm/${name}@${version}/${upstreamFile}`)],
  };
}

/** `p5.min.js` に入っているもの (p5 自身の文は npm のパッケージから拾う。`vite.ts` の `packageDirs`) */
function p5Entries(): RuntimeLicenseEntry[] {
  return [
    inP5('base64-js', '1.3.1', 'MIT', 'beatgammit/base64-js', 'p5-base64-js.txt'),
    inP5('buffer', '5.4.3', 'MIT', 'feross/buffer', 'p5-buffer.txt'),
    inP5('core-js', '3.6.5', 'MIT', 'zloirock/core-js', 'p5-core-js.txt'),
    {
      name: 'error-stack-parser',
      // p5 のソースに写されたもので、元の版は書かれていない
      version: 'copied into p5.js',
      license: 'MIT',
      source: 'https://github.com/stacktracejs/error-stack-parser',
      note: `${IN_P5} Modified by the p5.js project.`,
      texts: [text('p5-error-stack-parser.txt', `Notice in ${P5}/src/core/friendly_errors/stacktrace.js`)],
    },
    inP5('es6-promise', '4.2.8', 'MIT', 'stefanpenner/es6-promise', 'p5-es6-promise.txt'),
    // ライセンス文のファイルは npm にもリポジトリにも無く、README が MIT と書いているだけなので、README をそのまま載せる
    inP5(
      'fetch-jsonp',
      '1.1.3',
      'MIT',
      'camsong/fetch-jsonp',
      'p5-fetch-jsonp.txt',
      'README.md',
      `${IN_P5} It has no license file; the text below is its README, which says MIT.`
    ),
    inP5('file-saver', '1.3.8', 'MIT', 'eligrey/FileSaver.js', 'p5-file-saver.txt', 'LICENSE.md'),
    inP5('gifenc', '1.0.3', 'MIT', 'mattdesl/gifenc', 'p5-gifenc.txt', 'LICENSE.md'),
    inP5('ieee754', '1.1.13', 'BSD-3-Clause', 'feross/ieee754', 'p5-ieee754.txt'),
    inP5('libtess', '1.2.2', 'SGI-B-2.0', 'brendankenny/libtess.js', 'p5-libtess.txt'),
    inP5('omggif', '1.0.10', 'MIT', 'deanm/omggif', 'p5-omggif.txt', 'omggif.js'),
    inP5('opentype.js', '0.9.0', 'MIT', 'opentypejs/opentype.js', 'p5-opentype.txt'),
    inP5('path-browserify', '0.0.1', 'MIT', 'browserify/path-browserify', 'p5-path-browserify.txt'),
    inP5('process', '0.11.10', 'MIT', 'defunctzombie/node-process', 'p5-process.txt'),
    {
      name: 'Raphaël',
      version: 'copied into p5.js',
      license: 'MIT',
      source: 'https://github.com/DmitryBaranovskiy/raphael',
      note: `${IN_P5} Only the functions that p5.Font uses to measure a path.`,
      texts: [text('p5-raphael.txt', `${RAW}/DmitryBaranovskiy/raphael/v2.3.0/license.txt`)],
    },
    inP5('regenerator-runtime', '0.13.3', 'MIT', 'facebook/regenerator', 'p5-regenerator-runtime.txt'),
    inP5(
      'string.prototype.codepointat',
      '0.2.1',
      'MIT',
      'mathiasbynens/String.prototype.codePointAt',
      'p5-codepointat.txt',
      'LICENSE-MIT.txt',
      IN_OPENTYPE
    ),
    {
      name: 'tiny-inflate',
      version: '1.0.2',
      license: 'MIT',
      source: 'https://github.com/foliojs/tiny-inflate',
      note: IN_OPENTYPE,
      // npm の配布物とその版のタグには文が無く、後からリポジトリに足された
      texts: [text('p5-tiny-inflate.txt', `${RAW}/foliojs/tiny-inflate/${TINY_INFLATE_COMMIT}/LICENSE`)],
    },
    inP5('whatwg-fetch', '2.0.4', 'MIT', 'github/fetch', 'p5-whatwg-fetch.txt'),
  ];
}

function assertVersion(name: string, actual: string, expected: string): void {
  if (actual === expected) return;
  throw new Error(
    `[runtime-licenses] ${name} is ${actual}, but packages/code-runtime/licenses is for ${expected}. ` +
      'Check what the new version contains and update runtimeLicenses.ts and the texts.'
  );
}

/** 配信する版。clang と Pyodide は `origins.ts`、p5 は npm のパッケージの版 */
export interface DeliveredVersions {
  clang: string;
  pyodide: string;
  p5: string;
}

/** clang の bundle・Pyodide の本体・`p5.min.js` に入っているものの項目。配信する版が、文を確かめた版と違えば投げる */
export function runtimeLicenseEntries(delivered: DeliveredVersions): RuntimeLicenseEntry[] {
  assertVersion('CLANG_VERSION', delivered.clang, CLANG_LICENSES_FOR);
  assertVersion('PYODIDE_VERSION', delivered.pyodide, PYODIDE_LICENSES_FOR);
  assertVersion('npm p5', delivered.p5, P5_LICENSES_FOR);
  return [...clangEntries(), ...pyodideEntries(), ...p5Entries()];
}
