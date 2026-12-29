import type { Page } from '@playwright/test';
import { E2E_PORTS } from '../../ports.js';

/**
 * 検証 Web の状況ページ (`/status/`。#1506) を、外部の応答をすべてモックして開く。
 *
 * dev サーバの「dev」の行は手元の dev サーバを指すので、その origin の `version.json` も差し替える。決めていない要求は
 * すべて止め、実際の環境と GitHub には 1 つも届かせない。
 */

/** 状況ページを配る検証 Web の origin */
const VERIFY_ORIGIN = new URL(process.env.E2E_VERIFY_URL ?? `http://localhost:${E2E_PORTS.verify}/`).origin;
const EDITOR_ORIGIN = `http://localhost:${E2E_PORTS.editor}`;
const AUTHOR_ORIGIN = `http://localhost:${E2E_PORTS.author}`;
const GITHUB = 'https://api.github.com/repos/shinyaoguri/typedcode';

const MAIN = '53593f6';
/** main の先頭 */
const HEAD = '53593f67a22e7176b28190988ba1d376fc85d0ba';
/** beta を main の先頭より前に置くときの、beta のコミットの位置 */
export const BETA_BEHIND = 4;
/** v1.5.1 が分かれたコミットの位置 */
const V1_BEHIND = 312;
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

const historySha = (index: number) => (index === 0 ? HEAD : `b${index.toString(16)}`.padEnd(40, 'c'));

/** main のコミットの件名 (新しい順)。先頭から 4 つが beta と main の間に入る */
const LATEST_SUBJECTS = [
  'feat(author): 試験の設定を 1 つのタブにまとめる (#1504)',
  'fix(editor): 実行を止めた後の表示を直す (#1503)',
  'test(e2e): 夜間の検査の期待値を直す (#1502)',
  'feat(verify): 提出物 1 件を 1 行にした一覧を出す (#1501)',
];
const OLDER_TYPES = ['fix(editor)', 'feat(verify)', 'docs', 'fix(workers)', 'perf(shared)', 'refactor(shared)'];

/** main のコミットの一覧の 1 ページ。要らない所は実物と同じ形に作らない */
function historyPage(page: number): unknown[] {
  return Array.from({ length: 100 }, (_, offset) => {
    const index = (page - 1) * 100 + offset;
    const older = `${OLDER_TYPES[index % OLDER_TYPES.length]}: 変更 ${index} (#${1500 - index})`;
    const message = LATEST_SUBJECTS[index] ?? older;
    return { sha: historySha(index), commit: { message, committer: { date: '2026-12-27T04:45:42Z' } } };
  });
}

const compare = (behind: number, ahead = 0) => ({
  ahead_by: behind,
  behind_by: ahead,
  merge_base_commit: { sha: historySha(behind) },
});

/** 応答の表の鍵。コミットの一覧はページ、配信の一覧は環境で分け、ほかはクエリを除く */
function keyOf(requested: string): string {
  const { origin, pathname, searchParams } = new URL(requested);
  const parameter = pathname.endsWith('/commits') ? 'page' : pathname.endsWith('/deployments') ? 'environment' : null;
  return `${origin}${pathname}${parameter ? `?${parameter}=${searchParams.get(parameter)}` : ''}`;
}

/**
 * 応答の表 (`keyOf` の形 → JSON)。dev は main の先頭にあり、beta は既定では同じコミットで表記の長さだけが違う
 * (`betaBehind` を渡すと、そのコミット数だけ前)。production は `version.json` をまだ持たない v1.5.1 (editor の origin はページの
 * HTML を返し、verify と author の origin は無い)
 */
export function statusResponses({ betaBehind = 0 } = {}): Record<string, unknown> {
  const betaCommit = historySha(betaBehind).slice(0, 8);
  const [dev, beta] = [`dev+${MAIN}`, '2027.2.0-beta.24'];
  return {
    [`${EDITOR_ORIGIN}/version.json`]: versionFile('editor', dev, MAIN, {
      apiOrigin: 'https://api-staging.example.workers.dev',
    }),
    [`${VERIFY_ORIGIN}/version.json`]: versionFile('verify', dev, MAIN),
    [`${AUTHOR_ORIGIN}/version.json`]: versionFile('author', dev, MAIN),
    'https://api-staging.example.workers.dev/health': health(dev, MAIN),
    'https://beta.typedcode.dev/version.json': versionFile('editor', beta, betaCommit, {
      apiOrigin: 'https://api-beta.example.workers.dev',
    }),
    'https://verify-beta.typedcode.dev/version.json': versionFile('verify', beta, betaCommit),
    'https://author-beta.typedcode.dev/version.json': versionFile('author', beta, betaCommit),
    'https://api-beta.example.workers.dev/health': health(beta, betaCommit),
    'https://typedcode.dev/version.json': '<!DOCTYPE html>',
    [`${GITHUB}/deployments?environment=production`]: [{ id: 1, ref: 'v1.5.1', sha: V1_COMMIT }],
    [`${GITHUB}/deployments/1/statuses`]: [{ state: 'success', created_at: '2026-11-20T06:23:43Z' }],
    ...Object.fromEntries([1, 2, 3, 4].map((page) => [`${GITHUB}/commits?page=${page}`, historyPage(page)])),
    [`${GITHUB}/compare/${betaCommit}...${HEAD}`]: compare(betaBehind),
    [`${GITHUB}/compare/${MAIN}...${HEAD}`]: compare(0),
    [`${GITHUB}/compare/${V1_COMMIT}...${HEAD}`]: compare(V1_BEHIND, 1),
  };
}

/** beta を、`version.json` を足す前に出した v2027.2.0-beta.24 にする (アプリはページの HTML を返し、配信の記録だけがある) */
export function publishBetaWithoutVersionFile(responses: Record<string, unknown>): void {
  const sha = historySha(BETA_BEHIND);
  for (const origin of ['beta', 'verify-beta', 'author-beta']) {
    responses[`https://${origin}.typedcode.dev/version.json`] = '<!DOCTYPE html>';
  }
  responses[`${GITHUB}/deployments?environment=beta`] = [{ id: 2, ref: 'v2027.2.0-beta.24', sha }];
  responses[`${GITHUB}/deployments/2/statuses`] = [{ state: 'success', created_at: '2026-12-27T05:07:05Z' }];
  responses[`${GITHUB}/compare/${sha}...${HEAD}`] = compare(BETA_BEHIND);
}

/** main の先頭から `index` 番目のコミットの時点のアプリを、開発版の `rev-<コミット>` の配信として足す */
export function publishRevision(responses: Record<string, unknown>, index: number): void {
  const sha = historySha(index);
  for (const [app, project] of [
    ['editor', 'typedcode'],
    ['verify', 'typedcode-verify'],
    ['author', 'typedcode-author'],
  ] as const) {
    const url = `https://rev-${sha.slice(0, 12)}.${project}.pages.dev/version.json`;
    responses[url] = versionFile(app, `dev+${sha.slice(0, 7)}`, sha.slice(0, 7));
  }
}

/** `responses` だけが届く状態で、状況ページを開く。`responses` は開いた後に書き換えてよい (次の取得から効く) */
export async function openStatusPage(page: Page, responses: Record<string, unknown>): Promise<void> {
  await page.route(
    (url) => url.origin !== VERIFY_ORIGIN || url.pathname === '/version.json',
    (route) => {
      const body = responses[keyOf(route.request().url())];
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
