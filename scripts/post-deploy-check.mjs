#!/usr/bin/env node
/**
 * デプロイ直後の配信の検査 (#579 / #857)。editor と verify の Pages の隔離ヘッダと CSP、editor の旧入口 `/verify` の転送、
 * Worker の署名の readiness、実 Origin の CORS を見る。
 *
 * 入力 (環境変数):
 * - `PAGES_URL`: editor の今回の deployment の URL
 * - `VERIFY_PAGES_URL`: verify の今回の deployment の URL (verify は別の Pages プロジェクト・別の origin。#857)
 * - `VERIFY_ORIGIN`: editor の `/verify` の転送先として期待する verify の正規の origin (ビルドに渡した `VITE_VERIFY_URL`)
 * - `API_URL`: Worker の URL
 * - `CHECK_ORIGINS`: CORS を確かめる Origin (カンマ区切り)。editor の origin だけ (verify は API を呼ばない)
 *
 * 転送の query: Cloudflare の文書は `_redirects` が query を引き継ぐかを書いていない。転送先の origin は必須で見るが、
 * query は引き継がれていれば ok、落ちていれば warning を出すだけにして、どちらだったかをログに出す (staging で観測する)。
 */
import { pathToFileURL } from 'node:url';

/** 転送として受け付ける status */
const REDIRECT_STATUSES = [301, 302, 307, 308];

/** 転送を確かめる editor の旧入口。query 付きのものは、転送先に query が残るかも見る */
export const LEGACY_VERIFY_PATHS = ['/verify', '/verify/?mode=fast'];

/** verify の CSP が許してはいけない配信元 (verify は Turnstile も API も使わない) */
const VERIFY_FORBIDDEN_CSP_SOURCES = ['challenges.cloudflare.com'];

function httpUrl(name, value) {
  if (!value) throw new Error(`${name} is required`);
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error(`${name} must use HTTP(S)`);
  return url;
}

/**
 * @param {{ pagesUrl: string, verifyPagesUrl: string, verifyOrigin: string, apiUrl: string, origins: string[] }} config
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ redirects: { path: string, status: number, location: string, queryPreserved: boolean | null }[], warnings: string[] }>}
 */
export async function checkDeployment({ pagesUrl, verifyPagesUrl, verifyOrigin, apiUrl, origins }, fetchImpl = fetch) {
  const pages = httpUrl('PAGES_URL', pagesUrl);
  const verifyPages = httpUrl('VERIFY_PAGES_URL', verifyPagesUrl);
  const api = httpUrl('API_URL', apiUrl);
  if (httpUrl('VERIFY_ORIGIN', verifyOrigin).origin !== verifyOrigin) {
    throw new Error('VERIFY_ORIGIN must be an exact Origin (no path, no trailing slash)');
  }
  if (!origins?.length || origins.some((origin) => new URL(origin).origin !== origin)) {
    throw new Error('At least one exact Origin is required');
  }
  const send = (url, init = {}) => fetchImpl(url, { redirect: 'error', ...init, signal: AbortSignal.timeout(10_000) });
  const request = async (url, init = {}) => {
    const response = await send(url, init);
    if (!response.ok) throw new Error(`${new URL(url).host}${new URL(url).pathname}: HTTP ${response.status}`);
    return response;
  };
  const checkIsolation = (label, res) => {
    if (res.headers.get('Cross-Origin-Opener-Policy') !== 'same-origin')
      throw new Error(`${label}: missing/invalid COOP`);
    if (!['credentialless', 'require-corp'].includes(res.headers.get('Cross-Origin-Embedder-Policy'))) {
      throw new Error(`${label}: missing/invalid COEP`);
    }
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    if (!csp.trim()) throw new Error(`${label}: missing CSP`);
    return csp;
  };

  // editor のページ
  checkIsolation('editor /', await request(new URL('/', pages)));

  // editor の旧入口 `/verify` は verify の正規の origin へ転送する
  const redirects = [];
  const warnings = [];
  for (const path of LEGACY_VERIFY_PATHS) {
    const from = new URL(path, pages);
    const res = await send(from, { redirect: 'manual' });
    const location = res.headers.get('Location');
    if (!REDIRECT_STATUSES.includes(res.status) || !location) {
      throw new Error(`editor ${path}: expected a redirect to ${verifyOrigin}, got HTTP ${res.status}`);
    }
    const target = new URL(location, from);
    if (target.origin !== verifyOrigin) {
      throw new Error(`editor ${path}: redirects to ${target.origin}, expected ${verifyOrigin}`);
    }
    const queryPreserved = from.search ? target.search === from.search : null;
    if (queryPreserved === false) {
      warnings.push(`editor ${path}: the redirect dropped the query (Location: ${location})`);
    }
    redirects.push({ path, status: res.status, location: target.href, queryPreserved });
  }

  // verify のページ (自分の CSP を持ち、Turnstile を許さない)
  const verifyCsp = checkIsolation('verify /', await request(new URL('/', verifyPages)));
  for (const source of VERIFY_FORBIDDEN_CSP_SOURCES) {
    if (verifyCsp.includes(source)) throw new Error(`verify /: CSP allows ${source}`);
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
    console.log('Post-deploy checks passed (editor and verify Pages headers, /verify redirect, signing health, CORS)');
  } catch (error) {
    console.error(`Post-deploy checks failed: ${error.message}`);
    process.exitCode = 1;
  }
}
