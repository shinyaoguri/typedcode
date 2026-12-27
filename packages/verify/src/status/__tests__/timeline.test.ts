import { describe, expect, it } from 'vitest';
import type { AppId, Cell, EnvironmentId, MainDistance, MainHead, StatusCell } from '../model.js';
import { buildTimeline, changeKind, gapsOf, groupByKind, pointName, splitSubject } from '../timeline.js';

const HEAD = 'a'.repeat(40);
const BETA = 'b'.repeat(40);
const V1 = 'c'.repeat(40);
const BASE = 'd'.repeat(40);
const MAIN: MainHead = { kind: 'known', commit: HEAD, date: '2026-12-27T15:30:00Z' };
const APPS: AppId[] = ['editor', 'verify', 'author', 'workers'];

const live = (version: string, commit: string | null, buildDate: string | null = '2026-12-26T18:00:00Z'): Cell => ({
  kind: 'live',
  version,
  commit,
  buildDate,
});
const at = (behind: number, mergeBase: string, ahead = 0): MainDistance => ({
  kind: 'known',
  behind,
  ahead,
  mergeBase,
});
const row = (environment: EnvironmentId, cell: Cell, distance: MainDistance | null, apps = APPS): StatusCell[] =>
  apps.map((app) => ({ environment, app, url: null, cell, distance }));

const production = row(
  'production',
  { kind: 'recorded', version: '1.5.1', commit: V1, deployedAt: '2026-11-20T06:23:43Z' },
  at(316, BASE, 1)
);
const beta = row('beta', live('2027.2.0-beta.24', BETA), at(4, BETA));
const staging = row('staging', live('dev+aaaaaaa', 'aaaaaaa'), at(0, HEAD));

function ready(cells: StatusCell[]) {
  const timeline = buildTimeline({ cells, main: MAIN });
  if (timeline.kind !== 'ready') throw new Error(timeline.kind);
  return timeline;
}

describe('buildTimeline', () => {
  it('orders the points from the oldest to the head of main, whatever order the environments come in', () => {
    const { points, unplaced } = ready([...staging, ...beta, ...production]);
    expect(points.map((point) => [pointName(point), point.behind])).toEqual([
      ['本番', 316],
      ['beta', 4],
      ['ステージング・main の先頭', 0],
    ]);
    expect(gapsOf(points).map(({ count }) => count)).toEqual([312, 4]);
    expect(unplaced).toEqual([]);
  });

  it('keeps the marks of the table', () => {
    expect(ready([...staging, ...beta, ...production]).points.map(({ label }) => label)).toEqual(['C', 'B', 'A']);
  });

  it('adds the head of main as its own point when nothing is deployed from it', () => {
    const { points } = ready([...production, ...beta]);
    expect(points.at(-1)).toMatchObject({ label: null, commit: HEAD, environments: [], mainDay: '2026-12-28' });
    expect(points).toHaveLength(3);
  });

  it('does not call a commit that main does not have the head of main', () => {
    const { points } = ready(row('staging', live('dev+eeeeeee', 'eeeeeee'), at(0, HEAD, 2)));
    expect(points.map((point) => [pointName(point), point.ahead])).toEqual([
      ['ステージング', 2],
      ['main の先頭', 0],
    ]);
  });

  it('shows the days of the deployment in Japan: the record, or the build of what is running', () => {
    const { points } = ready([...production, ...beta]);
    expect(points[0]?.environments).toEqual([
      { id: 'production', apps: APPS, versions: ['1.5.1'], days: ['2026-11-20'] },
    ]);
    expect(points[1]?.environments[0]?.days).toEqual(['2026-12-27']);
  });

  it('says which apps are at a point when the environment is split', () => {
    const { points, unplaced } = ready([
      ...row('beta', live('2027.2.0-beta.24', BETA), at(4, BETA), ['editor', 'verify']),
      ...row('beta', live('2027.2.0-beta.25', HEAD), at(0, HEAD), ['author']),
      ...row('beta', { kind: 'unavailable', reason: 'network' }, null, ['workers']),
    ]);
    expect(points.map(({ environments }) => environments[0]?.apps)).toEqual([['editor', 'verify'], ['author']]);
    expect(points.map(pointName)).toEqual(['beta (editor・verify)', 'beta (author)・main の先頭']);
    expect(unplaced).toEqual([{ id: 'beta', apps: ['workers'] }]);
  });

  it.each([
    ['cannot be read', { kind: 'unavailable', reason: 'network' } as const, null],
    ['has no commit', live('2027.2.0', null), null],
    ['has no distance', live('2027.2.0', BETA), { kind: 'unavailable', reason: 'http', httpStatus: 403 } as const],
  ])('leaves an environment that %s out of the points', (_label, cell, distance) => {
    const { points, unplaced } = ready([...staging, ...row('beta', cell, distance)]);
    expect(points.map(pointName)).toEqual(['ステージング・main の先頭']);
    expect(unplaced).toEqual([{ id: 'beta', apps: APPS }]);
  });

  it('waits for every position, because a missing point would join two gaps into one', () => {
    const loading = row('beta', { kind: 'loading' }, null);
    expect(buildTimeline({ cells: [...staging, ...loading], main: MAIN }).kind).toBe('loading');
    const measuring = row('beta', live('2027.2.0', BETA), { kind: 'loading' });
    expect(buildTimeline({ cells: [...staging, ...measuring], main: MAIN }).kind).toBe('loading');
  });

  it('gives the reason instead of points when the head of main is unknown', () => {
    const main = { kind: 'unavailable', reason: 'timeout' } as const;
    expect(buildTimeline({ cells: staging, main })).toEqual(main);
  });
});

describe('changes between two points', () => {
  it.each([
    ['feat(verify): 一覧を出す', 'feat'],
    ['fix!: 直す', 'fix'],
    ['perf(shared)!: 速くする', 'perf'],
    ['docs: feat: と書く', 'other'],
    ['feature: 似た型', 'other'],
    ['Revert "feat: 足す"', 'other'],
  ])('puts %s under %s', (subject, kind) => {
    expect(changeKind(subject)).toBe(kind);
  });

  it('keeps the order of the commits inside each kind', () => {
    const commits = ['feat: b', 'ci: x', 'feat: a'].map((subject) => ({ sha: HEAD, date: MAIN.date, subject }));
    const groups = groupByKind(commits);
    expect(groups.feat.map(({ subject }) => subject)).toEqual(['feat: b', 'feat: a']);
    expect([groups.fix.length, groups.perf.length, groups.other.length]).toEqual([0, 0, 1]);
  });

  it('cuts off only a pull request number at the very end of the subject', () => {
    expect(splitSubject('fix: 直す (#1504)')).toEqual({ text: 'fix: 直す', pr: '1504' });
    for (const subject of ['fix: (#12) を戻す', 'fix: 直す (#12/../x)', 'fix: 直す (#0)', 'fix: 直す']) {
      expect(splitSubject(subject), subject).toEqual({ text: subject, pr: null });
    }
  });
});
