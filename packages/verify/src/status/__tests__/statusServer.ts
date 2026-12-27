/** 状況ページ (#1506) のテストが使う、各環境と GitHub の応答の代わり。URL ごとに本文かステータスを決める */

import { environmentTargets } from '../environments.js';
import type { Fetch } from '../sources.js';

export const GITHUB = 'https://api.github.com/repos/shinyaoguri/typedcode';
export const V1_COMMIT = '5ccd31ad73b30edc4a1322111024e1f8f43300c1';

export const TARGETS = environmentTargets({
  editor: 'https://staging-editor.example',
  verify: 'https://staging-verify.example',
  author: 'https://staging-author.example',
});

export type Answer = { status?: number; body: unknown } | 'offline' | 'hang' | 'html';

export function versionFile(app: string, version: string, gitCommit: string, extra: Record<string, unknown> = {}) {
  const dates = { gitCommitDate: '2026-12-27T16:00:00+09:00', buildDate: '2026-12-27T08:31:08.000Z' };
  return { body: { app, version, gitCommit, ...dates, ...extra } };
}

function health(version: string, gitCommit: string) {
  return { body: { status: 'ok', signing: { ok: true, keyId: 'k' }, version, gitCommit } };
}

/** staging と beta は同じコミット、production は `version.json` を持たない v1.5.1 */
export function answers(): Record<string, Answer> {
  const [staging, beta] = ['dev+53593f6', '2027.2.0-beta.24'];
  return {
    'https://staging-editor.example/version.json': versionFile('editor', staging, '53593f6', {
      apiOrigin: 'https://api-staging.example',
    }),
    'https://staging-verify.example/version.json': versionFile('verify', staging, '53593f6'),
    'https://staging-author.example/version.json': versionFile('author', staging, '53593f6'),
    'https://api-staging.example/health': health(staging, '53593f6'),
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
    [`${GITHUB}/deployments`]: {
      body: [
        { id: 3, ref: 'v2027.2.0', sha: 'a'.repeat(40) },
        { id: 2, ref: 'v1.5.1', sha: V1_COMMIT },
        { id: 1, ref: 'v1.5.0', sha: 'b'.repeat(40) },
      ],
    },
    [`${GITHUB}/deployments/3/statuses`]: { body: [{ state: 'waiting', created_at: '2027-02-01T00:00:00Z' }] },
    [`${GITHUB}/deployments/2/statuses`]: { body: [{ state: 'success', created_at: '2026-11-20T06:23:43Z' }] },
    [`${GITHUB}/compare/53593f6...main`]: { body: { ahead_by: 0, behind_by: 0 } },
    [`${GITHUB}/compare/53593f67...main`]: { body: { ahead_by: 0, behind_by: 0 } },
    [`${GITHUB}/compare/${V1_COMMIT}...main`]: { body: { ahead_by: 312, behind_by: 1 } },
  };
}

/** `answers` を返す fetch と、読みに来た URL (クエリを除く) の記録。決めていない URL は届かない */
export function serve(table: Record<string, Answer>): { fetch: Fetch; requested: string[] } {
  const requested: string[] = [];
  const fetch: Fetch = async (url, init) => {
    const key = url.split('?')[0] ?? url;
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
