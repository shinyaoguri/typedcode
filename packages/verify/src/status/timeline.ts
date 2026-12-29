/**
 * 状況ページ (#1506) の並びの純関数: main の履歴の上の点・点の間・位置の分からない配信・間に入った変更の種類。描画は `view.ts` と
 * `gapView.ts`。
 *
 * 点は `groupByCommit` の組で、ふだんは 1 つの環境が 1 つの点になる。アプリの版が分かれた環境だけが、アプリの名前を添えて
 * 複数の点に出る (#1591)。
 */

import {
  APP_IDS,
  APP_NAMES,
  type AppId,
  commitOf,
  describeFailure,
  ENVIRONMENT_IDS,
  ENVIRONMENT_NAMES,
  type EnvironmentId,
  type Failure,
  formatJst,
  groupByCommit,
  type HistoryCommit,
  sameCommit,
  type StatusCell,
  type StatusSnapshot,
} from './model.js';
import type { AppLink } from './revisions.js';

/** 1 つの環境のうち、同じコミットから配信している (または、同じ理由で位置が分からない) アプリ */
export interface Deployed {
  readonly id: EnvironmentId;
  readonly apps: readonly AppId[];
  /** 分からなければ null */
  readonly commit: string | null;
  readonly versions: readonly string[];
  /** 配信した日 (日本時間)。アプリごとに違えば全部。分からなければ空 */
  readonly days: readonly string[];
  /** 配信の記録から補った */
  readonly recorded: boolean;
  /** 動いているアプリを開く先。API は画面を持たないので、不具合を見るときだけ `/health` を入れる */
  readonly links: readonly AppLink[];
  /** 読めない理由や、署名できないこと */
  readonly problems: readonly string[];
}

export interface TimelinePoint {
  readonly commit: string;
  readonly environments: readonly Deployed[];
  /** main の先頭なら、そのコミットの日 (日本時間) */
  readonly mainDay: string | null;
  /** main の線の上での位置。main に無いコミットを持つ点では、分岐したコミットの位置 */
  readonly behind: number;
  readonly mergeBase: string;
  /** main に無いコミットの数 */
  readonly ahead: number;
}

/** 隣り合う 2 つの点の間。`from` が古い方 */
export interface Gap {
  readonly from: TimelinePoint;
  readonly to: TimelinePoint;
  readonly count: number;
}

export type Timeline =
  | { readonly kind: 'loading' }
  /** main の先頭が分からないので、位置を決められない */
  | { readonly kind: 'unavailable'; readonly failure: Failure; readonly unplaced: readonly Deployed[] }
  | {
      readonly kind: 'ready';
      /** 新しい順 */
      readonly points: readonly TimelinePoint[];
      readonly unplaced: readonly Deployed[];
    };

const unique = (values: readonly (string | null)[]): string[] =>
  [...new Set(values.filter((value) => value !== null))].sort();

function toDay(date: string | null): string | null {
  return date === null ? null : (formatJst(date)?.slice(0, 10) ?? null);
}

function deployedDay({ cell }: StatusCell): string | null {
  if (cell.kind === 'live') return toDay(cell.buildDate);
  return cell.kind === 'recorded' ? toDay(cell.deployedAt) : null;
}

function signingProblem({ cell }: StatusCell): string | null {
  if (cell.kind !== 'live' || cell.signing?.ok !== false) return null;
  const { detail } = cell.signing;
  return `${APP_NAMES.workers} が署名できない${detail ? ` (${detail})` : ''}`;
}

/** 点に置けない理由。main の先頭が分からないことは、環境ごとに繰り返さない */
function positionProblem({ cell, distance }: StatusCell): string | null {
  if (cell.kind === 'unavailable') return `取得できない (${describeFailure(cell)})`;
  if (commitOf(cell) === null) return 'コミットが分からない';
  return distance?.kind === 'unavailable' ? `main との差を取得できない (${describeFailure(distance)})` : null;
}

function deployed(id: EnvironmentId, members: readonly StatusCell[], problems: readonly (string | null)[]): Deployed {
  const found = unique([...problems, ...members.map(signingProblem)]);
  return {
    id,
    apps: members.map(({ app }) => app),
    commit: groupByCommit(members)[0]?.commit ?? null,
    versions: unique(
      members.map(({ cell }) => (cell.kind === 'live' || cell.kind === 'recorded' ? cell.version : null))
    ),
    days: unique(members.map(deployedDay)),
    recorded: members.some(({ cell }) => cell.kind === 'recorded'),
    links: members.flatMap(({ app, url }) => (url && (app !== 'workers' || found.length > 0) ? [{ app, url }] : [])),
    problems: found,
  };
}

/** 点に置けないアプリを、環境ごとに、同じコミットか同じ理由のものでまとめる */
function groupUnplaced(cells: readonly StatusCell[], reasonOf: (cell: StatusCell) => string | null): Deployed[] {
  return ENVIRONMENT_IDS.flatMap((id) => {
    const groups: { commit: string | null; reason: string | null; members: StatusCell[] }[] = [];
    for (const entry of cells) {
      if (entry.environment !== id) continue;
      const [commit, reason] = [commitOf(entry.cell), reasonOf(entry)];
      const group = groups.find(
        (known) =>
          known.reason === reason &&
          (commit === null || known.commit === null ? known.commit === commit : sameCommit(known.commit, commit))
      );
      if (group) group.members.push(entry);
      else groups.push({ commit, reason, members: [entry] });
    }
    return groups.map(({ reason, members }) => deployed(id, members, [reason]));
  });
}

/**
 * 並びを組み立てる。どれかのアプリを読んでいる間は `loading` にする (途中の点だけで描くと、「本番 → main」のように、
 * 後から変わる間を見せることになる)
 */
export function buildTimeline({ cells, main }: StatusSnapshot): Timeline {
  const pending = ({ cell, distance }: StatusCell) => cell.kind === 'loading' || distance?.kind === 'loading';
  if (main.kind === 'loading' || cells.some(pending)) return { kind: 'loading' };
  if (main.kind === 'unavailable') {
    const reasonOf = (entry: StatusCell) => (commitOf(entry.cell) === null ? positionProblem(entry) : null);
    return { kind: 'unavailable', failure: main, unplaced: groupUnplaced(cells, reasonOf) };
  }

  const points: TimelinePoint[] = [];
  const placed = new Set<StatusCell>();
  for (const { commit, members, distance } of groupByCommit(cells)) {
    if (distance?.kind !== 'known') continue;
    for (const member of members) placed.add(member);
    const { behind, ahead, mergeBase } = distance;
    const environments = ENVIRONMENT_IDS.flatMap((id) => {
      const own = members.filter((member) => member.environment === id);
      return own.length > 0 ? [deployed(id, own, [])] : [];
    });
    points.push({
      commit,
      environments,
      mainDay: behind === 0 && ahead === 0 ? toDay(main.date) : null,
      behind,
      mergeBase,
      ahead,
    });
  }
  if (!points.some((point) => point.mainDay !== null)) {
    const { commit, date } = main;
    points.push({ commit, environments: [], mainDay: toDay(date), behind: 0, mergeBase: commit, ahead: 0 });
  }
  // 新しい順。同じ位置なら main の線の上の点を先にする (main の先頭がいつも最初になる)
  points.sort((a, b) => a.behind - b.behind || a.ahead - b.ahead);

  const rest = cells.filter((cell) => !placed.has(cell));
  return { kind: 'ready', points, unplaced: groupUnplaced(rest, positionProblem) };
}

/** 点ごとの、1 つ古い点との間。いちばん古い点には無いので、`points` より 1 つ短い */
export function gapsOf(points: readonly TimelinePoint[]): Gap[] {
  return points.slice(1).map((from, index) => {
    const to = points[index] as TimelinePoint;
    return { from, to, count: from.behind - to.behind };
  });
}

/** 環境の名前に添えるアプリの並び。全部のアプリがそろっていれば空 */
export function appsNote({ apps }: { readonly apps: readonly AppId[] }): string {
  return apps.length === APP_IDS.length ? '' : ` (${apps.map((app) => APP_NAMES[app]).join('・')})`;
}

export const MAIN_NAME = 'main の先頭';

/** 点の名前 (「開発版・ベータ版」)。どのアプリもいなければ「main の先頭」 */
export function pointName({ environments }: TimelinePoint): string {
  return environments.map((own) => `${ENVIRONMENT_NAMES[own.id]}${appsNote(own)}`).join('・') || MAIN_NAME;
}

export const CHANGE_KINDS = ['feat', 'fix', 'perf', 'other'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
export const CHANGE_KIND_NAMES: Readonly<Record<ChangeKind, string>> = {
  feat: '新機能',
  fix: '修正',
  perf: '性能',
  other: 'その他',
};

export interface Change {
  readonly kind: ChangeKind;
  /** 種類の名前で足りる `feat`・`fix`・`perf` の型と、PR の番号を除いた件名 */
  readonly text: string;
  readonly pr: string | null;
}

/** 件名を、Conventional Commits の型から決めた種類・本文・末尾の `(#123)` の番号に分ける。型を読めなければ `other` */
export function parseSubject(subject: string): Change {
  const tail = /^(.*\S)\s*\(#([1-9]\d{0,8})\)$/.exec(subject);
  const [body, pr] = tail?.[1] && tail[2] ? [tail[1], tail[2]] : [subject, null];
  const head = /^(feat|fix|perf)(?:\(([^()]*)\))?!?:\s*(.+)$/.exec(body);
  if (!head) return { kind: 'other', text: body, pr };
  const [, type, scope, text = ''] = head;
  return { kind: type as ChangeKind, text: scope ? `${scope}: ${text}` : text, pr };
}

/** 種類ごとの件数 (「新機能 2・修正 1」)。無い種類は出さない */
export function countKinds(commits: readonly HistoryCommit[]): string {
  const kinds = commits.map(({ subject }) => parseSubject(subject).kind);
  return CHANGE_KINDS.flatMap((kind) => {
    const count = kinds.filter((own) => own === kind).length;
    return count > 0 ? [`${CHANGE_KIND_NAMES[kind]} ${count}`] : [];
  }).join('・');
}
