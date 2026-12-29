import { describe, expect, it } from 'vitest';
import type { AppId, Cell, EnvironmentId, LiveCell, MainDistance, MainHead, StatusCell } from '../model.js';
import { buildTimeline, countKinds, gapsOf, parseSubject, pointName } from '../timeline.js';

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
const dev = row('dev', live('dev+aaaaaaa', 'aaaaaaa'), at(0, HEAD));

function ready(cells: StatusCell[]) {
  const timeline = buildTimeline({ cells, main: MAIN });
  if (timeline.kind !== 'ready') throw new Error(timeline.kind);
  return timeline;
}

describe('buildTimeline', () => {
  it('orders the points from the head of main to the oldest, whatever order the environments come in', () => {
    const { points, unplaced } = ready([...production, ...beta, ...dev]);
    expect(points.map((point) => [pointName(point), point.behind, point.mainDay])).toEqual([
      ['開発版', 0, '2026-12-28'],
      ['ベータ版', 4, null],
      ['本番', 316, null],
    ]);
    expect(gapsOf(points).map(({ from, to, count }) => [pointName(from), pointName(to), count])).toEqual([
      ['ベータ版', '開発版', 4],
      ['本番', 'ベータ版', 312],
    ]);
    expect(unplaced).toEqual([]);
  });

  it('adds the head of main as its own point when nothing is deployed from it', () => {
    const { points } = ready([...production, ...beta]);
    expect(points[0]).toMatchObject({ commit: HEAD, environments: [], mainDay: '2026-12-28' });
    expect(points.map(pointName)).toEqual(['main の先頭', 'ベータ版', '本番']);
  });

  it('does not call a commit that main does not have the head of main', () => {
    const { points } = ready(row('dev', live('dev+eeeeeee', 'eeeeeee'), at(0, HEAD, 2)));
    expect(points.map((point) => [pointName(point), point.ahead])).toEqual([
      ['main の先頭', 0],
      ['開発版', 2],
    ]);
  });

  it('shows the days of the deployment in Japan: the record, or the build of what is running', () => {
    const { points } = ready([...production, ...beta]);
    expect(points[2]?.environments).toEqual([
      {
        id: 'production',
        apps: APPS,
        commit: V1,
        versions: ['1.5.1'],
        days: ['2026-11-20'],
        recorded: true,
        links: [],
        problems: [],
      },
    ]);
    expect(points[1]?.environments[0]).toMatchObject({ days: ['2026-12-27'], recorded: false });
  });

  it('puts an environment at two points, each with its apps, when its apps are on different commits', () => {
    const { points, unplaced } = ready([
      ...row('beta', live('2027.2.0-beta.24', BETA), at(4, BETA), ['editor', 'verify']),
      ...row('beta', live('2027.2.0-beta.25', HEAD), at(0, HEAD), ['author']),
      ...row('beta', { kind: 'unavailable', reason: 'network' }, null, ['workers']),
    ]);
    expect(points.map(pointName)).toEqual(['ベータ版 (作問)', 'ベータ版 (エディタ・検証)']);
    expect(unplaced).toMatchObject([{ id: 'beta', apps: ['workers'], problems: ['取得できない (応答を読めない)'] }]);
  });

  it.each([
    ['cannot be read', { kind: 'unavailable', reason: 'network' } as const, null, '取得できない (応答を読めない)'],
    ['has no commit', live('2027.2.0', null), null, 'コミットが分からない'],
    [
      'has no distance',
      live('2027.2.0', BETA),
      { kind: 'unavailable', reason: 'http', httpStatus: 403 } as const,
      'main との差を取得できない (HTTP 403)',
    ],
  ])('leaves an environment that %s out of the points and says why', (_label, cell, distance, problem) => {
    const { points, unplaced } = ready([...dev, ...row('beta', cell, distance)]);
    expect(points.map(pointName)).toEqual(['開発版']);
    expect(unplaced).toMatchObject([{ id: 'beta', apps: APPS, problems: [problem] }]);
  });

  it('opens the API only when something is wrong with it', () => {
    const withSigning = (ok: boolean): StatusCell[] => [
      ...row('dev', live('dev+aaaaaaa', 'aaaaaaa'), at(0, HEAD), ['editor']),
      {
        environment: 'dev',
        app: 'workers',
        url: 'https://api.example/health',
        cell: { ...(live('dev+aaaaaaa', 'aaaaaaa') as LiveCell), signing: { ok, detail: 'KEY_MISMATCH' } },
        distance: at(0, HEAD),
      },
    ];
    expect(ready(withSigning(true)).points[0]?.environments[0]).toMatchObject({ links: [], problems: [] });
    expect(ready(withSigning(false)).points[0]?.environments[0]).toMatchObject({
      links: [{ app: 'workers', url: 'https://api.example/health' }],
      problems: ['API が署名できない (KEY_MISMATCH)'],
    });
  });

  it('waits for every position, because a missing point would join two gaps into one', () => {
    const loading = row('beta', { kind: 'loading' }, null);
    expect(buildTimeline({ cells: [...dev, ...loading], main: MAIN }).kind).toBe('loading');
    const measuring = row('beta', live('2027.2.0', BETA), { kind: 'loading' });
    expect(buildTimeline({ cells: [...dev, ...measuring], main: MAIN }).kind).toBe('loading');
  });

  it('still gives what each environment runs when the head of main is unknown', () => {
    const failure = { kind: 'unavailable', reason: 'http', httpStatus: 403 } as const;
    const offline = row('production', { kind: 'unavailable', reason: 'timeout' }, null);
    const cells = [...row('dev', live('dev+aaaaaaa', 'aaaaaaa'), failure), ...beta, ...offline];
    expect(buildTimeline({ cells, main: failure })).toMatchObject({
      kind: 'unavailable',
      failure,
      unplaced: [
        { id: 'dev', apps: APPS, commit: 'aaaaaaa', problems: [] },
        { id: 'beta', apps: APPS, commit: BETA, problems: [] },
        { id: 'production', apps: APPS, commit: null, problems: ['取得できない (時間切れ)'] },
      ],
    });
  });
});

describe('changes between two points', () => {
  it.each([
    ['feat(verify): 一覧を出す (#1504)', { kind: 'feat', text: 'verify: 一覧を出す', pr: '1504' }],
    ['fix!: 直す', { kind: 'fix', text: '直す', pr: null }],
    ['perf(shared)!: 速くする', { kind: 'perf', text: 'shared: 速くする', pr: null }],
    ['docs: feat: と書く (#1)', { kind: 'other', text: 'docs: feat: と書く', pr: '1' }],
    ['feature: 似た型', { kind: 'other', text: 'feature: 似た型', pr: null }],
    ['Revert "feat: 足す"', { kind: 'other', text: 'Revert "feat: 足す"', pr: null }],
  ])('reads %s', (subject, change) => {
    expect(parseSubject(subject)).toEqual(change);
  });

  it('takes only a number at the very end of the subject as the pull request', () => {
    for (const subject of ['ci: (#12) を戻す', 'ci: 直す (#12/../x)', 'ci: 直す (#0)']) {
      expect(parseSubject(subject), subject).toEqual({ kind: 'other', text: subject, pr: null });
    }
  });

  it('counts only the kinds that are there', () => {
    const commits = ['feat: b', 'ci: x', 'feat: a'].map((subject) => ({ sha: HEAD, date: MAIN.date, subject }));
    expect(countKinds(commits)).toBe('新機能 2・その他 1');
  });
});
