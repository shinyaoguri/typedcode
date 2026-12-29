/**
 * main の途中のコミットの時点のアプリ (#1585)。開発版への配信のたびに、同じ dist を `rev-<コミット>` の名前でも配信しているので、
 * コミットから URL が決まる (`scripts/app-origins.mjs` の `revisionOrigin`)。
 *
 * 配信が無いコミット (Deploy が落ちた、この仕組みより古い) もあるので、その URL の `version.json` が同じコミットを返したものだけを出す。
 */

import { revisionOrigin } from '../../../../scripts/app-origins.mjs';
import { type AppId, type HistoryCommit, PAGES_APPS, type PagesApp, parseVersionFile, sameCommit } from './model.js';
import type { ReadJson } from './request.js';

export interface AppLink {
  readonly app: AppId;
  readonly url: string;
}

/** 新しい順の `commits` から、開けるアプリのあるコミットを探す。見つかるたびに `onFound` を呼ぶ */
export type FindRevisions = (
  commits: readonly HistoryCommit[],
  onFound: (commit: HistoryCommit, links: readonly AppLink[]) => void
) => Promise<void>;

/** 同時に確かめるコミットの数。この数だけ続けて配信が無ければ、それより古いコミットにも無いとみなしてやめる */
const BATCH = 10;

export function revisionFinder(read: ReadJson): FindRevisions {
  const readLink = async (app: PagesApp, sha: string): Promise<AppLink | null> => {
    const url = `${revisionOrigin(app, sha)}/`;
    const result = await read(`${url}version.json`);
    const commit = result.ok ? parseVersionFile(result.body, app)?.cell.commit : null;
    return commit && sameCommit(commit, sha) ? { app, url } : null;
  };

  return async (commits, onFound) => {
    for (let start = 0; start < commits.length; start += BATCH) {
      const found = await Promise.all(
        commits.slice(start, start + BATCH).map(async (commit) => {
          const links = await Promise.all(PAGES_APPS.map((app) => readLink(app, commit.sha)));
          const open = links.filter((link) => link !== null);
          if (open.length > 0) onFound(commit, open);
          return open.length > 0;
        })
      );
      if (!found.includes(true)) return;
    }
  };
}
