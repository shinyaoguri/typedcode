/**
 * editor の dev サーバで `/verify` と `/author` を開いたときのリダイレクト先 (#829 / #807)。
 *
 * 本番では検証 Web は editor の `/verify/` 配下 (verify の `base: '/verify/'`)、作問画面は `/author`
 * (`author.html`。`scripts/stage-pages-dist.mjs` が editor の dist へ重ねる) にあるので、エディタ・作問画面・
 * 検証 Web の相互のリンクは `/verify/` と `/author` を指す。dev の verify と author は `base: '/'` で別のポートに
 * 立つため、以前は editor が転送してパスを外していたが、返る HTML の `/src/main.ts` をブラウザが editor の
 * オリジンで解決して editor の main.ts を読み、壊れた画面になった。dev では転送をやめ、それぞれの dev
 * サーバへリダイレクトする (packages/editor/vite.config.ts のミドルウェアが使う)。
 *
 * ホスト名はリクエストの `Host` から取る (`127.0.0.1` や LAN の名前で開いたときに追従する)。
 */

/**
 * `url` (リクエストのパスとクエリ) が `prefix` か `prefix/...` なら、`port` の dev サーバの URL を返す。
 * それ以外 (`/verifyfoo` など、`prefix` で始まるだけの別のパスを含む) は null。
 *
 * @param {string} prefix 先頭が `/` で末尾に `/` を付けないパス (`/verify`、`/author`)
 * @param {string | undefined} url リクエストの URL (`req.url`。`/verify/?mode=fast` の形)
 * @param {string | undefined} host リクエストの `Host` ヘッダ (`localhost:5173` / `[::1]:5173` の形)
 * @param {number} port 行き先の dev サーバのポート
 * @returns {string | null}
 */
export function devRedirectLocation(prefix, url, host, port) {
  if (!url) return null;
  if (!url.startsWith(prefix)) return null;
  const after = url.slice(prefix.length);
  if (!/^($|[/?#])/.test(after)) return null;
  let rest = after;
  if (!rest.startsWith('/')) rest = `/${rest}`;
  return `http://${hostnameOf(host)}:${port}${rest}`;
}

/** `/verify` と `/verify/...` の行き先 (verify の dev サーバ) */
export function verifyRedirectLocation(url, host, verifyPort) {
  return devRedirectLocation('/verify', url, host, verifyPort);
}

/** `/author` と `/author/...` の行き先 (author の dev サーバ) */
export function authorRedirectLocation(url, host, authorPort) {
  return devRedirectLocation('/author', url, host, authorPort);
}

/**
 * editor の dev サーバが別のアプリへ返すリダイレクト先。どちらにも当たらなければ null。
 *
 * @param {string | undefined} url
 * @param {string | undefined} host
 * @param {{ verify: number, author: number }} ports 行き先の dev サーバのポート
 * @returns {string | null}
 */
export function appRedirectLocation(url, host, ports) {
  return verifyRedirectLocation(url, host, ports.verify) ?? authorRedirectLocation(url, host, ports.author);
}

/** `Host` ヘッダからポートを外したホスト名。取れなければ `localhost`。IPv6 の角括弧は残す。 */
function hostnameOf(host) {
  if (!host) return 'localhost';
  const match = /^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::\d+)?$/.exec(host.trim());
  return match ? match[1] : 'localhost';
}
