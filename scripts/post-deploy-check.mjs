#!/usr/bin/env node
/**
 * デプロイ直後の配信の検査 (#579 / #857 / #858)。公開はアプリごとに分かれている (`publish-app.yml`。#1104) ので、
 * 検査もアプリごとに分け、公開したアプリの検査だけをする。
 *
 * - editor: Pages の隔離ヘッダと CSP (SEB 用の入口の文書と runner のページだけ COEP が違う。#1049)、旧入口
 *   (`/verify`・`/author`・`/author.html`) の転送
 * - verify・author: Pages の隔離ヘッダと CSP (Turnstile の配信元を許さない)
 * - workers: Worker の署名の readiness と、実 Origin の CORS preflight (通る origin と、通ってはいけない origin)
 *
 * 入力 (環境変数)。`CHECK_APP` で選んだアプリに要るものだけを要求する:
 * - `CHECK_APP`: 検査するアプリ (`editor` / `verify` / `author` / `workers`)
 * - `PAGES_URL` (editor・verify・author): そのアプリの今回の deployment の URL
 * - `VERIFY_ORIGIN` (editor): `/verify` の転送先として期待する verify の正規の origin (ビルドに渡した `VITE_VERIFY_URL`)
 * - `AUTHOR_ORIGIN` (editor): `/author` の転送先として期待する author の正規の origin (ビルドに渡した `VITE_AUTHOR_URL`)
 * - `API_URL` (workers): Worker の URL
 * - `CHECK_ORIGINS` (workers): CORS を確かめる Origin (カンマ区切り)。editor の origin だけ (verify と author は API を呼ばない)
 * - `CHECK_DENIED_ORIGINS` (workers。省略できる): CORS で許してはいけない Origin (カンマ区切り。#845)。beta の Worker の公開で、
 *   staging と production の editor の origin を渡す (環境をまたいで使えると、記録と鍵が混ざる)
 *
 * 転送の query: Cloudflare の文書は `_redirects` が query を引き継ぐかを書いていない。転送先の origin は必須で見るが、
 * query は引き継がれていれば ok、落ちていれば warning を出すだけにして、どちらだったかをログに出す (staging で観測する)。
 */
import { pathToFileURL } from 'node:url';

/** 検査できるアプリ (`publish-app.yml` の入力 `app` と同じ名前) */
export const APPS = ['editor', 'verify', 'author', 'workers'];

/** 転送として受け付ける status */
const REDIRECT_STATUSES = [301, 302, 307, 308];

/** 転送を確かめる editor の旧入口 (verify 宛て)。query 付きのものは、転送先に query が残るかも見る */
export const LEGACY_VERIFY_PATHS = ['/verify', '/verify/?mode=fast'];

/** 転送を確かめる editor の旧入口 (author 宛て)。`/author.html` は #807 から #858 までの本番の入口 */
export const LEGACY_AUTHOR_PATHS = ['/author', '/author.html', '/author?lang=en'];

/** SEB 用の入口の文書と、どの入口の文書も iframe で読む runner のページ (#1049) */
const SEB_ENTRY_PATH = '/seb/casual';
const RUNNER_PATH = '/runner/js/';

/** verify と author の CSP が許してはいけない配信元 (どちらも Turnstile を使わない) */
const FORBIDDEN_CSP_SOURCES = ['challenges.cloudflare.com'];

function httpUrl(name, value) {
  if (!value) throw new Error(`${name} is required`);
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`${name} must use HTTP(S)`);
  return url;
}

function exactOrigin(name, value) {
  if (httpUrl(name, value).origin !== value) {
    throw new Error(`${name} must be an exact Origin (no path, no trailing slash)`);
  }
}

/** 時間を区切り、転送を既定で失敗にする要求 (`send`) と、2xx 以外を失敗にする要求 (`request`) */
function requester(fetchImpl) {
  const send = (url, init = {}) => fetchImpl(url, { redirect: 'error', ...init, signal: AbortSignal.timeout(10_000) });
  const request = async (url, init = {}) => {
    const response = await send(url, init);
    if (!response.ok) throw new Error(`${new URL(url).host}${new URL(url).pathname}: HTTP ${response.status}`);
    return response;
  };
  return { send, request };
}

/** COOP・COEP・CSP の検査。CSP の値を返す */
function checkIsolation(label, res, coep = 'credentialless') {
  if (res.headers.get('Cross-Origin-Opener-Policy') !== 'same-origin')
    throw new Error(`${label}: missing/invalid COOP`);
  // Pages が `/*` の値を外さずに重ねると `credentialless, require-corp` になり、ブラウザはどちらとも読まない
  if (res.headers.get('Cross-Origin-Embedder-Policy') !== coep) {
    throw new Error(`${label}: missing/invalid COEP (expected ${coep})`);
  }
  const csp = res.headers.get('Content-Security-Policy') ?? '';
  if (!csp.trim()) throw new Error(`${label}: missing CSP`);
  return csp;
}

/**
 * editor の Pages: ページの隔離ヘッダ (SEB 用の入口と runner は `require-corp`) と、旧入口の転送。
 * @param {{ pagesUrl: string, verifyOrigin: string, authorOrigin: string }} config
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ redirects: { path: string, status: number, location: string, queryPreserved: boolean | null }[], warnings: string[] }>}
 */
export async function checkEditor({ pagesUrl, verifyOrigin, authorOrigin }, fetchImpl = fetch) {
  const pages = httpUrl('PAGES_URL', pagesUrl);
  exactOrigin('VERIFY_ORIGIN', verifyOrigin);
  exactOrigin('AUTHOR_ORIGIN', authorOrigin);
  const { send, request } = requester(fetchImpl);

  // editor のページ。SEB 用の入口の文書と、その中で読む runner のページは `require-corp` (#1049)
  checkIsolation('editor /', await request(new URL('/', pages)));
  checkIsolation(`editor ${SEB_ENTRY_PATH}`, await request(new URL(SEB_ENTRY_PATH, pages)), 'require-corp');
  const runner = await request(new URL(RUNNER_PATH, pages));
  checkIsolation(`editor ${RUNNER_PATH}`, runner, 'require-corp');
  if (runner.headers.get('Cross-Origin-Resource-Policy') !== 'cross-origin') {
    throw new Error(`editor ${RUNNER_PATH}: missing/invalid CORP`);
  }

  // editor の旧入口は、それぞれのアプリの正規の origin へ転送する
  const redirects = [];
  const warnings = [];
  for (const [paths, expectedOrigin] of [
    [LEGACY_VERIFY_PATHS, verifyOrigin],
    [LEGACY_AUTHOR_PATHS, authorOrigin],
  ]) {
    for (const path of paths) {
      const from = new URL(path, pages);
      const res = await send(from, { redirect: 'manual' });
      const location = res.headers.get('Location');
      if (!REDIRECT_STATUSES.includes(res.status) || !location) {
        throw new Error(`editor ${path}: expected a redirect to ${expectedOrigin}, got HTTP ${res.status}`);
      }
      const target = new URL(location, from);
      if (target.origin !== expectedOrigin) {
        throw new Error(`editor ${path}: redirects to ${target.origin}, expected ${expectedOrigin}`);
      }
      const queryPreserved = from.search ? target.search === from.search : null;
      if (queryPreserved === false) {
        warnings.push(`editor ${path}: the redirect dropped the query (Location: ${location})`);
      }
      redirects.push({ path, status: res.status, location: target.href, queryPreserved });
    }
  }
  return { redirects, warnings };
}

/** verify と author の Pages: 自分の CSP を持ち、Turnstile を許さない */
async function checkPagesApp(app, { pagesUrl }, fetchImpl) {
  const pages = httpUrl('PAGES_URL', pagesUrl);
  const { request } = requester(fetchImpl);
  const label = `${app} /`;
  const csp = checkIsolation(label, await request(new URL('/', pages)));
  for (const source of FORBIDDEN_CSP_SOURCES) {
    if (csp.includes(source)) throw new Error(`${label}: CSP allows ${source}`);
  }
  return { redirects: [], warnings: [] };
}

/**
 * @param {{ pagesUrl: string }} config
 * @param {typeof fetch} [fetchImpl]
 */
export const checkVerify = (config, fetchImpl = fetch) => checkPagesApp('verify', config, fetchImpl);

/**
 * @param {{ pagesUrl: string }} config
 * @param {typeof fetch} [fetchImpl]
 */
export const checkAuthor = (config, fetchImpl = fetch) => checkPagesApp('author', config, fetchImpl);

/**
 * Worker: 署名の readiness と、editor の Origin ごとの CORS preflight。`deniedOrigins` は許してはいけない Origin で、
 * preflight が 2xx で返り、`Access-Control-Allow-Origin` がその Origin を許さないことを見る (失敗した要求は「拒否された」と
 * 数えない)。
 * @param {{ apiUrl: string, origins: string[], deniedOrigins?: string[] }} config
 * @param {typeof fetch} [fetchImpl]
 */
export async function checkWorkers({ apiUrl, origins, deniedOrigins = [] }, fetchImpl = fetch) {
  const api = httpUrl('API_URL', apiUrl);
  if (!origins?.length || origins.some((origin) => new URL(origin).origin !== origin)) {
    throw new Error('At least one exact Origin is required');
  }
  for (const origin of deniedOrigins) exactOrigin('CHECK_DENIED_ORIGINS', origin);
  const { request } = requester(fetchImpl);
  const preflight = (origin) =>
    request(new URL('/api/checkpoint/sign', api), {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type',
      },
    });
  const health = await (await request(new URL('/health', api))).json();
  if (health?.status !== 'ok' || health?.signing?.ok !== true) throw new Error('/health: signing is not ready');
  // 設定の誤りの間は、鍵が正しくても署名をすべて 503 で断る (ADR-1416)。項目を返さない古い版は通す
  if (health.checkpointStore === 'misconfigured') throw new Error('/health: checkpoint store is misconfigured');
  for (const origin of origins) {
    const res = await preflight(origin);
    if (res.headers.get('Access-Control-Allow-Origin') !== origin) throw new Error('CORS: Origin not allowed');
    const methods = (res.headers.get('Access-Control-Allow-Methods') ?? '')
      .split(',')
      .map((s) => s.trim().toUpperCase());
    const headers = (res.headers.get('Access-Control-Allow-Headers') ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase());
    if (!methods.includes('POST') || !headers.includes('content-type'))
      throw new Error('CORS: POST/Content-Type not allowed');
  }
  for (const origin of deniedOrigins) {
    const allowed = (await preflight(origin)).headers.get('Access-Control-Allow-Origin');
    if (allowed === origin || allowed === '*') throw new Error(`CORS: ${origin} must not be allowed`);
  }
  return { redirects: [], warnings: [] };
}

/** カンマ区切りの環境変数の値 (前後の空白と空の要素は除く) */
const commaList = (value) =>
  (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/** 各アプリの検査と、終わったときにログに出す検査の範囲 */
const CHECKS = {
  editor: {
    run: (env, fetchImpl) =>
      checkEditor(
        { pagesUrl: env.PAGES_URL, verifyOrigin: env.VERIFY_ORIGIN, authorOrigin: env.AUTHOR_ORIGIN },
        fetchImpl
      ),
    scope: 'editor Pages headers, /verify and /author redirects',
  },
  verify: {
    run: (env, fetchImpl) => checkVerify({ pagesUrl: env.PAGES_URL }, fetchImpl),
    scope: 'verify Pages headers',
  },
  author: {
    run: (env, fetchImpl) => checkAuthor({ pagesUrl: env.PAGES_URL }, fetchImpl),
    scope: 'author Pages headers',
  },
  workers: {
    run: (env, fetchImpl) =>
      checkWorkers(
        {
          apiUrl: env.API_URL,
          origins: commaList(env.CHECK_ORIGINS),
          deniedOrigins: commaList(env.CHECK_DENIED_ORIGINS),
        },
        fetchImpl
      ),
    scope: 'Worker signing health, CORS',
  },
};

/**
 * `CHECK_APP` で選んだアプリの検査だけをする。読む環境変数もそのアプリの分だけ。
 * @param {Record<string, string | undefined>} env
 * @param {typeof fetch} [fetchImpl]
 */
export async function checkApp(env, fetchImpl = fetch) {
  const app = env.CHECK_APP;
  if (!Object.hasOwn(CHECKS, app ?? '')) {
    throw new Error(`CHECK_APP must be one of ${APPS.join(', ')} (got ${JSON.stringify(app ?? '')})`);
  }
  const result = await CHECKS[app].run(env, fetchImpl);
  return { app, scope: CHECKS[app].scope, ...result };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { app, scope, redirects, warnings } = await checkApp(process.env);
    for (const { path, status, location, queryPreserved } of redirects) {
      const query = queryPreserved === null ? '' : ` (query ${queryPreserved ? 'preserved' : 'dropped'})`;
      console.log(`editor ${path} -> ${status} ${location}${query}`);
    }
    for (const warning of warnings) {
      console.log(
        process.env.GITHUB_ACTIONS === 'true' ? `::warning title=post-deploy-check::${warning}` : `warning: ${warning}`
      );
    }
    console.log(`Post-deploy checks passed for ${app} (${scope})`);
  } catch (error) {
    console.error(`Post-deploy checks failed: ${error.message}`);
    process.exitCode = 1;
  }
}
