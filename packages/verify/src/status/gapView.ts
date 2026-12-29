/**
 * 点の間に入った変更 (#1506) の描画。開いたときに初めて一覧を読み、その後で、途中のコミットのアプリを確かめる (#1585)。
 *
 * 件名は外から来た文字列なので textContent で入れる (`dom.ts` の `element`)。PR の番号は `timeline.ts` が数字だけを通す。
 */

import { appLinks, commitLink, element, externalLink, formatCount, REPOSITORY_URL } from './dom.js';
import type { GapCommits, MainHistory } from './history.js';
import { describeFailure, type Failure, type HistoryCommit } from './model.js';
import type { FindRevisions } from './revisions.js';
import { CHANGE_KIND_NAMES, countKinds, type Gap, parseSubject, pointName } from './timeline.js';

/** 間の中身の読み方。どちらも、間を開いたときに初めて呼ぶ */
export interface GapSources {
  readonly readGap: MainHistory['readGap'];
  readonly findRevisions: FindRevisions;
}

function renderCommit({ sha, subject }: HistoryCommit): HTMLElement {
  const { kind, text, pr } = parseSubject(subject);
  const title = element('span', 'gap-subject', pr === null ? text : externalLink(`${REPOSITORY_URL}/pull/${pr}`, text));
  const item = element('li', '', element('span', 'gap-kind', CHANGE_KIND_NAMES[kind]), title, commitLink(sha));
  item.dataset.commit = sha;
  item.dataset.kind = kind;
  return item;
}

function renderChanges({ from, to, count }: Gap, { commits }: GapCommits): Node[] {
  const compare = `${REPOSITORY_URL}/compare/${from.mergeBase}...${to.mergeBase}`;
  const summary = element('p', 'gap-summary', element('span', '', countKinds(commits)));
  if (commits.length < count) summary.append(element('span', '', `新しい方から ${formatCount(commits.length)} 件`));
  summary.append(element('span', 'gap-note'), externalLink(compare, 'GitHub で差分を見る'));
  return [summary, element('ol', 'gap-commits', ...commits.map(renderCommit))];
}

/** 一覧の行に、そのコミットの時点のアプリを開くリンクを足す。確かめ終わるまでの間も、一覧は読める */
async function addRevisionLinks(
  details: HTMLElement,
  commits: readonly HistoryCommit[],
  findRevisions: FindRevisions
): Promise<void> {
  const rows = new Map(
    [...details.querySelectorAll<HTMLElement>('li[data-commit]')].map((li) => [li.dataset.commit, li])
  );
  const note = details.querySelector<HTMLElement>('.gap-note') as HTMLElement;
  note.textContent = '各時点のアプリを確認中';
  details.dataset.revisions = 'loading';
  let found = 0;
  await findRevisions(commits, ({ sha }, links) => {
    found += 1;
    rows.get(sha)?.append(appLinks(links, sha.slice(0, 7), ''));
  });
  note.textContent =
    found > 0
      ? '右端から、その時点のアプリを開けます (API は今の開発版)'
      : 'その時点のアプリを開けるコミットはありません';
  details.dataset.revisions = 'ready';
}

export function renderGap(gap: Gap, { readGap, findRevisions }: GapSources): HTMLElement {
  const changes = element('div', 'timeline-gap-changes');
  const names = element('span', 'visually-hidden', `${pointName(gap.from)} から ${pointName(gap.to)} まで `);
  const details = element(
    'details',
    'timeline-gap-details',
    element('summary', '', names, `${formatCount(gap.count)} コミット`),
    changes
  );
  details.dataset.count = String(gap.count);
  details.dataset.state = 'closed';

  const show = (result: GapCommits | Failure) => {
    details.dataset.state = result.kind === 'known' ? 'ready' : 'unavailable';
    changes.replaceChildren(
      ...(result.kind === 'known'
        ? renderChanges(gap, result)
        : [element('p', 'status-problem', `一覧を読めない (${describeFailure(result)})。開き直すと読み直します。`)])
    );
    if (result.kind === 'known') void addRevisionLinks(details, result.commits, findRevisions);
  };
  // 奥のページは大きいので、開いたときに初めて読む。読めなかったときは、開き直せば読み直す
  details.addEventListener('toggle', () => {
    if (!details.open || details.dataset.state === 'loading' || details.dataset.state === 'ready') return;
    details.dataset.state = 'loading';
    changes.replaceChildren(element('p', 'status-detail', '読み込み中'));
    void readGap(gap).then(show);
  });
  return details;
}
