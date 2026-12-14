/**
 * editor の origin に残る検証画面の旧入口 (`/verify`・`/verify/...`) を、verify の正規の origin へ転送する規則 (#857)。
 *
 * verify は別の Pages プロジェクト・別の origin で配る (ADR-0052 §3)。editor のビルドが dist の直下に Cloudflare Pages の
 * `_redirects` を出し (`renderVerifyRedirects`)、editor の `vite preview` は同じ規則で 302 を返す (`verifyRedirectTarget`)。
 * e2e の `production-build.spec.ts` は preview の転送を、`scripts/post-deploy-check.mjs` は配信物の転送を見る。
 *
 * - 302 にする: 誤った転送先がブラウザにキャッシュされて取り返せなくなるのを避ける (301 は production が安定してから考える)
 * - query は引き継ぐ: Cloudflare の文書は `_redirects` が query を引き継ぐかを書いていないので、preview は Pages の
 *   一般的な挙動 (引き継ぐ) に合わせ、実際の配信は post-deploy-check が観測してログに出す
 * - `/verifyfoo` のように `/verify` で始まるだけの別のパスは転送しない
 *
 * dev サーバの `/verify` の転送 (verify の dev サーバへ) は別の規則で、`scripts/dev-redirect.mjs` が持つ。
 */

/** 転送する旧入口の接頭辞 */
export const VERIFY_LEGACY_PREFIX = '/verify';

/**
 * verify の origin を確かめる。末尾の `/`・パス・query の付いた値は投げる (`_redirects` に崩れた転送先を書かない)
 *
 * @param {string} verifyOrigin
 * @returns {string}
 */
function assertOrigin(verifyOrigin) {
  let url;
  try {
    url = new URL(verifyOrigin);
  } catch {
    throw new Error(`[pages-redirects] verify origin is not a valid URL: ${verifyOrigin}`);
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin !== verifyOrigin) {
    throw new Error(
      `[pages-redirects] verify origin must be an http(s) origin without a trailing slash: ${verifyOrigin}`
    );
  }
  return verifyOrigin;
}

/**
 * Cloudflare Pages の `_redirects` の本文。`/verify` は verify の `/` へ、`/verify/*` は同じパスへ転送する
 *
 * @param {string} verifyOrigin 末尾に `/` を付けない verify の origin (`VITE_VERIFY_URL`)
 * @returns {string}
 */
export function renderVerifyRedirects(verifyOrigin) {
  const origin = assertOrigin(verifyOrigin);
  return [`${VERIFY_LEGACY_PREFIX}  ${origin}/ 302`, `${VERIFY_LEGACY_PREFIX}/*  ${origin}/:splat 302`, ''].join('\n');
}

/**
 * 要求の URL (パスと query。`req.url` の形) の転送先。旧入口でなければ null
 *
 * @param {string | undefined} url
 * @param {string} verifyOrigin
 * @returns {string | null}
 */
export function verifyRedirectTarget(url, verifyOrigin) {
  if (!url) return null;
  const origin = assertOrigin(verifyOrigin);
  const queryAt = url.search(/[?#]/);
  const pathname = queryAt < 0 ? url : url.slice(0, queryAt);
  const search = queryAt < 0 ? '' : url.slice(queryAt).split('#')[0];
  let rest;
  if (pathname === VERIFY_LEGACY_PREFIX) rest = '';
  else if (pathname.startsWith(`${VERIFY_LEGACY_PREFIX}/`)) rest = pathname.slice(VERIFY_LEGACY_PREFIX.length + 1);
  else return null;
  return `${origin}/${rest}${search}`;
}
