/**
 * 状況ページ (#1506) の描画。main の履歴を上が新しい 1 本の線で描き、環境ごとの版・コミット・アプリを開くボタンを、その位置に
 * 1 回だけ出す (#1591)。間に入った変更は `gapView.ts`。
 *
 * 版・コミット・理由は外から来た文字列なので、必ず textContent で入れる。href に入れるコミットは `model.ts` が 16 進だけを通す。
 * 状態契約 (`data-*`) は docs/status-page.md。
 */

import { appLinks, commitLink, element, formatCount, required } from './dom.js';
import { type GapSources, renderGap } from './gapView.js';
import { describeFailure, ENVIRONMENT_NAMES, formatJst, sameCommit } from './model.js';
import { appsNote, type Deployed, type Gap, gapsOf, MAIN_NAME, type Timeline, type TimelinePoint } from './timeline.js';

/** `dev+<コミット>` は隣のコミットと同じことを言うので、画面には出さない */
function shownVersions({ versions, commit }: Deployed): string[] {
  const repeats = (version: string) =>
    commit !== null && version.startsWith('dev+') && sameCommit(version.slice('dev+'.length), commit);
  return versions.filter((version) => !repeats(version));
}

function renderDeployed(own: Deployed, position: string[] = []): HTMLElement {
  const { id, apps, commit, versions, days, recorded, links, problems } = own;
  const name = `${ENVIRONMENT_NAMES[id]}${appsNote(own)}`;
  const heading = element('h2', '', name);
  const version = shownVersions(own).join('・');
  if (version) heading.append(' ', element('span', 'status-version', version));

  const details: (Node | string)[] = commit === null ? [] : [commitLink(commit)];
  if (days.length > 0) details.push(`${days.join('・')} 配信${recorded ? ' (GitHub の記録)' : ''}`);
  details.push(...position);

  const block = element(
    'div',
    'status-environment',
    element(
      'div',
      'status-environment-main',
      heading,
      element('p', 'status-detail', ...details.map((detail) => element('span', '', detail))),
      ...problems.map((problem) => element('p', 'status-problem', problem))
    )
  );
  if (links.length > 0) block.append(appLinks(links, name, 'btn btn-secondary'));
  block.dataset.environment = id;
  block.dataset.apps = apps.join(' ');
  if (versions.length > 0) block.dataset.version = versions.join(' ');
  if (commit !== null) block.dataset.commit = commit;
  block.dataset.recorded = String(recorded);
  block.dataset.problems = String(problems.length);
  return block;
}

function renderPoint(point: TimelinePoint, gap: Gap | undefined, sources: GapSources): HTMLElement {
  const { commit, environments, mainDay, behind, ahead } = point;
  const position: string[] = [];
  if (mainDay !== null) position.push(MAIN_NAME);
  if (ahead > 0) position.push(`main に無い変更 ${formatCount(ahead)} 件`);

  const item = element('li', '', ...environments.map((own) => renderDeployed(own, position)));
  if (environments.length === 0) {
    const day = element('span', 'status-detail', mainDay ?? '');
    item.append(element('div', 'timeline-main', MAIN_NAME, commitLink(commit), day));
  }
  if (gap) {
    item.dataset.gap = String(gap.count);
    if (gap.count > 0) item.append(renderGap(gap, sources));
  }
  item.dataset.environments = environments.map(({ id }) => id).join(' ');
  item.dataset.main = String(mainDay !== null);
  item.dataset.behind = String(behind);
  item.dataset.ahead = String(ahead);
  return item;
}

/** 線の上の点と、位置の分からない配信を描く */
export function renderTimeline(timeline: Timeline, sources: GapSources): void {
  const points = timeline.kind === 'ready' ? timeline.points : [];
  const gaps = gapsOf(points);

  required('status-timeline').dataset.state = timeline.kind;
  const message = required('timeline-message');
  message.hidden = timeline.kind === 'ready';
  message.textContent =
    timeline.kind === 'unavailable'
      ? `${MAIN_NAME}が分からないので、間のコミットを出せません (${describeFailure(timeline.failure)})`
      : '読み込み中';

  required('timeline-points').replaceChildren(
    ...points.map((point, index) => renderPoint(point, gaps[index], sources))
  );
  const unplaced = timeline.kind === 'loading' ? [] : timeline.unplaced;
  required('timeline-unplaced').replaceChildren(...unplaced.map((own) => element('li', '', renderDeployed(own))));
}

/** 取得の進み。`ready` は、どのアプリも値か「取得できない」に決まった状態 */
export function renderProgress(progress: { state: 'loading' } | { state: 'ready'; fetchedAt: Date }): void {
  required('status-page').dataset.state = progress.state;
  required('status-fetched-at').textContent =
    progress.state === 'ready' ? `${formatJst(progress.fetchedAt.toISOString())} 時点` : '読み込み中';
  (required('status-reload') as HTMLButtonElement).disabled = progress.state === 'loading';
}
