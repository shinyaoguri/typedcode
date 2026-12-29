import { describe, expect, it } from 'vitest';
import type { HistoryCommit } from '../model.js';
import { jsonReader } from '../request.js';
import { revisionFinder } from '../revisions.js';
import { type Answer, serve, versionFile } from './statusServer.js';

/** 先頭の 12 桁がコミットごとに違う SHA */
const sha = (index: number) => index.toString(16).padStart(4, '0').padEnd(40, 'a');

const HOSTS = { editor: 'typedcode', verify: 'typedcode-verify', author: 'typedcode-author' };
type App = keyof typeof HOSTS;

const urlOf = (app: App, commit: string) => `https://rev-${commit.slice(0, 12)}.${HOSTS[app]}.pages.dev/`;
/** `target` の時点の `app` の配信。`commit` は中身が名乗るコミット */
const revision = (app: App, target: string, commit = target.slice(0, 7)): Record<string, Answer> => ({
  [`${urlOf(app, target)}version.json`]: versionFile(app, `dev+${commit}`, commit),
});

async function find(count: number, table: Record<string, Answer>) {
  const { fetch, requested } = serve(table);
  const commits = Array.from(
    { length: count },
    (_, index): HistoryCommit => ({ sha: sha(index), date: '2026-12-29T00:00:00Z', subject: 'fix: x' })
  );
  const found: Record<string, string[]> = {};
  await revisionFinder(jsonReader({ fetch }))(commits, (commit, links) => {
    found[commit.sha] = links.map(({ url }) => url);
  });
  return { found, requested };
}

describe('revisionFinder', () => {
  it('gives the apps that answer as that commit, and leaves out the others', async () => {
    const [all, one, wrong] = [sha(0), sha(1), sha(2)];
    const { found } = await find(4, {
      ...revision('editor', all),
      ...revision('verify', all),
      ...revision('author', all),
      ...revision('author', one),
      ...revision('editor', wrong, 'fffffff'),
      [`${urlOf('verify', wrong)}version.json`]: 'html',
    });
    expect(found).toEqual({
      [all]: [urlOf('editor', all), urlOf('verify', all), urlOf('author', all)],
      [one]: [urlOf('author', one)],
    });
  });

  it('goes on past a few commits without a deployment, and stops asking once ten in a row have none', async () => {
    const { found, requested } = await find(300, revision('editor', sha(9)));
    expect(Object.keys(found)).toEqual([sha(9)]);
    // 1 組目 (0〜9) で見つかり、2 組目 (10〜19) で 1 つも無いのでやめる
    expect(requested).toHaveLength(20 * 3);
  });
});
