/**
 * 実行系が外から取りに行く配信元と、それを動かすのに要る配信ヘッダ。
 *
 * 値の正本はここに置く。アプリ側の配信ヘッダ (CSP の許可) は、ここから import して組み立てる。
 * 実行系の取得元を変えたら、アプリの CSP も同じ値で変わる (片方だけ変わって実行が CSP で止まらないようにする)。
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
