// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type MainHistory, openMainHistory } from '../history.js';
import type { Failure } from '../model.js';
import { jsonReader } from '../request.js';
import { loadStatus } from '../sources.js';
import { buildTimeline, type TimelinePoint } from '../timeline.js';
import { renderTimeline } from '../timelineView.js';
import { type Answer, answers, serve, TARGETS } from './statusServer.js';

/** 実際の status/index.html の body を使う (ID の改名・削除を見つけるため)。script は動かさない */
const HTML = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../status/index.html'), 'utf8');

const points = () => [...document.querySelectorAll<HTMLElement>('#timeline-points > li')];
const gaps = () => [...document.querySelectorAll<HTMLDetailsElement>('.timeline-gap-details')];

async function show(overrides: Record<string, Answer> = {}): Promise<void> {
  const { fetch } = serve({ ...answers(), ...overrides });
  const read = jsonReader({ fetch });
  const history = openMainHistory(read);
  const onUpdate = (snapshot: Parameters<typeof buildTimeline>[0]) =>
    renderTimeline(buildTimeline(snapshot), history.readGap);
  await loadStatus({ targets: TARGETS, read, history, onUpdate });
}

/** 2 つの点だけの図を描く */
function showGap(count: number, readGap: MainHistory['readGap']): HTMLDetailsElement {
  const point = (behind: number, mainDay: string | null): TimelinePoint => {
    const commit = (behind % 10).toString().repeat(40);
    return { label: null, commit, environments: [], mainDay, behind, mergeBase: commit, ahead: 0 };
  };
  renderTimeline({ kind: 'ready', points: [point(count, null), point(0, '2026-12-27')], unplaced: [] }, readGap);
  return gaps()[0]!;
}

function setOpen(details: HTMLDetailsElement, open: boolean): void {
  details.open = open;
  details.dispatchEvent(new Event('toggle'));
}

const commit = (subject: string) => ({ sha: 'a'.repeat(40), date: '2026-12-27T00:00:00Z', subject });

beforeEach(() => {
  document.body.innerHTML = (/<body>([\s\S]*)<\/body>/.exec(HTML)?.[1] ?? '').replace(/<script[\s\S]*?<\/script>/g, '');
});

describe('timeline view', () => {
  it('lists the points from the oldest, each with the number of commits since the one before', async () => {
    await show();
    expect(points().map(({ dataset }) => [dataset.environments, dataset.main, dataset.gap])).toEqual([
      ['production', 'false', undefined],
      ['beta staging', 'true', '312'],
    ]);
    expect(points()[1]?.textContent).toContain('1 つ前の点から 312 コミット');
    expect(gaps().map((gap) => gap.querySelector('summary')?.textContent)).toEqual([
      '本番 → beta・ステージング・main の先頭: 312 コミット',
    ]);
  });

  it('shows the version and the day of each environment, and the commits that main does not have', async () => {
    await show();
    const production = points()[0]!;
    expect(production.dataset.ahead).toBe('1');
    for (const text of ['本番', '1.5.1', '配信 2026-11-20', 'main に無いコミット 1 個']) {
      expect(production.textContent).toContain(text);
    }
    expect(points()[1]?.textContent).not.toContain('main に無いコミット');
  });

  it('names the environments without a position below the points instead of placing them', async () => {
    await show({
      'https://beta.typedcode.dev/version.json': 'offline',
      'https://verify-beta.typedcode.dev/version.json': 'offline',
      'https://author-beta.typedcode.dev/version.json': 'offline',
      'https://staging-author.example/version.json': 'offline',
    });
    expect(points().map(({ dataset }) => dataset.environments)).toEqual(['production', 'staging']);
    expect([...document.querySelectorAll('#timeline-unplaced li')].map((li) => li.textContent)).toEqual([
      'beta: 位置が分からない',
      'ステージング (author): 位置が分からない',
    ]);
  });

  it('draws no point and gives the reason when the head of main is unknown', () => {
    const unavailable: Failure = { kind: 'unavailable', reason: 'http', httpStatus: 403 };
    renderTimeline(unavailable, vi.fn());
    expect(document.getElementById('status-timeline')?.dataset.state).toBe('unavailable');
    expect(document.getElementById('timeline-message')?.textContent).toBe('main の先頭が分からない (HTTP 403)');
    expect(points()).toEqual([]);
  });

  it('reads the changes only when the gap is opened, and only once', async () => {
    const readGap = vi.fn<MainHistory['readGap']>(async () => ({ kind: 'known', commits: [commit('fix: x')] }));
    const details = showGap(1, readGap);
    expect(readGap).not.toHaveBeenCalled();
    setOpen(details, true);
    await vi.waitFor(() => expect(details.dataset.state).toBe('ready'));
    setOpen(details, false);
    setOpen(details, true);
    expect(readGap).toHaveBeenCalledTimes(1);
  });

  it('counts the changes by kind, links the pull request and folds away the ones users do not see', async () => {
    const subjects = ['feat: 足す (#12)', 'docs: 書く', 'fix: 直す', 'feat: <img src=x>'];
    const details = showGap(4, async () => ({ kind: 'known', commits: subjects.map(commit) }));
    setOpen(details, true);
    await vi.waitFor(() => expect(details.dataset.state).toBe('ready'));
    const lists = [...details.querySelectorAll<HTMLElement>('ul')];
    expect(lists.map((ul) => [ul.dataset.kind, ul.dataset.count, !ul.closest('.timeline-other')])).toEqual([
      ['feat', '2', true],
      ['fix', '1', true],
      ['other', '1', false],
    ]);
    expect(details.textContent).toContain('新機能 2・修正 1・性能 0・その他 1');
    expect([...lists[0]!.querySelectorAll('a')].map((a) => [a.textContent, a.href])).toEqual([
      ['#12', 'https://github.com/shinyaoguri/typedcode/pull/12'],
    ]);
    expect(lists[0]!.textContent).toContain('<img src=x>');
  });

  it('says that the list is cut short when it does not hold the whole gap', async () => {
    const details = showGap(3, async () => ({ kind: 'known', commits: [commit('fix: a'), commit('fix: b')] }));
    setOpen(details, true);
    await vi.waitFor(() => expect(details.textContent).toContain('新しい方から 2 コミットまで'));
  });

  it('says that the list cannot be read, and reads again when the gap is reopened', async () => {
    const readGap = vi
      .fn<MainHistory['readGap']>()
      .mockResolvedValueOnce({ kind: 'unavailable', reason: 'mismatch' })
      .mockResolvedValueOnce({ kind: 'known', commits: [commit('fix: x')] });
    const details = showGap(1, readGap);
    setOpen(details, true);
    await vi.waitFor(() => expect(details.textContent).toContain('一覧を読めない (main の履歴と合わない)'));
    setOpen(details, false);
    setOpen(details, true);
    await vi.waitFor(() => expect(details.dataset.state).toBe('ready'));
  });
});
