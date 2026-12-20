/**
 * verify (Web) のビルドが staging / beta の checkpoint 鍵を時刻証拠に数えるかを、ビルド時の環境変数から決める
 * (#321 / #845)。
 *
 * verify の vite.config.ts が環境変数 `TYPEDCODE_TRUST_STAGING_KEYS` / `TYPEDCODE_TRUST_BETA_KEYS` を渡して呼び、結果を
 * define (`__TYPEDCODE_TRUST_STAGING_KEYS__` / `__TYPEDCODE_TRUST_BETA_KEYS__`) でバンドルに焼く。ワークフローは、staging と
 * PR プレビューのビルドにだけ前者を、beta のビルドにだけ後者を `true` で渡し (publish-app.yml と deploy.yml の
 * build-preview)、production のビルドと CI の検査のビルドにはどちらも渡さない。2 つは独立していて、片方がもう片方の
 * 環境の鍵を信頼させることはない。
 *
 * - 未指定・空・空白だけ → false (既定。本番の verify は staging の鍵も beta の鍵も信頼しない)
 * - `true` → true
 * - `false` → false
 * - それ以外 → throw (綴りの誤りで黙って本番と同じ扱いにしない。ビルドを止める)
 */

/**
 * @param {string} name 環境変数の名前 (エラーに出す)
 * @param {string} environment この値を true で渡すビルドの環境 (エラーに出す)
 * @param {string | null | undefined} value
 * @returns {boolean}
 */
function resolveTrustSwitch(name, environment, value) {
  const raw = (value ?? '').trim();
  if (raw === '' || raw === 'false') return false;
  if (raw === 'true') return true;
  throw new Error(
    `${name} の値 ${JSON.stringify(value)} は true / false のどちらでもない (${environment} のビルドでだけ true を渡す)`
  );
}

/**
 * @param {string | null | undefined} value 環境変数 `TYPEDCODE_TRUST_STAGING_KEYS` の値
 * @returns {boolean}
 */
export function resolveTrustStagingKeys(value) {
  return resolveTrustSwitch('TYPEDCODE_TRUST_STAGING_KEYS', 'staging', value);
}

/**
 * @param {string | null | undefined} value 環境変数 `TYPEDCODE_TRUST_BETA_KEYS` の値
 * @returns {boolean}
 */
export function resolveTrustBetaKeys(value) {
  return resolveTrustSwitch('TYPEDCODE_TRUST_BETA_KEYS', 'beta', value);
}
