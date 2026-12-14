/**
 * editor の origin に残る旧入口を、別の origin に分けたアプリの正規の origin へ転送する規則 (#857 / #858)。
 *
 * verify と author は別の Pages プロジェクト・別の origin で配る (ADR-0052 §3)。editor の origin に残る旧入口は次のとおり。
 * - 検証画面: `/verify`・`/verify/...` → verify の `/`・同じパス (#857)
 * - 作問画面: `/author`・`/author.html`・`/author/...` → author の `/`・同じパス (#858。分ける前は editor の dist に
 *   `author.html` として重ねていて、Pages の clean URL が `/author` を返していた。`/author.html` も残す)
 *
 * editor のビルドが dist の直下に Cloudflare Pages の `_redirects` を出し (`renderPagesRedirects`)、editor の `vite preview` は
 * 同じ規則で 302 を返す (`legacyRedirectTarget`)。e2e の `production-build.spec.ts` は preview の転送を、
 * `scripts/post-deploy-check.mjs` は配信物の転送を見る。
 *
 * - 302 にする: 誤った転送先がブラウザにキャッシュされて取り返せなくなるのを避ける (301 は production が安定してから考える)
 * - query は引き継ぐ: Cloudflare の文書は `_redirects` が query を引き継ぐかを書いていないので、preview は Pages の
 *   一般的な挙動 (引き継ぐ) に合わせ、実際の配信は post-deploy-check が観測してログに出す
 * - `/verifyfoo`・`/authorfoo` のように接頭辞で始まるだけの別のパスは転送しない
 *
 * dev サーバの `/verify`・`/author` の転送 (それぞれの dev サーバへ) は別の規則で、`scripts/dev-redirect.mjs` が持つ。
 */

/**
 * @typedef {'verify' | 'author'} LegacyApp
 * @typedef {{ app: LegacyApp, prefix: string, exact: readonly string[] }} LegacyEntry
 *   `prefix` とその下 (`prefix/...`) を転送する。`exact` は、その名前ちょうどのときだけ相手の `/` へ転送する別名
 * @typedef {Readonly<Record<LegacyApp, string>>} LegacyOrigins 転送先の origin (末尾に `/` を付けない)
 */

/** @type {readonly LegacyEntry[]} 転送する旧入口 (`_redirects` に書く順) */
export const LEGACY_ENTRIES = Object.freeze([
  Object.freeze({ app: 'verify', prefix: '/verify', exact: Object.freeze([]) }),
  Object.freeze({ app: 'author', prefix: '/author', exact: Object.freeze(['/author.html']) }),
]);

/**
 * 転送先の origin を確かめる。末尾の `/`・パス・query の付いた値は投げる (`_redirects` に崩れた転送先を書かない)
 *
 * @param {LegacyApp} app
 * @param {string | undefined} origin
 * @returns {string}
 */
function assertOrigin(app, origin) {
  let url;
  try {
    url = new URL(String(origin));
  } catch {
    throw new Error(`[pages-redirects] ${app} origin is not a valid URL: ${origin}`);
  }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin !== origin) {
    throw new Error(`[pages-redirects] ${app} origin must be an http(s) origin without a trailing slash: ${origin}`);
  }
  return origin;
}

/**
 * Cloudflare Pages の `_redirects` の本文。旧入口ごとに、入口そのもの (と別名) は相手の `/` へ、`入口/*` は同じパスへ 302 で転送する
 *
 * @param {LegacyOrigins} origins `VITE_VERIFY_URL` と `VITE_AUTHOR_URL`
 * @returns {string}
 */
export function renderPagesRedirects(origins) {
  const lines = LEGACY_ENTRIES.flatMap(({ app, prefix, exact }) => {
    const origin = assertOrigin(app, origins[app]);
    return [
      `${prefix}  ${origin}/ 302`,
      ...exact.map((path) => `${path}  ${origin}/ 302`),
      `${prefix}/*  ${origin}/:splat 302`,
    ];
  });
  return [...lines, ''].join('\n');
}

/**
 * 要求の URL (パスと query。`req.url` の形) の転送先。旧入口でなければ null
 *
 * @param {string | undefined} url
 * @param {LegacyOrigins} origins
 * @returns {string | null}
 */
export function legacyRedirectTarget(url, origins) {
  if (!url) return null;
  const queryAt = url.search(/[?#]/);
  const pathname = queryAt < 0 ? url : url.slice(0, queryAt);
  const search = queryAt < 0 ? '' : url.slice(queryAt).split('#')[0];
  for (const { app, prefix, exact } of LEGACY_ENTRIES) {
    let rest;
    if (pathname === prefix || exact.includes(pathname)) rest = '';
    else if (pathname.startsWith(`${prefix}/`)) rest = pathname.slice(prefix.length + 1);
    else continue;
    return `${assertOrigin(app, origins[app])}/${rest}${search}`;
  }
  return null;
}
