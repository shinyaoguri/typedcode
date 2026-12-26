/**
 * code-runtime を取り込むアプリ (editor、author) の Vite 設定のうち、実行系 (Wasmer の C / C++ 実行系と、
 * JS / TS・Python・p5.js の runner のページ) のためのもの。
 *
 * アプリの `vite.config.ts` は、この補助を **相対パスで** 読む (`../code-runtime/vite.ts`)。
 * ワークスペースのパッケージ名 (`@typedcode/code-runtime/vite`) で読むと、設定ファイルの読み込みの段階で
 * 外部の依存として扱われ、TypeScript のまま Node に渡って読めなくなるおそれがある。
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Connect, Plugin } from 'vite';
import wasm from 'vite-plugin-wasm';
import { WASM_RUNTIME_CHUNK_NAMES, WASM_RUNTIME_DIR } from './src/deliveryPaths.js';
import {
  PYODIDE_FILE_NAMES,
  type PyodideFileName,
  type PyodideLibrary,
} from './src/executors/python/pyodideLibrary.js';
import {
  buildRunnerPages,
  type P5Library,
  RUNNER_PAGE_CSP,
  type RunnerPage,
  type RunnerPageFile,
} from './src/executors/runnerPages.js';
import {
  CLANG_VERSION,
  CROSS_ORIGIN_ISOLATION_HEADERS,
  P5_RUNNER_CORS_HEADERS,
  PYODIDE_VERSION,
} from './src/origins.js';
import { runtimeLicenseEntries } from './src/runtimeLicenses.js';

// @wasmer/sdk (0.19 以降) は worker と、worker が動的 import する SDK 本体 (wasm-bindgen の glue) を
// `new URL('./browser-worker.js', import.meta.url)` / `new URL('../pkg/wasmer_sdk_js.js', import.meta.url)`
// で自分で解決する。本番ビルドの Vite はこれを「中身を触らない静的アセット」としてコピーするので、
// そのファイルが持つ相対 import (`./node-compat.js` や `./snippets/.../inline0.js`) が dist に
// 存在せず、worker の起動で 404 になる。ビルド時だけこの 2 か所を、依存をバンドルしたチャンクの
// URL に置き換える (#364):
// - worker は `?worker&url` (自己完結した worker チャンク。export は要らない)
// - SDK 本体は worker が `default` と `ThreadPoolWorker` を import して使うので、export を残す
//   必要がある。`?worker&url` は export を落とすため、`preserveSignature` 付きのチャンクとして
//   emit して `import.meta.ROLLUP_FILE_URL_*` で参照する
// dev サーバは node_modules をそのまま配信して相対 import が解決するので触らない。
const WASMER_SDK_WORKER_EXPR = 'new URL("./browser-worker.js", import.meta.url)';
const WASMER_SDK_GLUE_EXPR = 'new URL("../pkg/wasmer_sdk_js.js", import.meta.url)';

export function wasmerSdkBundledWorkers(): Plugin {
  return {
    name: 'wasmer-sdk-bundled-workers',
    apply: 'build',
    enforce: 'pre',
    async transform(code, id) {
      if (!/[\\/]@wasmer[\\/]sdk[\\/]dist[\\/]index\.js$/.test(id)) return null;
      for (const expr of [WASMER_SDK_WORKER_EXPR, WASMER_SDK_GLUE_EXPR]) {
        if (!code.includes(expr)) {
          // SDK の更新で書き方が変わったら、壊れた worker を黙って出さずにビルドを止める
          throw new Error(`[wasmer-sdk-bundled-workers] pattern not found in @wasmer/sdk: ${expr}`);
        }
      }
      const glue = await this.resolve('../pkg/wasmer_sdk_js.js', id);
      if (!glue) throw new Error('[wasmer-sdk-bundled-workers] cannot resolve @wasmer/sdk glue module');
      const ref = this.emitFile({ type: 'chunk', id: glue.id, preserveSignature: 'strict' });
      const out = code
        .replace(WASMER_SDK_WORKER_EXPR, 'new URL(__wasmerSdkWorkerUrl, import.meta.url)')
        .replace(WASMER_SDK_GLUE_EXPR, `new URL(import.meta.ROLLUP_FILE_URL_${ref}, import.meta.url)`);
      return { code: `import __wasmerSdkWorkerUrl from "./browser-worker.js?worker&url";\n${out}`, map: null };
    },
  };
}

/** runner のスクリプトの名前と URL の `?v=` に入れる、中身の hash */
function contentHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/** node_modules の p5 のディレクトリ */
function p5PackageDir(): string {
  return dirname(createRequire(import.meta.url).resolve('p5/package.json'));
}

/** node_modules の p5 の版 */
function p5Version(): string {
  return (JSON.parse(readFileSync(`${p5PackageDir()}/package.json`, 'utf-8')) as { version: string }).version;
}

/** node_modules の p5 (版は package.json で固定) を、配信物にそのまま置くために読む */
export function readP5Library(): P5Library {
  // p5 は `exports` を持たないので、パッケージの中のファイルをそのまま指せる
  const require = createRequire(import.meta.url);
  const read = (file: string): string => readFileSync(require.resolve(`p5/${file}`), 'utf-8');
  return { version: p5Version(), script: read('lib/p5.min.js'), license: read('license.txt') };
}

/**
 * node_modules の pyodide を、配信物に置くために読む (#1414)。版が `origins.ts` の `PYODIDE_VERSION` (配信のパス・追加ライブラリの
 * 配信元の版) と違えば投げる (本体と追加ライブラリの版が食い違う配信物を黙って出さない)
 */
export function readPyodideLibrary(expectedVersion: string = PYODIDE_VERSION): PyodideLibrary {
  const require = createRequire(import.meta.url);
  const read = (file: string): Buffer => readFileSync(require.resolve(`pyodide/${file}`));
  const { version } = JSON.parse(read('package.json').toString('utf-8')) as { version: string };
  if (version !== expectedVersion) {
    throw new Error(
      `[runner-pages] npm pyodide is ${version}, but PYODIDE_VERSION in origins.ts is ${expectedVersion}`
    );
  }
  const files = {} as Record<PyodideFileName, Uint8Array>;
  for (const name of PYODIDE_FILE_NAMES) files[name] = read(name);
  return { version, files };
}

/** dev サーバで runner のページのファイルを返す middleware (パスは `base` からの絶対パス) */
export function runnerPagesMiddleware(pages: readonly RunnerPage[], base = '/'): Connect.NextHandleFunction {
  const root = base.endsWith('/') ? base : `${base}/`;
  const routes = new Map<string, { page: RunnerPage; file: RunnerPageFile }>();
  for (const page of pages) {
    for (const file of page.files) {
      const entry = { page, file };
      routes.set(`${root}${file.fileName}`, entry);
      // ディレクトリの URL (親が iframe に読ませる形) は index.html を返す
      if (file.fileName.endsWith('/index.html'))
        routes.set(`${root}${file.fileName.slice(0, -'index.html'.length)}`, entry);
    }
  }
  return (req, res, next) => {
    const path = (req.url ?? '').split(/[?#]/)[0] ?? '';
    const route = routes.get(path);
    if (!route) return next();
    // server.headers (COOP / COEP) の middleware より前で返すので、cross-origin isolation のヘッダもここで付ける
    // (Python の runner は COEP が無いと cross-origin isolated にならない)。CSP と、p5.js の CORS の
    // ヘッダは、本番の `_headers` と同じ値
    res.statusCode = 200;
    const extra = route.page.kind === 'p5' ? P5_RUNNER_CORS_HEADERS : {};
    for (const [name, value] of Object.entries({ ...CROSS_ORIGIN_ISOLATION_HEADERS, ...extra })) {
      res.setHeader(name, value);
    }
    res.setHeader('Content-Security-Policy', RUNNER_PAGE_CSP[route.page.kind]);
    res.setHeader('Content-Type', route.file.contentType);
    if (route.file.cors) res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(route.file.source);
  };
}

/**
 * runner のページ (#897。中身は `src/executors/runnerPages.ts`) を、ビルドでは配信物の直下の `runner/<言語>/` に出し、
 * dev サーバでは同じパスで返す。親 (SandboxRunner / PythonRunner) が iframe に読ませる URL (`?v=` 付き) は
 * `define` の `__TC_RUNNER_PAGES__` で渡す (`src/deliveryPaths.ts` の `runnerPageUrl`)。
 *
 * editor と author の両方のビルドが同じ中身を出す (中身は code-runtime の定数だけから決まる)。editor と author は
 * 別の origin で配る (#858) ので、それぞれ自分の origin の `/runner/` を読む (配信ヘッダの規則は `src/deliveryHeaders.ts`)。
 */
export function runnerPagesPlugin(): Plugin {
  let pages: RunnerPage[] = [];
  let base = '/';
  return {
    name: 'typedcode-runner-pages',
    config(config) {
      base = config.base ?? '/';
      pages = buildRunnerPages(contentHash, readP5Library(), readPyodideLibrary(), base);
      const urls = Object.fromEntries(pages.map((page) => [page.kind, page.url]));
      return { define: { __TC_RUNNER_PAGES__: JSON.stringify(urls) } };
    },
    configureServer(server) {
      server.middlewares.use(runnerPagesMiddleware(pages, base));
    },
    generateBundle() {
      for (const page of pages) {
        for (const file of page.files) this.emitFile({ type: 'asset', fileName: file.fileName, source: file.source });
      }
    },
  };
}

/**
 * Worker のバンドルの出力名。C / C++ の実行系の Worker と Wasmer の worker・glue (`WASM_RUNTIME_CHUNK_NAMES`) だけを
 * `<assetsDir>/wasm-runtime/` に出す (#897)。Wasmer の glue が `new Function` を使うので、配信の `_headers` が
 * このディレクトリにだけ `'unsafe-eval'` を足す (editor の `config/deliveryHeaders.ts`)。名前の hash はそのまま
 */
export function workerFileName(assetsDir: string): (chunk: { name: string }) => string {
  return (chunk) =>
    WASM_RUNTIME_CHUNK_NAMES.includes(chunk.name)
      ? `${assetsDir}/${WASM_RUNTIME_DIR}/[name]-[hash].js`
      : `${assetsDir}/[name]-[hash].js`;
}

/** `build.rolldownOptions.output.codeSplitting.groups` の 1 要素 */
export interface CodeSplittingGroup {
  name: string;
  test: RegExp;
}

/**
 * アプリの Vite 設定へ足す、実行系のための設定。アプリは該当のキーへそのまま (または既存の設定と合わせて) 渡す:
 *
 * ```ts
 * const runtime = codeRuntimeViteConfig({ assetsDir: 'assets' });
 * defineConfig({
 *   plugins: [...runtime.plugins, ...],
 *   resolve: runtime.resolve,
 *   worker: runtime.worker,
 *   optimizeDeps: runtime.optimizeDeps,
 *   build: { rolldownOptions: { output: { codeSplitting: { groups: [...runtime.codeSplittingGroups] } } } },
 * });
 * ```
 */
export function codeRuntimeViteConfig(options: { assetsDir: string }) {
  const fileName = workerFileName(options.assetsDir);
  return {
    /**
     * `.wasm` を ES module として import できるようにする (vite-plugin-wasm。editor が従来から入れていたもの) と、
     * runner のページ (#897)
     */
    plugins: [wasm(), runnerPagesPlugin()] as Plugin[],
    resolve: {
      alias: {
        // @wasmer/sdk の WISP ネットワーク (network mode "wisp" 専用) が読む AGPL-3.0 の
        // wisp-js を、配信物に入れないためローカルの空実装に差し替える。sandbox の
        // ネットワークは使わない (#364)
        '@mercuryworkshop/wisp-js/client': fileURLToPath(
          new URL('./src/executors/c/wispClientStub.ts', import.meta.url)
        ),
      },
    },
    worker: {
      format: 'es' as const,
      // @wasmer/sdk を import するのは C / C++ の実行系の専用 Worker (`executors/c/clangWorker.ts`) だけ (#711)。
      // 本番ビルドの Worker のバンドルにはアプリの `plugins` が掛からない (dev だけ掛かる) ので、SDK の worker と glue の
      // 差し替え (#364) はここで Worker のバンドルに掛ける。SDK の worker pool は Worker の中から起こす nested worker になる
      plugins: (): Plugin[] => [wasmerSdkBundledWorkers()],
      // Wasmer の worker を決まったディレクトリに出す (#897。`workerFileName`)。アプリの `build.assetsDir` と同じ値を渡す
      rolldownOptions: { output: { entryFileNames: fileName, chunkFileNames: fileName } },
    },
    optimizeDeps: {
      exclude: ['@wasmer/sdk'],
    },
    /**
     * `wasmerSdkBundledWorkers` が emit する Wasmer の glue (と、その import 先の pkg/snippets) だけで
     * 1 チャンクにする。自動の分割に任せると、rolldown のランタイムヘルパ (`\0rolldown/runtime.js`) が
     * 依存グラフ次第で glue のチャンクに同居し (#727)、ヘルパを import するエントリ側から glue が
     * static に届いて index.html に modulepreload が載り、not-found を含む全ページが約 190KB の glue を
     * 読む (`production-build.spec.ts` の not-found が見張る)。ランタイムは groups の test に渡って
     * こないので直接は固定できないが、glue をグループに取ると同居先から外れ、独立した
     * `rolldown-runtime` チャンクに戻る。#711 からは SDK を import するのは C / C++ の実行系の Worker のバンドル
     * (上の `worker.plugins`) だけで、メインのグラフには glue が無いが、SDK がメイン側に戻ったときの備えに残す
     */
    codeSplittingGroups: [
      { name: 'wasmer_sdk_js', test: /[\\/]@wasmer[\\/]sdk[\\/]pkg[\\/]wasmer_sdk_js\.js$/ },
    ] as CodeSplittingGroup[],
    /**
     * 外部のソフトウェアのライセンスの一覧 (#1415。app-ui の `vite.ts` の `thirdPartyLicenses`) へ渡す、モジュールとしては見えない分:
     * runner のページに置く p5 と、clang の bundle・Pyodide・p5 に入っているもの
     */
    licenses: {
      packageDirs: [p5PackageDir()],
      entries: runtimeLicenseEntries({ clang: CLANG_VERSION, pyodide: PYODIDE_VERSION, p5: p5Version() }),
    },
  };
}
