/**
 * 実行系がアプリの配信物の中に置くファイルの場所 (#897)。
 *
 * - runner のページ: JS / TS と Python と p5.js の runner は、opaque origin の sandbox iframe に `src=` で読ませる
 *   同じ origin の静的なページ (`executors/runnerPages.ts` が中身を作り、`vite.ts` の `runnerPagesPlugin` が
 *   ビルドで出し、dev サーバでは配る)。言語ごとにディレクトリを分けるのは、`_headers` の規則で
 *   ページごとの CSP を掛けるため (editor の `config/deliveryHeaders.ts`)
 * - Pyodide の本体: Python の runner のページの下の、版の付いたディレクトリ (#1414)
 * - Wasmer の worker: C / C++ の実行系の Worker (`executors/c/clangWorker.ts`) と、その中から起こす Wasmer の
 *   worker のチャンクは、アプリの assetsDir の下の `WASM_RUNTIME_DIR` に出す (ファイル名の hash はそのまま)。
 *   Wasmer の glue が `new Function` を使うので、このディレクトリにだけ `'unsafe-eval'` を足す
 *
 * ここはブラウザのコード (SandboxRunner / PythonRunner) と、ビルド時のコード (`vite.ts`・editor の
 * `deliveryHeaders.ts`) の両方が読む。重い依存を足さない。
 */

/** runner のページの種類 */
export type RunnerPageKind = 'js' | 'python' | 'p5';

/** runner のページのディレクトリ (配信物の直下から。末尾の `/` なし)。iframe はこのディレクトリの URL を読む */
export const RUNNER_PAGE_DIRS: Readonly<Record<RunnerPageKind, string>> = Object.freeze({
  js: 'runner/js',
  python: 'runner/python',
  p5: 'runner/p5',
});

/**
 * Pyodide の本体を置くディレクトリの名前 (Python の runner のページから見た相対パス。末尾の `/` なし)。版を入れ、版を変えたときに
 * 古いキャッシュを読まない。配信は長いキャッシュ (`immutable`) を付けるので、**同じ版のまま中身を変えるなら名前も変える**
 */
export function pyodideDirName(version: string): string {
  return `pyodide-${version}`;
}

/** Pyodide の本体を置くディレクトリ (配信物の直下から。末尾の `/` なし) */
export function pyodideDir(version: string): string {
  return `${RUNNER_PAGE_DIRS.python}/${pyodideDirName(version)}`;
}

/** Wasmer の worker を置く、アプリの assetsDir の下のディレクトリ名 */
export const WASM_RUNTIME_DIR = 'wasm-runtime';

/**
 * `WASM_RUNTIME_DIR` に出す Worker のチャンク名 (rolldown の chunk の name)。C / C++ の実行系の Worker と、
 * @wasmer/sdk の worker と、その worker が import する glue
 */
export const WASM_RUNTIME_CHUNK_NAMES: readonly string[] = ['clangWorker', 'browser-worker', 'wasmer_sdk_js'];

/**
 * ビルドが決めた runner のページの URL。`vite.ts` の `runnerPagesPlugin` が `define` で入れる
 * (`?v=` に runner のスクリプトの hash を付け、古い runner のページが HTTP のキャッシュから新しい親と組まないようにする)。
 * Vite を通らない実行 (ユニットテスト) では未定義
 */
declare const __TC_RUNNER_PAGES__: Readonly<Record<RunnerPageKind, string>> | undefined;

/** iframe に読ませる runner のページの URL (同じ origin の絶対パス) */
export function runnerPageUrl(kind: RunnerPageKind): string {
  const built = typeof __TC_RUNNER_PAGES__ === 'undefined' ? undefined : __TC_RUNNER_PAGES__;
  return built?.[kind] ?? `/${RUNNER_PAGE_DIRS[kind]}/`;
}
