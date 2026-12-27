/**
 * 自分の配信物に置く Pyodide の本体 (#1414)。中身は npm の `pyodide` の 5 ファイルで、`pyodide-lock.json` だけを書き換える。
 *
 * ビルドと dev サーバ (`vite.ts` の `readPyodideLibrary` と `executors/runnerPages.ts`) が読む。ブラウザのコード (親が本体を読む
 * `pyodideFiles.ts`。#1499) が使うのはファイルの一覧と型だけで、runner のスクリプトと Worker のソースには、組み立てるときに一覧を
 * 値として埋め込む。
 */

/** 配信する Pyodide のファイル (npm の `pyodide` での名前) と Content-Type */
export const PYODIDE_FILE_TYPES = Object.freeze({
  'pyodide.js': 'text/javascript; charset=utf-8',
  'pyodide.asm.js': 'text/javascript; charset=utf-8',
  // `WebAssembly.instantiateStreaming` が受け付けるのはこの型だけ
  'pyodide.asm.wasm': 'application/wasm',
  'python_stdlib.zip': 'application/zip',
  'pyodide-lock.json': 'application/json; charset=utf-8',
});

export type PyodideFileName = keyof typeof PYODIDE_FILE_TYPES;

export const PYODIDE_FILE_NAMES = Object.freeze(Object.keys(PYODIDE_FILE_TYPES) as PyodideFileName[]);

/** `PYODIDE_FILE_NAMES` のうち、Worker が `importScripts` で読むもの (この順に読む)。残りは Pyodide が自分で fetch する */
export const PYODIDE_SCRIPT_NAMES: readonly PyodideFileName[] = Object.freeze(['pyodide.js', 'pyodide.asm.js']);

/** 親が自分の配信物から読んで runner へ渡す本体の中身 (#1499) */
export type PyodideFiles = Readonly<Record<PyodideFileName, ArrayBuffer>>;

/** npm の `pyodide` から読んだ本体 (版は code-runtime の package.json で固定) */
export interface PyodideLibrary {
  version: string;
  files: Readonly<Record<PyodideFileName, Uint8Array>>;
}

/**
 * lock file の追加ライブラリの `file_name` を、配信元 `cdnUrl` (末尾は `/`) の絶対 URL にした値。
 *
 * Pyodide 0.27.0 は `file_name` を 3 通りに読むので、そのどれでも元と同じ結果になる形にする:
 * 1. 取得: `new URL(file_name, indexURL)`。`cdnUrl` の下のファイルになる (integrity は lock file の `sha256` のまま)
 * 2. wheel の名前: 最後の `/` より後ろ
 * 3. wheel が同梱する共有ライブラリの置き場: `<site-packages>/` + `file_name` の最初の `-` より前 + `.libs` を、パスとして
 *    正規化したもの (h5py・netCDF4・shapely が使う)
 *
 * ただの絶対 URL だと 3 が `<site-packages>/https:/cdn…/h5py.libs` になり、共有ライブラリが見つからず import が落ちる (実測)。
 * そこで配信元の部分の区切りを `\\` で書く。https の URL では `/` と同じ区切りだが、パスとしてはただの文字なので全体が 1 つの名前になり、
 * 続く `/../` で消える。URL の側では `/../` は手前に足した `_` を消すだけで、配信元のパスは残る
 */
export function pyodidePackageUrl(cdnUrl: string, fileName: string): string {
  return `${cdnUrl.replaceAll('/', '\\')}_/../${fileName}`;
}

/**
 * `pyodide-lock.json` の追加ライブラリの `file_name` を、配信元の絶対 URL に書き換える (`pyodidePackageUrl`)。相対のままだと、
 * Pyodide は本体と同じ場所 (自分の配信物。追加ライブラリは無い) へ探しに行く。ほかの項目は変えない。
 * 版が `version` と違う lock file と、ただのファイル名でない `file_name` は投げる (ビルドを止める)
 */
export function rewritePyodideLock(lockJson: string, version: string, cdnUrl: string): string {
  const lock = JSON.parse(lockJson) as {
    info: { version: string };
    packages: Record<string, { file_name: string }>;
  };
  if (lock.info.version !== version) {
    throw new Error(`[pyodide] pyodide-lock.json is for ${lock.info.version}, expected ${version}`);
  }
  const packages = Object.fromEntries(
    Object.entries(lock.packages).map(([name, entry]) => {
      if (!/^[\w.+-]+$/.test(entry.file_name)) {
        throw new Error(`[pyodide] unexpected file_name of ${name} in pyodide-lock.json: ${entry.file_name}`);
      }
      return [name, { ...entry, file_name: pyodidePackageUrl(cdnUrl, entry.file_name) }];
    })
  );
  return JSON.stringify({ ...lock, packages });
}

/** Pyodide の版・ライセンス・ソースの在処 (MPL-2.0 の配布の条件) と、書き換えたファイル */
export function pyodideNotice(version: string): string {
  return [
    `Pyodide ${version}`,
    'License: Mozilla Public License 2.0 (https://www.mozilla.org/MPL/2.0/)',
    `The files in this directory are copies of the npm package pyodide@${version}.`,
    'pyodide-lock.json is modified: file_name of each package points to the Pyodide CDN. The other files are unmodified.',
    `Source code: https://github.com/pyodide/pyodide/tree/${version}`,
    `npm package: https://www.npmjs.com/package/pyodide/v/${version}`,
    '',
  ].join('\n');
}
