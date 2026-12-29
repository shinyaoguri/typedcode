/**
 * 「main の履歴での位置」の図 (#1506) の純関数: 点の並び・点の間・間に入った変更の種類分け。描画は `timelineView.ts`。
 *
 * 点は `groupByCommit` の組をそのまま使うので、印 (A・B…) は表とまとめと同じになる。
 */

import {
  APP_IDS,
  type AppId,
  ENVIRONMENT_IDS,
  ENVIRONMENT_NAMES,
  type EnvironmentId,
  type Failure,
  formatJst,
  groupByCommit,
  type HistoryCommit,
  PAGES_APPS,
  type StatusCell,
  type StatusSnapshot,
} from './model.js';
import type { AppLink } from './revisions.js';

/** 点の中の並び。ふつうに進んでいる順 (古い方から) */
const TIMELINE_ENVIRONMENTS = [...ENVIRONMENT_IDS].reverse();

export interface PointEnvironment {
  readonly id: EnvironmentId;
  readonly apps: readonly AppId[];
  readonly versions: readonly string[];
  /** 配信した日 (日本時間)。アプリごとに違えば全部。分からなければ空 */
  readonly days: readonly string[];
  /** 動いているアプリを開く先 (workers は画面を持たないので入れない) */
  readonly links: readonly AppLink[];
}

export interface TimelinePoint {
  /** 表と同じ印。main の先頭だけの点には無い */
  readonly label: string | null;
  readonly commit: string;
  readonly environments: readonly PointEnvironment[];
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

/** 位置の分からないアプリ */
export interface Unplaced {
  readonly id: EnvironmentId;
  readonly apps: readonly AppId[];
}

export type Timeline =
  | { readonly kind: 'loading' }
  /** main の先頭が分からない */
  | Failure
  | {
      readonly kind: 'ready';
      readonly points: readonly TimelinePoint[];
      readonly unplaced: readonly Unplaced[];
    };

const unique = (values: readonly string[]): string[] => [...new Set(values)].sort();

function toDay(date: string | null): string | null {
  return date === null ? null : (formatJst(date)?.slice(0, 10) ?? null);
}

function pointEnvironments(members: readonly StatusCell[]): PointEnvironment[] {
  return TIMELINE_ENVIRONMENTS.flatMap((id) => {
    const own = members.filter((member) => member.environment === id);
    if (own.length === 0) return [];
    const details = own.map(({ cell }) => {
      if (cell.kind === 'live') return { version: cell.version, day: toDay(cell.buildDate) };
      if (cell.kind === 'recorded') return { version: cell.version, day: toDay(cell.deployedAt) };
      return { version: null, day: null };
    });
    const known = (values: (string | null)[]) => unique(values.filter((value) => value !== null));
    return [
      {
        id,
        apps: own.map((member) => member.app),
        versions: known(details.map(({ version }) => version)),
        days: known(details.map(({ day }) => day)),
        links: PAGES_APPS.flatMap((app) => {
          const url = own.find((member) => member.app === app)?.url;
          return url ? [{ app, url }] : [];
        }),
      },
    ];
  });
}

/**
 * 図を組み立てる。どれかの欄を読んでいる間は `loading` にする (途中の点だけで描くと、「本番 → main」のように、
 * 後から変わる間を見せることになる)
 */
export function buildTimeline({ cells, main }: StatusSnapshot): Timeline {
  const pending = ({ cell, distance }: StatusCell) => cell.kind === 'loading' || distance?.kind === 'loading';
  if (main.kind === 'loading' || cells.some(pending)) return { kind: 'loading' };
  if (main.kind === 'unavailable') return main;

  const points: TimelinePoint[] = [];
  const placed = new Set<StatusCell>();
  for (const { label, commit, members, distance } of groupByCommit(cells)) {
    if (distance?.kind !== 'known') continue;
    for (const member of members) placed.add(member);
    const { behind, ahead, mergeBase } = distance;
    const mainDay = behind === 0 && ahead === 0 ? toDay(main.date) : null;
    points.push({ label, commit, environments: pointEnvironments(members), mainDay, behind, mergeBase, ahead });
  }
  if (!points.some((point) => point.mainDay !== null)) {
    const { commit, date } = main;
    points.push({
      label: null,
      commit,
      environments: [],
      mainDay: toDay(date),
      behind: 0,
      mergeBase: commit,
      ahead: 0,
    });
  }
  // 古い順。同じ位置なら main の線の上の点を後にする (main の先頭がいつも最後になる)
  points.sort((a, b) => b.behind - a.behind || b.ahead - a.ahead);

  const unplaced = TIMELINE_ENVIRONMENTS.flatMap((id) => {
    const apps = cells.filter((cell) => cell.environment === id && !placed.has(cell)).map((cell) => cell.app);
    return apps.length > 0 ? [{ id, apps }] : [];
  });
  return { kind: 'ready', points, unplaced };
}

/** 隣り合う点の間 (古い順) */
export function gapsOf(points: readonly TimelinePoint[]): Gap[] {
  return points.slice(1).map((to, index) => {
    const from = points[index] as TimelinePoint;
    return { from, to, count: from.behind - to.behind };
  });
}

/** 環境の名前に添えるアプリの並び。全部のアプリがそろっていれば空 */
export function appsNote({ apps }: { readonly apps: readonly AppId[] }): string {
  return apps.length === APP_IDS.length ? '' : ` (${apps.join('・')})`;
}

/** 点の名前 (「ベータ版・開発版・main の先頭」) */
export function pointName({ environments, mainDay }: TimelinePoint): string {
  return [
    ...environments.map((own) => `${ENVIRONMENT_NAMES[own.id]}${appsNote(own)}`),
    ...(mainDay === null ? [] : ['main の先頭']),
  ].join('・');
}

export const CHANGE_KINDS = ['feat', 'fix', 'perf', 'other'] as const;
export type ChangeKind = (typeof CHANGE_KINDS)[number];
export const CHANGE_KIND_NAMES: Readonly<Record<ChangeKind, string>> = {
  feat: '新機能',
  fix: '修正',
  perf: '性能',
  other: 'その他',
};

/** 件名の Conventional Commits の型から決める。型が無い、または利用者に見えない型は `other` */
export function changeKind(subject: string): ChangeKind {
  const type = /^([a-z]+)(?:\([^()]*\))?!?:/.exec(subject)?.[1];
  return type === 'feat' || type === 'fix' || type === 'perf' ? type : 'other';
}

/** 件名の末尾の `(#123)` を PR の番号として切り離す */
export function splitSubject(subject: string): { readonly text: string; readonly pr: string | null } {
  const match = /^(.*\S)\s*\(#([1-9]\d{0,8})\)$/.exec(subject);
  return match?.[1] && match[2] ? { text: match[1], pr: match[2] } : { text: subject, pr: null };
}

/** 種類ごとに分ける (並びは変えない) */
export function groupByKind(commits: readonly HistoryCommit[]): Record<ChangeKind, HistoryCommit[]> {
  const groups: Record<ChangeKind, HistoryCommit[]> = { feat: [], fix: [], perf: [], other: [] };
  for (const commit of commits) groups[changeKind(commit.subject)].push(commit);
  return groups;
}
