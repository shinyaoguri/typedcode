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

/**
 * clang の配信物の配信元 (Cloudflare R2)。`executors/c/CExecutor.ts` の URL も、アプリの CSP もここから作る。
 * 配信物は npm の `@yowasp/clang` から作る clang の bundle で、`llvm.wasm` と `usr/…` の sysroot を 1 つにまとめた tar
 * (形式は `executors/c/clangBundle.ts`。ADR-0067)
 */
export const CLANG_ASSETS_ORIGIN = 'https://assets.typedcode.dev';

/** `@yowasp/clang` の版と圧縮後 SHA-256 の先頭 16 桁と、展開後・圧縮後の大きさ。scripts/clang-asset.mjs が配信を確かめてから一緒に更新する。 */
export const CLANG_VERSION = '22.0.0-git20695-13';
const CLANG_BR_HASH = 'ad8908dff067c0cc';
/**
 * 展開後の bundle (tar) のバイト数 (#1069)。取得の進捗の分母で、分子はブラウザが展開した本文の累積量。
 * `Content-Length` は Brotli の圧縮後の量なので分母に使わない (割ると途中で 100% を超える)
 */
export const CLANG_BUNDLE_SIZE = 104033280;
/**
 * 圧縮後の本文のバイト数 (#1527)。利用者が実際に通信する量で、読み込みの表示に出す。ブラウザは圧縮後の受信量を
 * 渡さないので、進捗の分母には使わない
 */
export const CLANG_TRANSFER_SIZE = 20146441;

/**
 * 同じ版の再圧縮でも別キーにする。末尾の .bin は Cloudflare の標準キャッシュ対象 (#1062)。キーの名前は旧形式の webc
 * (`wasm/clang-<版>-<ハッシュ>.br.bin`。旧版のアプリが読む) と分けて `clang-bundle-` で始める
 */
export function clangBundleUrl(version: string, hash: string): string {
  return `${CLANG_ASSETS_ORIGIN}/wasm/clang-bundle-${version}-${hash}.br.bin`;
}

/** CExecutor の GET と editor の SEB 調査ページの HEAD が同じ URL を使う。展開はブラウザに任せる。 */
export const CLANG_BUNDLE_URL = clangBundleUrl(CLANG_VERSION, CLANG_BR_HASH);

/**
 * cross-origin isolation のヘッダ。Wasmer と Python の SharedArrayBuffer のため (ADR-0041 / ADR-0056)。
 * dev サーバ (`server.headers`) も同じものを付ける
 */
export const CROSS_ORIGIN_ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'credentialless',
} as const;

/**
 * Pyodide の版の正本。本体は npm の `pyodide` (package.json で同じ版に固定) から自分の配信物に置く (#1414。`deliveryPaths.ts` の
 * `pyodideDir`)。npm の版と食い違えばビルドが止まる (`vite.ts` の `readPyodideLibrary`)。v0.27.0 は据え置き
 */
export const PYODIDE_VERSION = '0.27.0';

/**
 * Pyodide の追加ライブラリ (micropip・numpy など。npm の `pyodide` には入っていない) の配信元。本体はここから読まない (#1414)。
 * 配信する lock file の URL (`executors/python/pyodideLibrary.ts`) と、Python の runner の CSP の許可をここから作る
 */
export const PYODIDE_CDN_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;

/** import から拾ったパッケージを micropip で入れるときの取得先 (PyPI の API と配布物)。Python の runner の CSP の許可に使う */
export const PYPI_ORIGINS: readonly string[] = ['https://pypi.org', 'https://files.pythonhosted.org'];

/**
 * JS / TS の runner のページの CSP (#290 / ADR-0041 / #897。`executors/sandbox/runnerDocument.ts`)。runner のスクリプト
 * ('self')・Worker の中の AsyncFunction ('unsafe-eval')・自分が作る Worker (`blob:` と、`blob:` の Worker が起きない
 * WebKit のための `data:`。#1574) だけを許し、通信は許さない。
 * ここに許可を足すときは ADR-0041 を更新する
 */
export const SANDBOX_RUNNER_CSP =
  "default-src 'none'; script-src 'self' 'unsafe-eval' blob: data:; worker-src blob: data:; connect-src 'none'";

/**
 * Python の runner のページの CSP (#719 / ADR-0056 / #897。`executors/python/pythonRunnerDocument.ts`)。`'unsafe-eval'` を
 * 付けず、スクリプトは自分の配信物と `blob:`・`data:` (Worker と、Worker が読む Pyodide のスクリプト。`data:` は #1574) だけ、通信は追加ライブラリの配信元と PyPI だけ。`connect-src` に `'self'` は入れない
 * (#1499): 実行コードから自分の配信元へ要求を送らせない。Pyodide の本体は親が読んで渡す (`executors/python/pyodideFiles.ts`)。
 * ここに許可を足すときは ADR-0056 を更新する
 */
export const PYTHON_RUNNER_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval' blob: data:",
  'worker-src blob: data:',
  `connect-src ${[PYODIDE_CDN_URL, ...PYPI_ORIGINS].join(' ')}`,
].join('; ');

/**
 * p5.js の runner のページの CSP (#1295 / ADR-0706。`executors/p5/p5RunnerDocument.ts`)。
 *
 * - `script-src`: runner のスクリプトと p5 本体 ('self')、学習者のコード (blob:)。`'unsafe-eval'` は要らない (実測)
 * - `style-src 'unsafe-inline'`: p5 の DOM の部品とスケッチが付ける style 属性・`<style>`
 * - `img-src` / `connect-src`: iframe の中で作った Blob と data URL だけ。外の URL は許さない
 *
 * WebRTC は `connect-src` の対象外で、CSP の `webrtc 'block'` は Chromium が解さない (実測。159)。runner のスクリプトが
 * コードを読む前に入口 (`RTCPeerConnection` など) を消して止める。
 * iframe 自身が外のページへ移ることは、この CSP ではなくアプリのページの `frame-src` が止める。ここに許可を足すときは
 * ADR-0706 を更新する
 */
export const P5_RUNNER_CSP =
  "default-src 'none'; script-src 'self' blob:; style-src 'unsafe-inline'; img-src blob: data:; connect-src blob:";

/**
 * p5.js の runner のディレクトリの応答に付ける CORS のヘッダ (#1318)。runner は opaque origin なので、p5 本体を CORS で
 * 読まないと、p5 の中で投げられた例外の理由と位置をブラウザが伏せる (`Script error.`)。誰でも取れる静的なファイルで、
 * Cookie も使わないので `*` でよい。iframe の sandbox と、スケッチに許す通信先 (上の CSP) は広がらない
 */
export const P5_RUNNER_CORS_HEADERS = { 'Access-Control-Allow-Origin': '*' } as const;
