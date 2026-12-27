/**
 * main のコミットの一覧 (#1506)。先頭から i 番目が「main より i コミット前」に当たる。
 *
 * 1 ページは 1 MB ほどあり、匿名の GitHub API は 1 時間に 60 回までなので、奥のページは中身を頼まれたときだけ読み、読んだページは
 * 使い回す。2 ページ目からは、1 ページ目で決めた先頭の SHA を起点に読む (読んでいる間に main が進んでも、番号がずれない)。
 */

import { type Failure, type HistoryCommit, type MainHead, parseCommits } from './model.js';
import { failure, GITHUB_API, type ReadJson } from './request.js';
import type { Gap } from './timeline.js';

const PER_PAGE = 100;

/** 1 つの間で読むコミットの上限 */
export const MAX_GAP_COMMITS = 1000;

export interface GapCommits {
  readonly kind: 'known';
  /** 新しい順。間が上限を超えるときは、新しい方から上限まで */
  readonly commits: readonly HistoryCommit[];
}

export interface MainHistory {
  /** main の先頭。1 ページ目から決める */
  readonly head: Promise<MainHead | Failure>;
  /** 間に入っているコミット */
  readonly readGap: (gap: Gap) => Promise<GapCommits | Failure>;
}

export function openMainHistory(read: ReadJson): MainHistory {
  const pages = new Map<number, Promise<readonly HistoryCommit[] | Failure>>();

  const readPage = async (start: string, page: number): Promise<readonly HistoryCommit[] | Failure> => {
    const result = await read(`${GITHUB_API}/commits?sha=${start}&per_page=${PER_PAGE}&page=${page}`);
    return result.ok ? (parseCommits(result.body) ?? failure('format')) : result.failure;
  };
  const isFailure = (page: readonly HistoryCommit[] | Failure): page is Failure => 'kind' in page;

  const first = readPage('main', 1);
  pages.set(1, first);
  const head = first.then((page): MainHead | Failure => {
    if (isFailure(page)) return page;
    const [latest] = page;
    return latest ? { kind: 'known', commit: latest.sha, date: latest.date } : failure('format');
  });

  const readGap = async ({ from, to, count }: Gap): Promise<GapCommits | Failure> => {
    const start = await head;
    if (start.kind !== 'known') return start;
    const shown = Math.min(count, MAX_GAP_COMMITS);
    const end = to.behind + shown;
    // 全部を読める間では、古い方の点の位置 (`from.behind` 番目) まで読んで確かめる
    const last = shown === count ? end : end - 1;

    const commits = new Map<number, HistoryCommit>();
    const numbers: number[] = [];
    for (let page = Math.floor(to.behind / PER_PAGE) + 1; page <= Math.floor(last / PER_PAGE) + 1; page++) {
      numbers.push(page);
    }
    const loaded = await Promise.all(
      numbers.map((number) => {
        const page = pages.get(number) ?? readPage(start.commit, number);
        pages.set(number, page);
        return page;
      })
    );
    for (const [i, number] of numbers.entries()) {
      const page = loaded[i];
      if (!page) continue;
      if (isFailure(page)) {
        // 覚えたままだと、開き直しても読み直せない
        pages.delete(number);
        return page;
      }
      for (const [offset, commit] of page.entries()) commits.set((number - 1) * PER_PAGE + offset, commit);
    }

    // 一覧の番号が compare の数と合わなければ、間の中身を推測しない
    if (commits.get(to.behind)?.sha !== to.mergeBase) return failure('mismatch');
    if (shown === count && commits.get(from.behind)?.sha !== from.mergeBase) return failure('mismatch');
    const inGap: HistoryCommit[] = [];
    for (let index = to.behind; index < end; index++) {
      const commit = commits.get(index);
      if (!commit) return failure('mismatch');
      inGap.push(commit);
    }
    return { kind: 'known', commits: inGap };
  };

  return { head, readGap };
}
