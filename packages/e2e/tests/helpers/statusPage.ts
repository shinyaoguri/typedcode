import type { Page } from '@playwright/test';
import { E2E_PORTS } from '../../ports.js';

/**
 * 検証 Web の状況ページ (`/status/`。#1506) を、外部の応答をすべてモックして開く。
 *
 * dev サーバの「staging」の行は手元の dev サーバを指すので、その origin の `version.json` も差し替える。決めていない要求は
 * すべて止め、実際の環境と GitHub には 1 つも届かせない。
 */

/** 状況ページを配る検証 Web の origin */
const VERIFY_ORIGIN = new URL(process.env.E2E_VERIFY_URL ?? `http://localhost:${E2E_PORTS.verify}/`).origin;
const EDITOR_ORIGIN = `http://localhost:${E2E_PORTS.editor}`;
const AUTHOR_ORIGIN = `http://localhost:${E2E_PORTS.author}`;
const GITHUB = 'https://api.github.com/repos/shinyaoguri/typedcode';

const MAIN = '53593f6';
export const V1_COMMIT = '5ccd31ad73b30edc4a1322111024e1f8f43300c1';

const versionFile = (app: string, version: string, gitCommit: string, extra: Record<string, unknown> = {}) => ({
  app,
  version,
  gitCommit,
  gitCommitDate: '2026-12-27T16:00:00+09:00',
  buildDate: '2026-12-27T08:31:08.000Z',
  ...extra,
});

const health = (version: string, gitCommit: string) => ({
  status: 'ok',
  signing: { ok: true, keyId: 'mock' },
  version,
  gitCommit,
});

/**
 * 応答の表 (クエリを除いた URL → JSON)。staging と beta は同じコミットで表記の長さだけが違い、production は `version.json` を
 * まだ持たない v1.5.1 (editor の origin はページの HTML を返し、verify と author の origin は無い)
 */
export function statusResponses(): Record<string, unknown> {
  const [staging, beta] = [`dev+${MAIN}`, '2027.2.0-beta.24'];
  return {
    [`${EDITOR_ORIGIN}/version.json`]: versionFile('editor', staging, MAIN, {
      apiOrigin: 'https://api-staging.example.workers.dev',
    }),
    [`${VERIFY_ORIGIN}/version.json`]: versionFile('verify', staging, MAIN),
    [`${AUTHOR_ORIGIN}/version.json`]: versionFile('author', staging, MAIN),
    'https://api-staging.example.workers.dev/health': health(staging, MAIN),
    'https://beta.typedcode.dev/version.json': versionFile('editor', beta, `${MAIN}7`, {
      apiOrigin: 'https://api-beta.example.workers.dev',
    }),
    'https://verify-beta.typedcode.dev/version.json': versionFile('verify', beta, `${MAIN}7`),
    'https://author-beta.typedcode.dev/version.json': versionFile('author', beta, `${MAIN}7`),
    'https://api-beta.example.workers.dev/health': health(beta, `${MAIN}7`),
    'https://typedcode.dev/version.json': '<!DOCTYPE html>',
    [`${GITHUB}/deployments`]: [{ id: 1, ref: 'v1.5.1', sha: V1_COMMIT }],
    [`${GITHUB}/deployments/1/statuses`]: [{ state: 'success', created_at: '2026-11-20T06:23:43Z' }],
    [`${GITHUB}/compare/${MAIN}...main`]: { ahead_by: 0, behind_by: 0 },
    [`${GITHUB}/compare/${MAIN}7...main`]: { ahead_by: 0, behind_by: 0 },
    [`${GITHUB}/compare/${V1_COMMIT}...main`]: { ahead_by: 312, behind_by: 1 },
  };
}

/** `responses` だけが届く状態で、状況ページを開く。`responses` は開いた後に書き換えてよい (次の取得から効く) */
export async function openStatusPage(page: Page, responses: Record<string, unknown>): Promise<void> {
  await page.route(
    (url) => url.origin !== VERIFY_ORIGIN || url.pathname === '/version.json',
    (route) => {
      const body = responses[route.request().url().split('?')[0] ?? ''];
      if (body === undefined) return route.abort('connectionrefused');
      return route.fulfill({
        headers: { 'Access-Control-Allow-Origin': '*' },
        contentType: 'application/json',
        body: typeof body === 'string' ? body : JSON.stringify(body),
      });
    }
  );
  await page.goto(`${VERIFY_ORIGIN}/status/`);
}
