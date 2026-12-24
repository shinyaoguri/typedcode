/**
 * shared ライブラリ用のデバッグログ。
 *
 * shared はブラウザ (Vite) と Node (verify-cli) の両方で動くため、`import.meta.env`
 * のような環境固有の gating が使えない。代わりにモジュールレベルのフラグで制御し、
 * **デフォルトは off** にして本番ビルド・CLI のコンソールを汚さない。
 *
 * 開発時にトレースを見たいホスト (editor の dev サーバなど) が起動時に
 * `setSharedDebug(true)` で有効化する。警告・エラーは本番でも見たいので
 * `console.warn` / `console.error` を直接使うこと (本番の端末の console に残るので、答案の本文・開始トークン・鍵は渡さない。#1337)。
 */
let enabled = false;

export function setSharedDebug(on: boolean): void {
  enabled = on;
}

export function sharedDebugLog(...args: unknown[]): void {
  if (enabled) {
    // eslint-disable-next-line no-console
    console.log(...args);
  }
}
