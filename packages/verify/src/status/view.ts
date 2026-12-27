/**
 * 状況ページ (#1506) の描画。`status/index.html` の枠に、その時点の全体を描き直す。
 *
 * 版・コミット・理由は外から来た文字列なので、必ず textContent で入れる。href に入れるコミットは `model.ts` が 16 進だけを通す。
 * 状態契約 (`data-*`) は docs/status-page.md。
 */

import {
  APP_IDS,
  type Cell,
  type CommitGroup,
  describeDistance,
  describeFailure,
  describeMembers,
  ENVIRONMENT_IDS,
  formatJst,
  groupByCommit,
  type MainDistance,
  type StatusCell,
  type StatusSnapshot,
} from './model.js';

const COMMIT_URL = 'https://github.com/shinyaoguri/typedcode/commit/';
const SHORT_COMMIT = 7;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

function required(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`status page: #${id} is missing from status/index.html`);
  return el;
}

function externalLink(href: string, text: string): HTMLAnchorElement {
  const link = element('a', '', text);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

/** 印とコミットのリンク。印だけでは読み上げで意味が分からないので、名前を付ける */
function commitLine(tag: 'div' | 'span', { label }: CommitGroup, commit: string): HTMLElement {
  const mark = element('span', 'status-mark', label);
  mark.title = `コミットの印 ${label}`;
  const link = externalLink(`${COMMIT_URL}${commit}`, commit.slice(0, SHORT_COMMIT));
  link.classList.add('status-commit');
  return element(tag, 'status-commit-line', mark, link);
}

function distanceValue(distance: MainDistance): string {
  return distance.kind === 'known' ? String(distance.behind) : distance.kind;
}

function cellLines(cell: Cell, group: CommitGroup | undefined): Node[] {
  switch (cell.kind) {
    case 'loading':
      return [element('div', 'status-detail', '読み込み中')];
    case 'unavailable':
      return [
        element('div', 'status-unavailable', '取得できない'),
        element('div', 'status-detail', describeFailure(cell)),
      ];
    case 'recorded':
    case 'live': {
      const lines: Node[] = [element('div', 'status-version', cell.version ?? '版が分からない')];
      if (cell.kind === 'recorded') lines.push(element('div', 'status-recorded', '配信の記録'));
      lines.push(
        cell.commit && group
          ? commitLine('div', group, cell.commit)
          : element('div', 'status-detail', 'コミットが分からない')
      );
      if (group?.distance) lines.push(element('div', 'status-detail', describeDistance(group.distance)));
      if (cell.kind === 'live') {
        const built = cell.buildDate && formatJst(cell.buildDate);
        if (built) lines.push(element('div', 'status-detail', `ビルド ${built} JST`));
        if (cell.signing) {
          const { ok, detail } = cell.signing;
          lines.push(
            element(
              'div',
              ok ? 'status-detail' : 'status-unavailable',
              ok ? '署名 ok' : `署名できない${detail ? ` (${detail})` : ''}`
            )
          );
        }
      }
      return lines;
    }
  }
}

function renderCell(
  { environment, app, url, cell, distance }: StatusCell,
  group: CommitGroup | undefined
): HTMLElement {
  const td = element('td', 'status-cell');
  td.dataset.environment = environment;
  td.dataset.app = app;
  td.dataset.state = cell.kind;
  if (cell.kind === 'unavailable') td.dataset.reason = cell.reason;
  if (cell.kind === 'live' || cell.kind === 'recorded') {
    if (cell.version) td.dataset.version = cell.version;
    if (cell.commit) td.dataset.commit = cell.commit;
  }
  if (cell.kind === 'live' && cell.signing) td.dataset.signing = cell.signing.ok ? 'ok' : 'error';
  if (group) td.dataset.commitGroup = group.label;
  if (distance) td.dataset.distance = distanceValue(distance);

  // 狭い画面では表の見出しを隠すので、アプリの名前を欄にも置く (広い画面では CSS が隠す)
  td.append(element('div', 'status-cell-app', app), ...cellLines(cell, group));
  if (url) {
    const link = externalLink(url, app === 'workers' ? '/health を開く' : '開く');
    link.setAttribute('aria-label', `${environment} の ${app} を開く`);
    td.append(element('div', 'status-open', link));
  }
  return td;
}

function renderGroup(group: CommitGroup): HTMLElement {
  const item = element(
    'li',
    'status-commit-group',
    commitLine('span', group, group.commit),
    element('span', 'status-members', describeMembers(group.members))
  );
  if (group.distance) item.append(element('span', 'status-detail', describeDistance(group.distance)));
  item.dataset.commitGroup = group.label;
  item.dataset.environments = ENVIRONMENT_IDS.filter((id) => group.members.some((m) => m.environment === id)).join(' ');
  return item;
}

/** 表とまとめを描く */
export function renderStatus({ cells }: StatusSnapshot): void {
  const groups = groupByCommit(cells);
  const groupOf = (cell: StatusCell) => groups.find((group) => group.members.includes(cell));

  const header = (scope: 'col' | 'row', text: string) => {
    const th = element('th', '', text);
    th.scope = scope;
    return th;
  };
  required('status-apps').replaceChildren(header('col', '環境'), ...APP_IDS.map((app) => header('col', app)));
  required('status-environments').replaceChildren(
    ...ENVIRONMENT_IDS.map((id) =>
      element(
        'tr',
        '',
        header('row', id),
        ...cells.filter((cell) => cell.environment === id).map((cell) => renderCell(cell, groupOf(cell)))
      )
    )
  );
  required('status-commits').replaceChildren(
    ...(groups.length > 0
      ? groups.map(renderGroup)
      : [element('li', 'status-detail', 'コミットの分かる配信はまだありません')])
  );
}

/** 取得の進み。`ready` は、どの欄も値か「取得できない」に決まった状態 */
export function renderProgress(progress: { state: 'loading' } | { state: 'ready'; fetchedAt: Date }): void {
  required('status-page').dataset.state = progress.state;
  required('status-fetched-at').textContent =
    progress.state === 'ready'
      ? `取得 ${formatJst(progress.fetchedAt.toISOString(), { seconds: true })} JST`
      : '読み込み中';
  (required('status-reload') as HTMLButtonElement).disabled = progress.state === 'loading';
}
