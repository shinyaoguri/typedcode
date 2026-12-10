/**
 * 実行系が外から取りに行く配信元と、それを動かすのに要る配信ヘッダ (runner のページの CSP を含む)。
 *
 * 値の正本はここに置く。アプリ側の配信ヘッダ (editor の `config/deliveryHeaders.ts` の CSP と `_headers` の規則) は、
 * ここから import して組み立てる。実行系の取得元を変えたら、アプリの CSP も同じ値で変わる (片方だけ変わって実行が
 * CSP で止まらないようにする)。
 *
 * このファイルは相対の import を持たない: アプリの `vite.config.ts` が (deliveryHeaders.ts 経由で) パッケージ名で読み、
 * 設定の読み込みでは外部の依存として Node がそのまま読む (TypeScript の型を外すだけで、`./x.js` を `./x.ts` に解決しない)。
 */

/** clang の webc の配信元 (Cloudflare R2)。`executors/c/CExecutor.ts` の URL も、アプリの CSP もここから作る */
export const CLANG_ASSETS_ORIGIN = 'https://assets.typedcode.dev';

/**
 * cross-origin isolation のヘッダ。Wasmer と Python の SharedArrayBuffer のため (ADR-0041 / ADR-0056)。
 * dev サーバ (`server.headers`) も同じものを付ける
 */
export const CROSS_ORIGIN_ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
} as const;

/** Pyodide の配信元 (indexURL)。Python の runner の CSP の許可もここから作る。v0.27.0 は据え置き */
export const PYODIDE_CDN_URL = 'https://cdn.jsdelivr.net/pyodide/v0.27.0/full/';

/** import から拾ったパッケージを micropip で入れるときの取得先 (PyPI の API と配布物)。Python の runner の CSP の許可に使う */
export const PYPI_ORIGINS: readonly string[] = ['https://pypi.org', 'https://files.pythonhosted.org'];

/**
 * JS / TS の runner のページの CSP (#290 / ADR-0041 / #897。`executors/sandbox/runnerDocument.ts`)。runner のスクリプト
 * ('self')・Worker の中の AsyncFunction ('unsafe-eval')・Blob の Worker だけを許し、通信は許さない。
 * ここに許可を足すときは ADR-0041 を更新する
 */
export const SANDBOX_RUNNER_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-eval' blob:; worker-src blob:; connect-src 'none'";

/**
 * Python の runner のページの CSP (#719 / ADR-0056 / #897。`executors/python/pythonRunnerDocument.ts`)。`'unsafe-eval'` を
 * 付けず、通信は Pyodide の配信元と PyPI だけ。ここに許可を足すときは ADR-0056 を更新する
 */
export const PYTHON_RUNNER_CSP = [
  "default-src 'none'",
  `script-src 'self' 'wasm-unsafe-eval' blob: ${PYODIDE_CDN_URL}`,
  'worker-src blob:',
  `connect-src ${[PYODIDE_CDN_URL, ...PYPI_ORIGINS].join(' ')}`,
].join('; ');
