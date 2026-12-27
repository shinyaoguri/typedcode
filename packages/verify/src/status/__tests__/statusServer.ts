/** 状況ページ (#1506) のテストが使う、各環境と GitHub の応答の代わり。URL ごとに本文かステータスを決める */

import { environmentTargets } from '../environments.js';
import type { Fetch } from '../request.js';

export const GITHUB = 'https://api.github.com/repos/shinyaoguri/typedcode';
export const V1_COMMIT = '5ccd31ad73b30edc4a1322111024e1f8f43300c1';
/** main の先頭 */
export const HEAD = '53593f67a22e7176b28190988ba1d376fc85d0ba';
/** v1.5.1 が main から分かれたコミット (先頭から 312 番目) */
export const V1_MERGE_BASE = '2e3a6e942debb9205c96daf85b700992c0f80f1a';
const HISTORY_LENGTH = 320;
const SUBJECTS = [
  'feat(verify): 一覧を出す',
  'fix(editor): 表示を直す',
  'test(shared): 期待値を直す',
  'chore: 更新する',
];

/** main の先頭から `index` 番目のコミットの SHA */
export function historySha(index: number): string {
  if (index === 0) return HEAD;
  return index === 312 ? V1_MERGE_BASE : index.toString(16).padStart(40, 'c');
}

/** main のコミットの一覧の 1 ページ */
export function historyPage(page: number): { body: unknown[] } {
  const from = (page - 1) * 100;
  const length = Math.max(0, Math.min(100, HISTORY_LENGTH - from));
  const body = Array.from({ length }, (_, offset) => {
    const index = from + offset;
    const message = `${SUBJECTS[index % SUBJECTS.length]} (#${1505 - index})\n\n本文`;
    return { sha: historySha(index), commit: { message, committer: { date: '2026-12-27T04:45:42Z' } } };
  });
  return { body };
}

export function compare(behind: number, ahead = 0, mergeBase = historySha(behind)) {
  return { body: { ahead_by: behind, behind_by: ahead, merge_base_commit: { sha: mergeBase } } };
}

export const TARGETS = environmentTargets({
  editor: 'https://dev-editor.example',
  verify: 'https://dev-verify.example',
  author: 'https://dev-author.example',
});

export type Answer = { status?: number; body: unknown } | 'offline' | 'hang' | 'html';

export function versionFile(app: string, version: string, gitCommit: string, extra: Record<string, unknown> = {}) {
  const dates = { gitCommitDate: '2026-12-27T16:00:00+09:00', buildDate: '2026-12-27T08:31:08.000Z' };
  return { body: { app, version, gitCommit, ...dates, ...extra } };
}

function health(version: string, gitCommit: string) {
  return { body: { status: 'ok', signing: { ok: true, keyId: 'k' }, version, gitCommit } };
}

/** dev と beta は同じコミット、production は `version.json` を持たない v1.5.1 */
export function answers(): Record<string, Answer> {
  const [dev, beta] = ['dev+53593f6', '2027.2.0-beta.24'];
  return {
    'https://dev-editor.example/version.json': versionFile('editor', dev, '53593f6', {
      apiOrigin: 'https://api-staging.example',
    }),
    'https://dev-verify.example/version.json': versionFile('verify', dev, '53593f6'),
    'https://dev-author.example/version.json': versionFile('author', dev, '53593f6'),
    'https://api-staging.example/health': health(dev, '53593f6'),
    'https://beta.typedcode.dev/version.json': versionFile('editor', beta, '53593f67', {
      apiOrigin: 'https://api-beta.example',
    }),
    'https://verify-beta.typedcode.dev/version.json': versionFile('verify', beta, '53593f67'),
    'https://author-beta.typedcode.dev/version.json': versionFile('author', beta, '53593f67'),
    'https://api-beta.example/health': health(beta, '53593f67'),
    // 無いファイルには、アプリの index.html が 200 で返る
    'https://typedcode.dev/version.json': 'html',
    'https://verify.typedcode.dev/version.json': 'offline',
    'https://author.typedcode.dev/version.json': 'offline',
    [`${GITHUB}/deployments?environment=production`]: {
      body: [
        { id: 3, ref: 'v2027.2.0', sha: 'a'.repeat(40) },
        { id: 2, ref: 'v1.5.1', sha: V1_COMMIT },
        { id: 1, ref: 'v1.5.0', sha: 'b'.repeat(40) },
      ],
    },
    [`${GITHUB}/deployments/3/statuses`]: { body: [{ state: 'waiting', created_at: '2027-02-01T00:00:00Z' }] },
    [`${GITHUB}/deployments/2/statuses`]: { body: [{ state: 'success', created_at: '2026-11-20T06:23:43Z' }] },
    ...Object.fromEntries([1, 2, 3, 4].map((page) => [`${GITHUB}/commits?page=${page}`, historyPage(page)])),
    [`${GITHUB}/compare/53593f6...${HEAD}`]: compare(0),
    [`${GITHUB}/compare/53593f67...${HEAD}`]: compare(0),
    [`${GITHUB}/compare/${V1_COMMIT}...${HEAD}`]: compare(312, 1),
  };
}

/** 応答の表の鍵。コミットの一覧はページ、配信の一覧は環境で分け、ほかはクエリを除く */
function keyOf(url: string): string {
  const { origin, pathname, searchParams } = new URL(url);
  const parameter = pathname.endsWith('/commits') ? 'page' : pathname.endsWith('/deployments') ? 'environment' : null;
  return `${origin}${pathname}${parameter ? `?${parameter}=${searchParams.get(parameter)}` : ''}`;
}

/** 表のとおりに答える fetch と、読みに来た URL (`keyOf` の形) の記録。決めていない URL は届かない */
export function serve(table: Record<string, Answer>): { fetch: Fetch; requested: string[] } {
  const requested: string[] = [];
  const fetch: Fetch = async (url, init) => {
    const key = keyOf(url);
    requested.push(key);
    const answer = table[key] ?? 'offline';
    if (answer === 'offline') throw new TypeError('Failed to fetch');
    if (answer === 'hang') {
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      });
    }
    if (answer === 'html') return new Response('<!DOCTYPE html>', { status: 200 });
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200 });
  };
  return { fetch, requested };
}
