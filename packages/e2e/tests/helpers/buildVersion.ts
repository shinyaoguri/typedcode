import type { Page } from '@playwright/test';

/**
 * ページの版 (`__APP_VERSION__`) を、タグ付きのビルドの値に差し替える (#1103)。ページを開く前に呼ぶ。
 *
 * dev サーバの版はいつも `dev+<コミット>` で、beta と正式版の画面は出せない。版ごとに本番ビルドを作ると、3 つのアプリの
 * 分だけ重くなる。dev では Vite (`/@vite/env`) が `define` の定数を globalThis に代入し、アプリはそれを読むので、先に
 * 置いた getter がその代入を無視して、決めた版を返す。画面が版をどう読むか (shared の `getBuildInfo`) は本物のまま通る。
 *
 * `TYPEDCODE_VERSION` から `__APP_VERSION__` を作る側 (scripts/app-version.mjs) は app-version.test.mjs が見る。
 */
export async function setBuildVersion(page: Page, version: string): Promise<void> {
  await page.addInitScript((value) => {
    Object.defineProperty(globalThis, '__APP_VERSION__', { configurable: true, get: () => value, set: () => {} });
  }, version);
}
