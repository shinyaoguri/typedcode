/**
 * runner のページ (JS / TS・Python・p5.js の runner を opaque origin の sandbox iframe に `src=` で読ませる、同じ origin の
 * 静的なページ) の中身を組み立てる (#897)。
 *
 * ビルドと dev サーバ (`vite.ts` の `runnerPagesPlugin`) だけが読む。ブラウザのコード (SandboxRunner / PythonRunner) は
 * `deliveryPaths.ts` の `runnerPageUrl` で URL だけを読み、Worker のソースの文字列をバンドルに持たない。
 *
 * 1 つのページは `<dir>/index.html` と `<dir>/runner-<hash>.js` (classic script 1 本) の 2 ファイル (p5.js は、改変しない
 * p5 本体とそのライセンス文・ソースの在処を加えた 5 ファイル。Python は、Pyodide の本体の 5 ファイルとソースの在処を版の付いた
 * ディレクトリに加える。#1414):
 * - HTML は CSP の `<meta>` を持ち、スクリプトを相対パスで 1 本だけ読む。inline script は持たない
 *   (ページの CSP の script-src は `'self'` で、`'unsafe-inline'` を許さない)
 * - スクリプトは Worker のソースの文字列定数 (`SANDBOX_WORKER_SOURCE` など) を埋め込んだ静的なもので、run ごとに
 *   変わる値 (run / runner の ID) は持たない (親が postMessage で渡す)。名前に中身の hash を入れ、親が iframe に
 *   読ませる URL にも `?v=<hash>` を付けるので、キャッシュに残った古い runner が新しい親と組まない
 * - CSP は `<meta>` と、配信の `_headers` の runner のディレクトリの規則 (editor の `config/deliveryHeaders.ts`) の
 *   両方で同じ値 (正本は `origins.ts`) を渡す (Pages が `/*` の CSP を外して付け直すのに失敗しても、ページ自身の CSP が効く)
 */

import { pyodideDir, RUNNER_PAGE_DIRS, type RunnerPageKind } from '../deliveryPaths.js';
import { P5_RUNNER_CSP, PYODIDE_CDN_URL, PYTHON_RUNNER_CSP, SANDBOX_RUNNER_CSP } from '../origins.js';
import { buildP5RunnerScript } from './p5/p5RunnerDocument.js';
import {
  PYODIDE_FILE_NAMES,
  PYODIDE_FILE_TYPES,
  type PyodideLibrary,
  pyodideNotice,
  rewritePyodideLock,
} from './python/pyodideLibrary.js';
import { buildPythonRunnerScript } from './python/pythonRunnerDocument.js';
import { buildSandboxRunnerScript } from './sandbox/runnerDocument.js';

/** runner のページの CSP (正本は `origins.ts`) */
export const RUNNER_PAGE_CSP: Readonly<Record<RunnerPageKind, string>> = Object.freeze({
  js: SANDBOX_RUNNER_CSP,
  python: PYTHON_RUNNER_CSP,
  p5: P5_RUNNER_CSP,
});

/** 配信物に置く p5 の配布物 (npm の `p5`。版は code-runtime の package.json で固定)。中身は変えない */
export interface P5Library {
  version: string;
  /** `lib/p5.min.js` */
  script: string;
  /** `license.txt` (LGPL-2.1) */
  license: string;
}

/** p5 本体のファイル名 (版を入れ、版を変えたときに古いキャッシュを読まない) */
export function p5FileName(version: string): string {
  return `p5-${version}.min.js`;
}

/** p5 の版・ライセンス・ソースの在処 (LGPL-2.1 の配布の条件) */
function p5Notice(version: string): string {
  return [
    `p5.js ${version} (${p5FileName(version)})`,
    'License: GNU Lesser General Public License v2.1 (p5-license.txt)',
    `This file is an unmodified copy of lib/p5.min.js from the npm package p5@${version}.`,
    `Source code: https://github.com/processing/p5.js/tree/v${version}`,
    `npm package: https://www.npmjs.com/package/p5/v/${version}`,
    '',
  ].join('\n');
}

function p5LibraryFiles(dir: string, p5: P5Library): RunnerPageFile[] {
  const text = 'text/plain; charset=utf-8';
  return [
    {
      fileName: `${dir}/${p5FileName(p5.version)}`,
      source: p5.script,
      contentType: 'text/javascript; charset=utf-8',
    },
    { fileName: `${dir}/p5-license.txt`, source: p5.license, contentType: text },
    { fileName: `${dir}/p5-notice.txt`, source: p5Notice(p5.version), contentType: text },
  ];
}

/** Pyodide の本体のファイル。lock file だけは、追加ライブラリの場所を配信元の絶対 URL に書き換える (#1414) */
function pyodideFiles({ version, files }: PyodideLibrary): RunnerPageFile[] {
  const dir = pyodideDir(version);
  return [
    ...PYODIDE_FILE_NAMES.map((name) => ({
      fileName: `${dir}/${name}`,
      source:
        name === 'pyodide-lock.json'
          ? rewritePyodideLock(new TextDecoder().decode(files[name]), version, PYODIDE_CDN_URL)
          : files[name],
      contentType: PYODIDE_FILE_TYPES[name],
      cors: true,
    })),
    {
      fileName: `${dir}/pyodide-notice.txt`,
      source: pyodideNotice(version),
      contentType: 'text/plain; charset=utf-8',
    },
  ];
}

/** 配信物に置く 1 ファイル */
export interface RunnerPageFile {
  /** 配信物の直下からのパス */
  fileName: string;
  source: string | Uint8Array;
  contentType: string;
  /** opaque origin の runner の Worker が fetch で読む (dev サーバが CORS を許す。本番は `deliveryHeaders.ts` の規則) */
  cors?: boolean;
}

/** 1 つの runner のページ */
export interface RunnerPage {
  kind: RunnerPageKind;
  /** 親が iframe に読ませる URL (`base` からの絶対パス。`?v=` 付き) */
  url: string;
  files: RunnerPageFile[];
}

/** runner のページの HTML。`scriptFileName` はページと同じディレクトリのスクリプト */
export function buildRunnerPageHtml(kind: RunnerPageKind, scriptFileName: string): string {
  if (!/^[\w.-]+\.js$/.test(scriptFileName)) throw new Error(`[runner-pages] bad script file name: ${scriptFileName}`);
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${RUNNER_PAGE_CSP[kind]}">` +
    // p5.js は描画をページの端から置く (ほかの runner は隠れたページで、見た目を持たない)
    (kind === 'p5' ? '<style>html,body{margin:0}canvas{display:block}</style>' : '') +
    `</head><body><script src="./${scriptFileName}"></script></body></html>\n`
  );
}

/**
 * 全種類の runner のページを組み立てる。`hash` はスクリプトの中身から短い識別子を作る関数 (ビルドでは sha256)、
 * `p5` と `pyodide` は配る配布物、`base` はアプリの base (`/`)
 */
export function buildRunnerPages(
  hash: (text: string) => string,
  p5: P5Library,
  pyodide: PyodideLibrary,
  base = '/'
): RunnerPage[] {
  const root = base.endsWith('/') ? base : `${base}/`;
  const scripts: Readonly<Record<RunnerPageKind, string>> = {
    js: buildSandboxRunnerScript(),
    python: buildPythonRunnerScript(pyodide.version),
    p5: buildP5RunnerScript(p5FileName(p5.version)),
  };
  return (Object.keys(RUNNER_PAGE_DIRS) as RunnerPageKind[]).map((kind) => {
    const dir = RUNNER_PAGE_DIRS[kind];
    const script = scripts[kind];
    const version = hash(script);
    const scriptFileName = `runner-${version}.js`;
    return {
      kind,
      url: `${root}${dir}/?v=${version}`,
      files: [
        {
          fileName: `${dir}/index.html`,
          source: buildRunnerPageHtml(kind, scriptFileName),
          contentType: 'text/html; charset=utf-8',
        },
        { fileName: `${dir}/${scriptFileName}`, source: script, contentType: 'text/javascript; charset=utf-8' },
        ...(kind === 'p5' ? p5LibraryFiles(dir, p5) : []),
        ...(kind === 'python' ? pyodideFiles(pyodide) : []),
      ],
    };
  });
}
