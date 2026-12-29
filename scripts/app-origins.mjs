/**
 * 相手のアプリの origin をビルドのときに決める (#857 / #858 / ADR-0052 §3)。
 *
 * verify と author は editor と別の Pages プロジェクト・別の origin で配る。editor と author は「証明を検証」のリンクに
 * verify の origin (`VITE_VERIFY_URL`) を、verify は「エディタを開く」のリンクに、author は試験を開くリンク (#1603) に editor の origin (`VITE_EDITOR_URL`) を、
 * editor は旧入口 `/author` の転送先に author の origin (`VITE_AUTHOR_URL`) を使う。
 * 値はビルドごとに違う (dev・e2e の preview・staging・PR の preview・production) ので、vite.config.ts がこのモジュールで
 * 決めて `process.env` に入れる。Vite は設定ファイルを読んだ後に env を集め、`process.env` の `VITE_*` を `.env` より
 * 優先するので、`index.html` の `%VITE_VERIFY_URL%` の置換と `import.meta.env.VITE_VERIFY_URL` の両方に同じ値が入る。
 *
 * 決め方:
 * - 環境変数があればそれ。URL として読めない値・http(s) でない値はビルドを止める (相手を指さないリンクを黙って出さない)。
 *   値は origin に正規化する (パスと末尾の `/` は落とす)
 * - 無ければ、dev は手元の dev サーバ (`http://localhost:<VERIFY_PORT | EDITOR_PORT | AUTHOR_PORT>`。`scripts/dev.mjs` が
 *   割り当てたポートに追従し、個別起動は既定の 5174 / 5173 / 5175)、build と preview は production の正規の origin
 *
 * 実行時に hostname から相手を推さない: e2e-dev は deployment ごとのハッシュ付きの URL を開くので、推した URL が当たらない。
 *
 * 配信のチャンネルごとの URL もここに置く (#1103)。`production` は、beta の画面が出す安定版へのリンクにも使う (`stableAppUrl`。
 * beta のビルドの `VITE_*_URL` は beta 自身を指すので使えない)。`beta` は、beta 版の Release ノートが載せる (scripts/release.mjs)。
 */

/**
 * @typedef {'verify' | 'editor' | 'author'} AppName
 * @typedef {{ envVar: string, portVar: string, defaultPort: number, production: string, beta: string, pagesHost: string }} AppOriginSpec
 *   `pagesHost` は Pages のプロジェクトのホスト。配信の alias は、そのサブドメイン (`dev.<pagesHost>` など) になる
 */

/** @type {Readonly<Record<AppName, AppOriginSpec>>} */
export const APP_ORIGINS = Object.freeze({
  verify: {
    envVar: 'VITE_VERIFY_URL',
    portVar: 'VERIFY_PORT',
    defaultPort: 5174,
    production: 'https://verify.typedcode.dev',
    beta: 'https://verify-beta.typedcode.dev',
    pagesHost: 'typedcode-verify.pages.dev',
  },
  editor: {
    envVar: 'VITE_EDITOR_URL',
    portVar: 'EDITOR_PORT',
    defaultPort: 5173,
    production: 'https://typedcode.dev',
    beta: 'https://beta.typedcode.dev',
    pagesHost: 'typedcode.pages.dev',
  },
  author: {
    envVar: 'VITE_AUTHOR_URL',
    portVar: 'AUTHOR_PORT',
    defaultPort: 5175,
    production: 'https://author.typedcode.dev',
    beta: 'https://author-beta.typedcode.dev',
    pagesHost: 'typedcode-author.pages.dev',
  },
});

/**
 * アプリの安定版 (production) の入口の URL。どのビルドでも同じ値で、環境変数では変わらない。vite.config.ts が
 * `__STABLE_APP_URL__` として埋め込む (読むのは shared の `getBuildInfo`)。
 *
 * @param {AppName} app
 * @returns {string} 末尾に `/` を付けた URL
 */
export function stableAppUrl(app) {
  return `${APP_ORIGINS[app].production}/`;
}

/** `revisionOrigin` の名前に入れるコミットの桁数。publish-app.yml の `rev-` の step と同じ */
const REVISION_LENGTH = 12;

/**
 * main のそのコミットの時点のアプリの origin (#1585)。publish-app.yml が、開発版へ配信した dist を同じ名前の branch でも送る。
 * 配信が落ちたコミットには無い。
 *
 * @param {AppName} app
 * @param {string} commit 40 桁のコミット
 * @returns {string} 末尾に `/` を付けない origin
 */
export function revisionOrigin(app, commit) {
  return `https://rev-${commit.slice(0, REVISION_LENGTH)}.${APP_ORIGINS[app].pagesHost}`;
}

/**
 * 値を origin に正規化する。URL として読めない値・http(s) でない値は投げる。
 *
 * @param {string} envVar エラーに出す変数名
 * @param {string} value
 * @returns {string}
 */
export function originOf(envVar, value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`[app-origins] ${envVar} is not a valid URL: ${value}`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`[app-origins] ${envVar} must be http(s): ${value}`);
  }
  return url.origin;
}

/**
 * 相手のアプリの origin を決める (純関数)。
 *
 * @param {AppName} app
 * @param {{ env: Readonly<Record<string, string | undefined>>, dev: boolean }} options
 *   `env` は `process.env` の代わり。`dev` は dev サーバ (build と preview は false)
 * @returns {string} 末尾に `/` を付けない origin
 */
export function resolveAppOrigin(app, { env, dev }) {
  const spec = APP_ORIGINS[app];
  if (!spec) throw new Error(`[app-origins] unknown app: ${app}`);
  const value = env[spec.envVar]?.trim();
  if (value) return originOf(spec.envVar, value);
  if (dev) return `http://localhost:${Number(env[spec.portVar]) || spec.defaultPort}`;
  return spec.production;
}

/**
 * 相手のアプリの origin を決めて `env` (vite.config.ts からは `process.env`) の変数に入れ、その値を返す。
 *
 * @param {AppName} app
 * @param {{ env: Record<string, string | undefined>, dev: boolean }} options
 * @returns {string}
 */
export function applyAppOrigin(app, { env, dev }) {
  const origin = resolveAppOrigin(app, { env, dev });
  env[APP_ORIGINS[app].envVar] = origin;
  return origin;
}
