// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderGap } from '../gapView.js';
import type { MainHistory } from '../history.js';
import type { FindRevisions } from '../revisions.js';
import type { TimelinePoint } from '../timeline.js';

const noRevisions: FindRevisions = async () => {};

/** `count` コミット離れた 2 つの点の間を描く */
function showGap(
  count: number,
  readGap: MainHistory['readGap'],
  findRevisions: FindRevisions = noRevisions
): HTMLDetailsElement {
  const point = (behind: number, mainDay: string | null): TimelinePoint => {
    const commit = (behind % 10).toString().repeat(40);
    return { commit, environments: [], mainDay, behind, mergeBase: commit, ahead: 0 };
  };
  const gap = { from: point(count, null), to: point(0, '2026-12-27'), count };
  const details = renderGap(gap, { readGap, findRevisions }) as HTMLDetailsElement;
  document.body.append(details);
  return details;
}

function setOpen(details: HTMLDetailsElement, open: boolean): void {
  details.open = open;
  details.dispatchEvent(new Event('toggle'));
}

const commit = (subject: string, sha = 'a'.repeat(40)) => ({ sha, date: '2026-12-27T00:00:00Z', subject });

beforeEach(() => document.body.replaceChildren());

describe('gap view', () => {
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

  it('lists the changes in the order of the commits, each with its kind, pull request and commit', async () => {
    const subjects = ['feat: 足す (#12)', 'docs: 書く', 'fix: 直す', 'feat: <img src=x>'];
    const details = showGap(4, async () => ({ kind: 'known', commits: subjects.map((subject) => commit(subject)) }));
    setOpen(details, true);
    await vi.waitFor(() => expect(details.dataset.state).toBe('ready'));
    const rows = [...details.querySelectorAll<HTMLElement>('li')];
    expect(rows.map((row) => [row.dataset.kind, row.querySelector('.gap-subject')?.textContent])).toEqual([
      ['feat', '足す'],
      ['other', 'docs: 書く'],
      ['fix', '直す'],
      ['feat', '<img src=x>'],
    ]);
    expect(details.textContent).toContain('新機能 2・修正 1・その他 1');
    expect([...rows[0]!.querySelectorAll('a')].map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['足す', 'https://github.com/shinyaoguri/typedcode/pull/12'],
      ['aaaaaaa', `https://github.com/shinyaoguri/typedcode/commit/${'a'.repeat(40)}`],
    ]);
  });

  it('adds the apps as of a commit to its row, and only to the commits that have them', async () => {
    const [withApp, without] = [commit('feat: a', 'b'.repeat(40)), commit('docs: b')];
    const details = showGap(
      2,
      async () => ({ kind: 'known', commits: [without, withApp] }),
      async (commits, onFound) => {
        expect(commits).toEqual([without, withApp]);
        onFound(withApp, [{ app: 'verify', url: 'https://rev-b.example/' }]);
      }
    );
    setOpen(details, true);
    await vi.waitFor(() => expect(details.dataset.revisions).toBe('ready'));
    const links = [...details.querySelectorAll('.status-app-links a')];
    expect(links.map((a) => [a.closest('li')?.dataset.commit, a.getAttribute('href')])).toEqual([
      [withApp.sha, 'https://rev-b.example/'],
    ]);
    expect(details.textContent).toContain('その時点のアプリを開けます');
  });

  it('says that no app can be opened when none of the commits has one', async () => {
    const details = showGap(1, async () => ({ kind: 'known', commits: [commit('fix: x')] }));
    setOpen(details, true);
    await vi.waitFor(() => expect(details.textContent).toContain('開けるコミットはありません'));
  });

  it('says that the list is cut short when it does not hold the whole gap', async () => {
    const details = showGap(3, async () => ({ kind: 'known', commits: [commit('fix: a'), commit('fix: b')] }));
    setOpen(details, true);
    await vi.waitFor(() => expect(details.textContent).toContain('新しい方から 2 件'));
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
