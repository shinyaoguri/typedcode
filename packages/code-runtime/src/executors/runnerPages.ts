/**
 * runner のページ (JS / TS と Python の runner を opaque origin の sandbox iframe に `src=` で読ませる、同じ origin の
 * 静的なページ) の中身を組み立てる (#897)。
 *
 * ビルドと dev サーバ (`vite.ts` の `runnerPagesPlugin`) だけが読む。ブラウザのコード (SandboxRunner / PythonRunner) は
 * `deliveryPaths.ts` の `runnerPageUrl` で URL だけを読み、Worker のソースの文字列をバンドルに持たない。
 *
 * 1 つのページは `<dir>/index.html` と `<dir>/runner-<hash>.js` (classic script 1 本) の 2 ファイル:
 * - HTML は CSP の `<meta>` を持ち、スクリプトを相対パスで 1 本だけ読む。inline script は持たない
 *   (ページの CSP の script-src は `'self'` で、`'unsafe-inline'` を許さない)
 * - スクリプトは Worker のソースの文字列定数 (`SANDBOX_WORKER_SOURCE` など) を埋め込んだ静的なもので、run ごとに
 *   変わる値 (run / runner の ID) は持たない (親が postMessage で渡す)。名前に中身の hash を入れ、親が iframe に
 *   読ませる URL にも `?v=<hash>` を付けるので、キャッシュに残った古い runner が新しい親と組まない
 * - CSP は `<meta>` と、配信の `_headers` の runner のディレクトリの規則 (editor の `config/deliveryHeaders.ts`) の
 *   両方で同じ値 (正本は `origins.ts`) を渡す (Pages が `/*` の CSP を外して付け直すのに失敗しても、ページ自身の CSP が効く)
 */

import { RUNNER_PAGE_DIRS, type RunnerPageKind } from '../deliveryPaths.js';
import { PYTHON_RUNNER_CSP, SANDBOX_RUNNER_CSP } from '../origins.js';
import { buildPythonRunnerScript } from './python/pythonRunnerDocument.js';
import { buildSandboxRunnerScript } from './sandbox/runnerDocument.js';

/** runner のページの CSP (正本は `origins.ts`) */
export const RUNNER_PAGE_CSP: Readonly<Record<RunnerPageKind, string>> = Object.freeze({
  js: SANDBOX_RUNNER_CSP,
  python: PYTHON_RUNNER_CSP,
});

const RUNNER_SCRIPT_BUILDERS: Readonly<Record<RunnerPageKind, () => string>> = Object.freeze({
  js: () => buildSandboxRunnerScript(),
  python: () => buildPythonRunnerScript(),
});

/** 配信物に置く 1 ファイル */
export interface RunnerPageFile {
  /** 配信物の直下からのパス */
  fileName: string;
  source: string;
  contentType: string;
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
    `</head><body><script src="./${scriptFileName}"></script></body></html>\n`
  );
}

/**
 * 全種類の runner のページを組み立てる。`hash` はスクリプトの中身から短い識別子を作る関数 (ビルドでは sha256)、
 * `base` はアプリの base (`/`)
 */
export function buildRunnerPages(hash: (text: string) => string, base = '/'): RunnerPage[] {
  const root = base.endsWith('/') ? base : `${base}/`;
  return (Object.keys(RUNNER_PAGE_DIRS) as RunnerPageKind[]).map((kind) => {
    const dir = RUNNER_PAGE_DIRS[kind];
    const script = RUNNER_SCRIPT_BUILDERS[kind]();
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
      ],
    };
  });
}
