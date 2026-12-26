/**
 * 実行系を取り込むアプリ (editor・author) の配信ヘッダの規則のうち、実行系が決める部分 (#897 / #858)。
 *
 * editor と author は別の Pages プロジェクト・別の origin で配り (ADR-0052)、それぞれ自分の `_headers` を持つ
 * (editor の `config/deliveryHeaders.ts`、author の `config/deliveryHeaders.ts`)。アプリのページの CSP (`/*`) はアプリごとに
 * 違う (editor は API と Turnstile を許し、author は許さない) が、実行系の配信物に掛ける規則は同じなので、ここに 1 つだけ置く。
 * author は editor の src を import できない (ADR-0052) ので、共有の置き場はこのパッケージになる。
 *
 * 規則 (`codeRuntimeHeaderRules`。アプリの `/*` の規則の後ろに並べる。Pages は合う規則を上から全部当てる):
 * - runner のページ (`/runner/js/*`・`/runner/python/*`・`/runner/p5/*`): `/*` の CSP を外して (detach)、runner の CSP (`origins.ts` の
 *   `SANDBOX_RUNNER_CSP` / `PYTHON_RUNNER_CSP` / `P5_RUNNER_CSP`) を付ける。runner は opaque origin の sandbox iframe に `src=` で読ませるので、
 *   親の CSP ではなくこの応答の CSP を受ける。Pages は同じ名前のヘッダを重ねると両方を送り、2 つの CSP が両方効く
 *   (runner の `'unsafe-eval'` が親の CSP で塞がれる) ので、必ず外してから付ける。p5.js だけは CORS のヘッダも付ける
 *   (p5 本体を CORS で読む。`origins.ts` の `P5_RUNNER_CORS_HEADERS`)
 * - Wasmer の worker (`/<assetsDir>/wasm-runtime/*`): `/*` の CSP を外して、アプリの CSP の script-src に `'unsafe-eval'`
 *   だけを足したものを付ける。C / C++ の実行系の Worker と、その中から起こす Wasmer の worker は同じ origin の URL の
 *   worker なので自分の応答の CSP を受け、Wasmer の glue (wasm-bindgen) が `new Function` を使う
 * - Pyodide の本体 (`/runner/python/pyodide-<版>/*`。#1414): runner の中の Worker は opaque origin なので、wasm・標準ライブラリ・
 *   lock file の fetch は `Origin: null` の CORS の要求になる。どの origin からも読めるようにし (認証の無い公開の静的なファイル)、
 *   版がパスに入るので長くキャッシュさせる。Pages は両方のヘッダを既定で付けるので、外してから付ける。CSP・COEP・CORP は
 *   上の規則とアプリの規則のまま
 *
 * アプリが自分の部品の規則に足す値も 1 つここに置く (`withAssetsCache`。#1469)。止めた C / C++ の次の実行は Worker の
 * スクリプトと wasm を `/<assetsDir>/*` から読み直すので、Pages の既定 (毎回サーバに確かめる) のままだと、通信の無い間に始まらない。
 *
 * このファイルは `deliveryPaths.ts` と `origins.ts` をパッケージ名で読む: アプリの `vite.config.ts` の読み込みでは、
 * Node がこのファイルを TypeScript のまま読む (`./x.js` を `./x.ts` に解決しない)。`_headers` の書式の汎用部分は
 * root の `scripts/pages-headers.mjs` (JS なので Node がそのまま読める)。
 */

import { pyodideDir, RUNNER_PAGE_DIRS, WASM_RUNTIME_DIR } from '@typedcode/code-runtime/delivery-paths';
import {
  P5_RUNNER_CORS_HEADERS,
  P5_RUNNER_CSP,
  PYODIDE_VERSION,
  PYTHON_RUNNER_CSP,
  SANDBOX_RUNNER_CSP,
} from '@typedcode/code-runtime/origins';
import { type CspDirectives, type HeaderRule, serializeCsp } from '../../../scripts/pages-headers.mjs';

const CSP_HEADER = 'Content-Security-Policy';

const CACHE_CONTROL_HEADER = 'Cache-Control';

/**
 * アプリの部品 (`/<assetsDir>/*`。名前に中身のハッシュが入る) のキャッシュ (#1469)。1 日はサーバに確かめずに使い回せる。
 * 1 年や `immutable` にしない理由は 2 つ。どちらも 1 日で消えるようにする:
 * - Pages は無いファイルの要求に `index.html` を 200 で返す (404.html を置いていないので)。配信の入れ替わりの間に掴みうる
 * - CSP などのヘッダも一緒にキャッシュされる。ヘッダだけを変えると、ファイル名は変わらない
 */
export const ASSETS_CACHE_CONTROL = 'public, max-age=86400';

/** 部品の規則に、キャッシュの値を足す。Pages は `Cache-Control` を既定で付けるので、外してから付ける */
export function withAssetsCache(rule: HeaderRule): HeaderRule {
  return {
    path: rule.path,
    detach: [...rule.detach, CACHE_CONTROL_HEADER],
    headers: { ...rule.headers, [CACHE_CONTROL_HEADER]: ASSETS_CACHE_CONTROL },
  };
}

/** 実行系の規則を作るのに要るアプリの値 */
export interface CodeRuntimeHeaderOptions {
  /** アプリの `build.assetsDir` (Wasmer の worker はその下の `wasm-runtime/` に出る。code-runtime の `vite.ts`) */
  readonly assetsDir: string;
  /** アプリのページの CSP (`/*` の規則の値)。Wasmer の worker の CSP はここから作る */
  readonly appCsp: CspDirectives;
}

/**
 * Wasmer の worker の CSP の directive。アプリの CSP の script-src に `'unsafe-eval'` だけを足す。
 * script-src の無い CSP は投げる (`'unsafe-eval'` を足す先が無く、worker が default-src で止まる配信物を黙って出さない)
 */
export function wasmRuntimeCspDirectives(appCsp: CspDirectives): CspDirectives {
  if (!appCsp.some(([name]) => name === 'script-src')) {
    throw new Error('[delivery-headers] the app CSP has no script-src to add the Wasmer worker exception to');
  }
  return appCsp.map(([name, sources]) =>
    name === 'script-src' ? ([name, [...sources, "'unsafe-eval'"]] as const) : ([name, sources] as const)
  );
}

/** `/*` の CSP を外して、別の CSP を付ける規則。`extra` は一緒に付けるほかのヘッダ */
function replaceCsp(path: string, csp: string, extra: Readonly<Record<string, string>> = {}): HeaderRule {
  return { path, detach: [CSP_HEADER], headers: { [CSP_HEADER]: csp, ...extra } };
}

/** Pyodide の本体の規則 (#1414)。opaque origin の Worker から読め、長くキャッシュさせる */
function pyodideRule(): HeaderRule {
  const headers = {
    'Access-Control-Allow-Origin': '*',
    [CACHE_CONTROL_HEADER]: 'public, max-age=31536000, immutable',
  };
  return { path: `/${pyodideDir(PYODIDE_VERSION)}/*`, detach: Object.keys(headers), headers };
}

/** 実行系の配信物 (runner のページ・Wasmer の worker・Pyodide の本体) の規則。アプリの `/*` の規則の後ろに並べる */
export function codeRuntimeHeaderRules({ assetsDir, appCsp }: CodeRuntimeHeaderOptions): HeaderRule[] {
  if (!/^[\w-]+(\/[\w-]+)*$/.test(assetsDir)) {
    throw new Error(
      `[delivery-headers] assetsDir must be a relative directory without slashes at the ends: ${assetsDir}`
    );
  }
  return [
    replaceCsp(`/${RUNNER_PAGE_DIRS.js}/*`, SANDBOX_RUNNER_CSP),
    replaceCsp(`/${RUNNER_PAGE_DIRS.python}/*`, PYTHON_RUNNER_CSP),
    replaceCsp(`/${RUNNER_PAGE_DIRS.p5}/*`, P5_RUNNER_CSP, P5_RUNNER_CORS_HEADERS),
    replaceCsp(`/${assetsDir}/${WASM_RUNTIME_DIR}/*`, serializeCsp(wasmRuntimeCspDirectives(appCsp))),
    pyodideRule(),
  ];
}
