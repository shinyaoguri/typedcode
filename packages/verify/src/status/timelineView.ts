/**
 * 「main の履歴での位置」の図 (#1506) の描画。点の並びは `ol` なので、読み上げでも古い順に、前の点からの数と一緒に伝わる。
 *
 * 件名は外から来た文字列なので textContent で入れる (`dom.ts` の `element`)。PR の番号は `timeline.ts` が数字だけを通す。
 */

import { appLinks, commitLine, commitLink, element, externalLink, REPOSITORY_URL, required } from './dom.js';
import type { GapCommits, MainHistory } from './history.js';
import { ENVIRONMENT_NAMES, describeFailure, type Failure, type HistoryCommit } from './model.js';
import type { FindRevisions } from './revisions.js';
import {
  appsNote,
  CHANGE_KIND_NAMES,
  CHANGE_KINDS,
  type ChangeKind,
  type Gap,
  gapsOf,
  groupByKind,
  type PointEnvironment,
  pointName,
  splitSubject,
  type Timeline,
  type TimelinePoint,
  type Unplaced,
} from './timeline.js';

/** これより点が多いと横に並びきらないので、広い画面でも縦に並べる */
const MAX_HORIZONTAL_POINTS = 4;

/** 間の中身の読み方。どちらも、間を開いたときに初めて呼ぶ */
export interface GapSources {
  readonly readGap: MainHistory['readGap'];
  readonly findRevisions: FindRevisions;
}

const formatCount = (count: number) => count.toLocaleString('ja-JP');

function renderEnvironment({ id, apps, versions, days, links }: PointEnvironment): HTMLElement {
  const name = element('strong', '', ENVIRONMENT_NAMES[id]);
  const block = element(
    'div',
    'timeline-environment',
    element('div', '', name, appsNote({ apps })),
    element('div', 'status-version', versions.join('・') || '版が分からない'),
    element('div', 'status-detail', days.length > 0 ? `配信 ${days.join('・')}` : '配信した日が分からない')
  );
  if (links.length > 0) block.append(appLinks('div', links, ENVIRONMENT_NAMES[id]));
  block.dataset.environment = id;
  return block;
}

function renderPoint(point: TimelinePoint, gap: Gap | undefined): HTMLElement {
  const { label, commit, environments, mainDay, behind, ahead } = point;
  const body = element('div', 'timeline-point', ...environments.map(renderEnvironment));
  if (mainDay !== null) {
    body.append(
      element(
        'div',
        'timeline-environment',
        element('div', '', element('strong', '', 'main の先頭')),
        element('div', 'status-detail', `コミット ${mainDay}`)
      )
    );
  }
  body.append(commitLine('div', label, commit));
  if (ahead > 0) body.append(element('div', 'timeline-ahead', `main に無いコミット ${formatCount(ahead)} 個`));

  const item = element('li', '');
  if (gap) {
    const before = element('span', 'visually-hidden', '1 つ前の点から ');
    item.append(element('div', 'timeline-gap', element('span', '', before, `${formatCount(gap.count)} コミット`)));
    item.dataset.gap = String(gap.count);
  }
  item.append(body);
  item.dataset.environments = environments.map(({ id }) => id).join(' ');
  item.dataset.main = String(mainDay !== null);
  item.dataset.behind = String(behind);
  item.dataset.ahead = String(ahead);
  if (label !== null) item.dataset.commitGroup = label;
  return item;
}

function renderCommit({ sha, subject }: HistoryCommit): HTMLElement {
  const { text, pr } = splitSubject(subject);
  const item = element('li', '', commitLink(sha), ' ', text);
  item.dataset.commit = sha;
  if (pr !== null) item.append(' ', externalLink(`${REPOSITORY_URL}/pull/${pr}`, `#${pr}`));
  return item;
}

function renderChanges(gap: Gap, { commits }: GapCommits): Node[] {
  const groups = groupByKind(commits);
  const heading = (kind: ChangeKind) => `${CHANGE_KIND_NAMES[kind]} ${formatCount(groups[kind].length)}`;
  const list = (kind: ChangeKind) => {
    const ul = element('ul', 'timeline-changes', ...groups[kind].map(renderCommit));
    ul.dataset.kind = kind;
    ul.dataset.count = String(groups[kind].length);
    return ul;
  };
  const nodes: Node[] = [element('p', '', CHANGE_KINDS.map(heading).join('・'))];
  if (commits.length < gap.count) {
    const shown = formatCount(commits.length);
    nodes.push(element('p', 'status-note', `間が長いので、新しい方から ${shown} コミットまでの件数と一覧です。`));
  }
  for (const kind of CHANGE_KINDS) {
    if (groups[kind].length === 0) continue;
    if (kind === 'other') {
      // 利用者に見えない変更は折りたたむ
      nodes.push(element('details', 'timeline-other', element('summary', '', heading(kind)), list(kind)));
    } else {
      nodes.push(element('h3', '', heading(kind)), list(kind));
    }
  }
  return nodes;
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
  const note = element('p', 'status-note', '各コミットの時点のアプリを確かめています。');
  details.querySelector('.timeline-gap-changes')?.prepend(note);
  details.dataset.revisions = 'loading';
  let found = 0;
  await findRevisions(commits, ({ sha }, links) => {
    found += 1;
    rows.get(sha)?.append(' ', appLinks('span', links, sha.slice(0, 7)));
  });
  note.textContent =
    found > 0
      ? 'アプリの名前 (editor など) を押すと、そのコミットの時点のアプリが開きます。API は、いまの開発版のものです。'
      : 'この間に、開けるアプリはありません。';
  details.dataset.revisions = 'ready';
}

function renderGap(gap: Gap, { readGap, findRevisions }: GapSources): HTMLElement {
  const { from, to, count } = gap;
  const changes = element('div', 'timeline-gap-changes');
  const compare = `${REPOSITORY_URL}/compare/${from.mergeBase}...${to.mergeBase}`;
  const details = element(
    'details',
    'timeline-gap-details',
    element('summary', '', `${pointName(from)} → ${pointName(to)}: ${formatCount(count)} コミット`),
    changes,
    element('p', '', externalLink(compare, 'GitHub で差分を見る'))
  );
  details.dataset.count = String(count);
  details.dataset.state = 'closed';

  const show = (result: GapCommits | Failure) => {
    details.dataset.state = result.kind === 'known' ? 'ready' : 'unavailable';
    changes.replaceChildren(
      ...(result.kind === 'known'
        ? renderChanges(gap, result)
        : [element('p', 'status-unavailable', `一覧を読めない (${describeFailure(result)})。開き直すと読み直します。`)])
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

function renderUnplaced({ id, apps }: Unplaced): HTMLElement {
  const line = element('li', '', `${ENVIRONMENT_NAMES[id]}${appsNote({ apps })}: 位置が分からない`);
  line.dataset.environment = id;
  return line;
}

/** 図と、間ごとの中身と、位置の分からない環境を描く */
export function renderTimeline(timeline: Timeline, sources: GapSources): void {
  const ready = timeline.kind === 'ready';
  const points = ready ? timeline.points : [];
  const gaps = gapsOf(points);

  required('status-timeline').dataset.state = timeline.kind;
  const message = required('timeline-message');
  message.hidden = ready;
  message.textContent =
    timeline.kind === 'unavailable' ? `main の先頭が分からない (${describeFailure(timeline)})` : '読み込み中';

  const list = required('timeline-points');
  list.classList.toggle('is-long', points.length > MAX_HORIZONTAL_POINTS);
  list.replaceChildren(...points.map((point, index) => renderPoint(point, gaps[index - 1])));
  required('timeline-unplaced').replaceChildren(...(ready ? timeline.unplaced.map(renderUnplaced) : []));
  required('timeline-gaps').replaceChildren(
    ...gaps.filter(({ count }) => count > 0).map((gap) => renderGap(gap, sources))
  );
}
