/**
 * verify (Web) のビルドに、開発者向けの状況ページ (`/status/`。#1506) を含めるかを、ビルド時の環境変数から決める。
 *
 * verify の vite.config.ts が環境変数 `TYPEDCODE_STATUS_PAGE` を渡して呼ぶ。`true` を渡すのは publish-app.yml の staging の
 * Build step だけで、beta・production・PR プレビューのビルドと、CI の検査のビルドには渡さない (dist にページも、ページのための
 * 配信ヘッダの規則も出ない)。dev サーバでは、この値によらず `/status/` で開ける。
 *
 * - 未指定・空・空白だけ → false (既定)
 * - `true` → true
 * - `false` → false
 * - それ以外 → throw (綴りの誤りで黙ってページを落とさない。ビルドを止める)
 */

/**
 * @param {string | null | undefined} value 環境変数 `TYPEDCODE_STATUS_PAGE` の値
 * @returns {boolean}
 */
export function resolveStatusPage(value) {
  const raw = (value ?? '').trim();
  if (raw === '' || raw === 'false') return false;
  if (raw === 'true') return true;
  throw new Error(
    `TYPEDCODE_STATUS_PAGE の値 ${JSON.stringify(value)} は true / false のどちらでもない (staging のビルドでだけ true を渡す)`
  );
}
