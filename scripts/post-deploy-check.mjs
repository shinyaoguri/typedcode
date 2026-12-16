#!/usr/bin/env node
/**
 * デプロイ直後の配信の検査 (#579 / #857 / #858)。editor・verify・author の Pages の隔離ヘッダと CSP (SEB 用の入口の
 * 文書だけ COEP が違う。#1049)、editor の旧入口 (`/verify`・`/author`・`/author.html`) の転送、Worker の署名の readiness、
 * 実 Origin の CORS を見る。
 *
 * 入力 (環境変数):
 * - `PAGES_URL`: editor の今回の deployment の URL
 * - `VERIFY_PAGES_URL`: verify の今回の deployment の URL (verify は別の Pages プロジェクト・別の origin。#857)
 * - `VERIFY_ORIGIN`: editor の `/verify` の転送先として期待する verify の正規の origin (ビルドに渡した `VITE_VERIFY_URL`)
 * - `AUTHOR_PAGES_URL`: author の今回の deployment の URL (author も別の Pages プロジェクト・別の origin。#858)
 * - `AUTHOR_ORIGIN`: editor の `/author` の転送先として期待する author の正規の origin (ビルドに渡した `VITE_AUTHOR_URL`)
 * - `API_URL`: Worker の URL
 * - `CHECK_ORIGINS`: CORS を確かめる Origin (カンマ区切り)。editor の origin だけ (verify と author は API を呼ばない)
 *
 * 転送の query: Cloudflare の文書は `_redirects` が query を引き継ぐかを書いていない。転送先の origin は必須で見るが、
 * query は引き継がれていれば ok、落ちていれば warning を出すだけにして、どちらだったかをログに出す (staging で観測する)。
 */
import { pathToFileURL } from 'node:url';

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

/**
 * @param {{ pagesUrl: string, verifyPagesUrl: string, verifyOrigin: string, authorPagesUrl: string, authorOrigin: string, apiUrl: string, origins: string[] }} config
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ redirects: { path: string, status: number, location: string, queryPreserved: boolean | null }[], warnings: string[] }>}
 */
export async function checkDeployment(
  { pagesUrl, verifyPagesUrl, verifyOrigin, authorPagesUrl, authorOrigin, apiUrl, origins },
  fetchImpl = fetch
) {
  const pages = httpUrl('PAGES_URL', pagesUrl);
  const verifyPages = httpUrl('VERIFY_PAGES_URL', verifyPagesUrl);
  const authorPages = httpUrl('AUTHOR_PAGES_URL', authorPagesUrl);
  const api = httpUrl('API_URL', apiUrl);
  exactOrigin('VERIFY_ORIGIN', verifyOrigin);
  exactOrigin('AUTHOR_ORIGIN', authorOrigin);
  if (!origins?.length || origins.some((origin) => new URL(origin).origin !== origin)) {
    throw new Error('At least one exact Origin is required');
  }
  const send = (url, init = {}) => fetchImpl(url, { redirect: 'error', ...init, signal: AbortSignal.timeout(10_000) });
  const request = async (url, init = {}) => {
    const response = await send(url, init);
    if (!response.ok) throw new Error(`${new URL(url).host}${new URL(url).pathname}: HTTP ${response.status}`);
    return response;
  };
  const checkIsolation = (label, res, coep = 'credentialless') => {
    if (res.headers.get('Cross-Origin-Opener-Policy') !== 'same-origin')
      throw new Error(`${label}: missing/invalid COOP`);
    // Pages が `/*` の値を外さずに重ねると `credentialless, require-corp` になり、ブラウザはどちらとも読まない
    if (res.headers.get('Cross-Origin-Embedder-Policy') !== coep) {
      throw new Error(`${label}: missing/invalid COEP (expected ${coep})`);
    }
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    if (!csp.trim()) throw new Error(`${label}: missing CSP`);
    return csp;
  };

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

  // verify と author のページ (それぞれ自分の CSP を持ち、Turnstile を許さない)
  for (const [label, base] of [
    ['verify /', verifyPages],
    ['author /', authorPages],
  ]) {
    const csp = checkIsolation(label, await request(new URL('/', base)));
    for (const source of FORBIDDEN_CSP_SOURCES) {
      if (csp.includes(source)) throw new Error(`${label}: CSP allows ${source}`);
    }
  }

  const health = await (await request(new URL('/health', api))).json();
  if (health?.status !== 'ok' || health?.signing?.ok !== true) throw new Error('/health: signing is not ready');
  for (const origin of origins) {
    const res = await request(new URL('/api/checkpoint/sign', api), {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type',
      },
    });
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
  return { redirects, warnings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { redirects, warnings } = await checkDeployment({
      pagesUrl: process.env.PAGES_URL,
      verifyPagesUrl: process.env.VERIFY_PAGES_URL,
      verifyOrigin: process.env.VERIFY_ORIGIN,
      authorPagesUrl: process.env.AUTHOR_PAGES_URL,
      authorOrigin: process.env.AUTHOR_ORIGIN,
      apiUrl: process.env.API_URL,
      origins: (process.env.CHECK_ORIGINS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    });
    for (const { path, status, location, queryPreserved } of redirects) {
      const query = queryPreserved === null ? '' : ` (query ${queryPreserved ? 'preserved' : 'dropped'})`;
      console.log(`editor ${path} -> ${status} ${location}${query}`);
    }
    for (const warning of warnings) {
      console.log(
        process.env.GITHUB_ACTIONS === 'true' ? `::warning title=post-deploy-check::${warning}` : `warning: ${warning}`
      );
    }
    console.log(
      'Post-deploy checks passed (editor, verify and author Pages headers, /verify and /author redirects, signing health, CORS)'
    );
  } catch (error) {
    console.error(`Post-deploy checks failed: ${error.message}`);
    process.exitCode = 1;
  }
}
