/**
 * code-runtime を取り込むアプリ (editor、author) の Vite 設定のうち、実行系 (Wasmer の C / C++ 実行系) のためのもの。
 *
 * アプリの `vite.config.ts` は、この補助を **相対パスで** 読む (`../code-runtime/vite.ts`)。
 * ワークスペースのパッケージ名 (`@typedcode/code-runtime/vite`) で読むと、設定ファイルの読み込みの段階で
 * 外部の依存として扱われ、TypeScript のまま Node に渡って読めなくなるおそれがある。
 */

import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';
import wasm from 'vite-plugin-wasm';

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

/** `build.rollupOptions.output.codeSplitting.groups` の 1 要素 */
export interface CodeSplittingGroup {
  name: string;
  test: RegExp;
}

/**
 * アプリの Vite 設定へ足す、実行系のための設定。アプリは該当のキーへそのまま (または既存の設定と合わせて) 渡す:
 *
 * ```ts
 * const runtime = codeRuntimeViteConfig();
 * defineConfig({
 *   plugins: [...runtime.plugins, ...],
 *   resolve: { alias: { ...runtime.alias } },
 *   worker: runtime.worker,
 *   optimizeDeps: runtime.optimizeDeps,
 *   build: { rollupOptions: { output: { codeSplitting: { groups: [...runtime.codeSplittingGroups] } } } },
 * });
 * ```
 */
export function codeRuntimeViteConfig() {
  return {
    /** `.wasm` を ES module として import できるようにする (vite-plugin-wasm。editor が従来から入れていたもの) */
    plugins: [wasm()] as Plugin[],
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
  };
}
