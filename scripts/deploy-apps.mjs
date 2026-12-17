#!/usr/bin/env node
/**
 * deploy.yml の公開するアプリを決める (#1104 / ADR-0052 §2)。`workflow_dispatch` の入力 `apps` (カンマ区切り) を読み、
 * 公開の各 job が `contains(needs.select-apps.outputs.apps, ',<アプリ>,')` で引ける形 (`,editor,verify,`) にして返す。
 *
 * - push (main の staging への公開) には入力が無いので、全アプリを公開する
 * - `workflow_dispatch` では入力をそのまま使う。空 (名前が 1 つも無い) と知らない名前は、何も公開せずに落とす
 *   (打ち間違いで「何も出なかったのに緑」にしない)
 * - 前後の空白は無視し、重なった名前は 1 つにする。順序は公開の順序に関係しない (順序は deploy.yml の needs が決める)
 *
 * 使い方 (deploy.yml の select-apps job): `GITHUB_EVENT_NAME` と `APPS_INPUT` を渡して `node scripts/deploy-apps.mjs`。
 * `GITHUB_OUTPUT` があれば `apps=,<名前>,...,` を書き足す。
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** 公開できるアプリ (`publish-app.yml` の入力 `app` と同じ名前)。push ではこれを全部出す */
export const DEPLOYABLE_APPS = ['editor', 'verify', 'author', 'workers'];

/**
 * @param {{ event: string | undefined, input: string | undefined }} options
 * @returns {string[]} 公開するアプリ (DEPLOYABLE_APPS の順)
 */
export function selectApps({ event, input }) {
  if (event !== 'workflow_dispatch') return [...DEPLOYABLE_APPS];
  const names = (input ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  const unknown = names.filter((name) => !DEPLOYABLE_APPS.includes(name));
  if (unknown.length) {
    throw new Error(`apps に知らない名前がある: ${unknown.join(', ')} (使えるのは ${DEPLOYABLE_APPS.join(', ')})`);
  }
  if (!names.length) throw new Error(`apps が空。公開するアプリを ${DEPLOYABLE_APPS.join(', ')} から選ぶ`);
  return DEPLOYABLE_APPS.filter((app) => names.includes(app));
}

/** job の output の形。前後にもカンマを付け、`contains(..., ',author,')` が名前の一部に当たらないようにする */
export const toOutput = (apps) => `,${apps.join(',')},`;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const apps = selectApps({ event: process.env.GITHUB_EVENT_NAME, input: process.env.APPS_INPUT });
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `apps=${toOutput(apps)}\n`);
    console.log(`公開するアプリ: ${apps.join(', ')}`);
  } catch (error) {
    console.error(process.env.GITHUB_ACTIONS === 'true' ? `::error::${error.message}` : error.message);
    process.exitCode = 1;
  }
}
