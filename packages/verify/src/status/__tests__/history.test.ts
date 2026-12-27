import { describe, expect, it } from 'vitest';
import { MAX_GAP_COMMITS, openMainHistory } from '../history.js';
import { jsonReader } from '../request.js';
import type { Gap, TimelinePoint } from '../timeline.js';
import { type Answer, answers, GITHUB, HEAD, historyPage, historySha, serve } from './statusServer.js';

const commits = (page: number) => `${GITHUB}/commits?page=${page}`;

function point(behind: number, mergeBase = historySha(behind)): TimelinePoint {
  return { label: null, commit: mergeBase, environments: [], mainDay: null, behind, mergeBase, ahead: 0 };
}

const gap = (from: TimelinePoint, to: TimelinePoint): Gap => ({ from, to, count: from.behind - to.behind });

function open(overrides: Record<string, Answer> = {}) {
  const table = { ...answers(), ...overrides };
  const { fetch, requested } = serve(table);
  return { history: openMainHistory(jsonReader({ fetch })), requested, table };
}

describe('openMainHistory', () => {
  it('reads only the first page until a gap is asked for, and then only the pages the gap reaches', async () => {
    const { history, requested } = open();
    expect(await history.head).toEqual({ kind: 'known', commit: HEAD, date: '2026-12-27T04:45:42Z' });
    await history.readGap(gap(point(4), point(0)));
    expect(requested).toEqual([commits(1)]);
    await history.readGap(gap(point(250), point(120)));
    expect(requested).toEqual([commits(1), commits(2), commits(3)]);
  });

  it('reuses the pages it has read for another gap', async () => {
    const { history, requested } = open();
    await history.readGap(gap(point(312), point(4)));
    await history.readGap(gap(point(150), point(0)));
    expect([...requested].sort()).toEqual([1, 2, 3, 4].map(commits));
  });

  it('gives the commits of the newer end up to, but not including, the older end', async () => {
    const { history } = open();
    const result = await history.readGap(gap(point(102), point(98)));
    expect(result.kind === 'known' && result.commits.map(({ sha }) => sha)).toEqual([98, 99, 100, 101].map(historySha));
  });

  it.each([
    ['the older end', gap(point(4, 'd'.repeat(40)), point(0))],
    ['the newer end', gap(point(4), point(2, 'd'.repeat(40)))],
    ['a gap reaching past the end of the list', gap(point(330), point(0))],
  ])('refuses the list when %s is not where the comparison said', async (_label, asked) => {
    expect(await open().history.readGap(asked)).toEqual({ kind: 'unavailable', reason: 'mismatch' });
  });

  it('reads a failed page again when the gap is asked for again', async () => {
    const { history, table } = open({ [commits(2)]: { status: 403, body: {} } });
    const asked = gap(point(150), point(0));
    expect(await history.readGap(asked)).toEqual({ kind: 'unavailable', reason: 'http', httpStatus: 403 });
    table[commits(2)] = historyPage(2);
    expect(await history.readGap(asked)).toMatchObject({ kind: 'known' });
  });

  it('stops at the newest 1,000 commits of a longer gap', async () => {
    const page = (number: number) => ({
      body: Array.from({ length: 100 }, (_, offset) => ({
        sha: historySha((number - 1) * 100 + offset + 1000),
        commit: { message: 'fix: x', committer: { date: '2026-12-27T04:45:42Z' } },
      })),
    });
    const { history, requested } = open(
      Object.fromEntries(Array.from({ length: 15 }, (_, i) => [commits(i + 1), page(i + 1)]))
    );
    const result = await history.readGap(gap(point(1400), point(0, historySha(1000))));
    expect(result.kind === 'known' && result.commits.length).toBe(MAX_GAP_COMMITS);
    expect(requested).toHaveLength(10);
  });
});
