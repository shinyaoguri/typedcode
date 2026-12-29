// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { openMainHistory } from '../history.js';
import { jsonReader } from '../request.js';
import { loadStatus } from '../sources.js';
import { buildTimeline } from '../timeline.js';
import { renderProgress, renderTimeline } from '../view.js';
import {
  type Answer,
  answers,
  compare,
  GITHUB,
  HEAD,
  historySha,
  serve,
  TARGETS,
  versionFile,
} from './statusServer.js';

/** 実際の status/index.html の body を使う (ID の改名・削除を見つけるため)。script は動かさない */
const HTML = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../status/index.html'), 'utf8');

async function show(overrides: Record<string, Answer> = {}): Promise<void> {
  const { fetch } = serve({ ...answers(), ...overrides });
  const read = jsonReader({ fetch });
  const history = openMainHistory(read);
  await loadStatus({
    targets: TARGETS,
    read,
    history,
    onUpdate: (snapshot) =>
      renderTimeline(buildTimeline(snapshot), { readGap: history.readGap, findRevisions: async () => {} }),
  });
}

const points = () => [...document.querySelectorAll<HTMLElement>('#timeline-points > li')];
const unplaced = () => [...document.querySelectorAll<HTMLElement>('#timeline-unplaced .status-environment')];
const environment = (id: string) =>
  document.querySelector<HTMLElement>(`#timeline-points .status-environment[data-environment="${id}"]`)!;

beforeEach(() => {
  document.body.innerHTML = (/<body>([\s\S]*)<\/body>/.exec(HTML)?.[1] ?? '').replace(/<script[\s\S]*?<\/script>/g, '');
});

describe('status page view', () => {
  it('lists the points from the newest, each with the number of commits down to the next one', async () => {
    await show();
    expect(points().map(({ dataset }) => [dataset.environments, dataset.main, dataset.gap])).toEqual([
      ['dev beta', 'true', '312'],
      ['production', 'false', undefined],
    ]);
    const summary = document.querySelector('.timeline-gap-details > summary');
    expect(summary?.textContent).toBe('本番 から 開発版・ベータ版 まで 312 コミット');
  });

  it('says the version, the commit and the day of an environment once (#1591)', async () => {
    await show();
    const text = document.getElementById('status-page')?.textContent ?? '';
    for (const once of ['2027.2.0-beta.24', '1.5.1', '5ccd31a', '2026-11-20', 'main に無い変更 1 件']) {
      expect(text.split(once).length - 1, once).toBe(1);
    }
    expect(environment('beta').querySelector('h2')?.textContent).toBe('ベータ版 2027.2.0-beta.24');
  });

  it('leaves out a version that only repeats the commit next to it', async () => {
    await show();
    expect(environment('dev').dataset.version).toBe('dev+53593f6');
    expect(environment('dev').querySelector('h2')?.textContent).toBe('開発版');
    expect(environment('dev').textContent).not.toContain('dev+');
  });

  it('opens the running apps of each environment, but not the API while it is well', async () => {
    await show();
    const links = (id: string) =>
      [...environment(id).querySelectorAll<HTMLAnchorElement>('.status-app-links a')].map((a) => [
        a.dataset.app,
        a.getAttribute('href'),
        a.getAttribute('aria-label'),
      ]);
    expect(links('beta')).toEqual([
      ['editor', 'https://beta.typedcode.dev/', 'ベータ版のエディタを開く'],
      ['verify', 'https://verify-beta.typedcode.dev/', 'ベータ版の検証を開く'],
      ['author', 'https://author-beta.typedcode.dev/', 'ベータ版の作問を開く'],
    ]);
    expect(links('production').map(([, href]) => href)).toEqual([
      'https://typedcode.dev/',
      'https://typedcode.dev/verify',
      'https://typedcode.dev/author',
    ]);
    expect(links('dev')).toHaveLength(3);
  });

  it('links each commit to GitHub in a new tab without handing over the opener', async () => {
    await show();
    const link = environment('beta').querySelector<HTMLAnchorElement>('.status-commit')!;
    expect(link.href).toBe('https://github.com/shinyaoguri/typedcode/commit/53593f67');
    expect([link.target, link.rel]).toEqual(['_blank', 'noopener noreferrer']);
  });

  it('says that a recorded version comes from the records', async () => {
    await show();
    expect(environment('production').dataset.recorded).toBe('true');
    expect(environment('production').textContent).toContain('GitHub の記録');
    expect(environment('beta').textContent).not.toContain('GitHub の記録');
  });

  it('names the apps when an environment is split between two commits', async () => {
    const commit = historySha(4).slice(0, 8);
    await show({
      'https://author-beta.typedcode.dev/version.json': versionFile('author', '2027.2.0-beta.25', commit),
      [`${GITHUB}/compare/${commit}...${HEAD}`]: compare(4),
    });
    const names = [...document.querySelectorAll('[data-environment="beta"] h2')].map((h2) => h2.textContent);
    expect(names).toEqual(['ベータ版 (エディタ・検証・API) 2027.2.0-beta.24', 'ベータ版 (作問) 2027.2.0-beta.25']);
  });

  it('keeps an app that cannot be read off the line, with the reason and no version', async () => {
    await show({ 'https://verify-beta.typedcode.dev/version.json': 'offline' });
    expect(unplaced().map((own) => ({ ...own.dataset }))).toEqual([
      { environment: 'beta', apps: 'verify', recorded: 'false', problems: '1' },
    ]);
    expect(unplaced()[0]?.textContent).toContain('取得できない (応答を読めない)');
    expect(environment('beta').dataset.apps).toBe('editor author workers');
  });

  it('shows the signing failure of a Worker as text, not as markup, and links to its report', async () => {
    const signing = { ok: false, reason: '<img src=x onerror=alert(1)>' };
    const body = { signing, version: '2027.2.0', gitCommit: '53593f67' };
    await show({ 'https://api-beta.example/health': { status: 503, body } });
    const beta = environment('beta');
    expect(beta.dataset.problems).toBe('1');
    expect(beta.querySelector('img')).toBeNull();
    expect(beta.textContent).toContain(signing.reason);
    expect(beta.querySelector('a[data-app="workers"]')?.getAttribute('href')).toBe('https://api-beta.example/health');
  });

  it('still shows and opens every environment when GitHub does not tell the head of main', async () => {
    await show({ [`${GITHUB}/commits?page=1`]: { status: 403, body: {} } });
    expect(document.getElementById('status-timeline')?.dataset.state).toBe('unavailable');
    expect(document.getElementById('timeline-message')?.textContent).toContain('HTTP 403');
    expect(points()).toEqual([]);
    expect(
      unplaced().map((own) => [own.dataset.environment, own.querySelectorAll('.status-app-links a').length])
    ).toEqual([
      ['dev', 3],
      ['beta', 3],
      ['production', 3],
    ]);
  });

  it('draws nothing but a message while anything is being read', () => {
    renderTimeline(
      { kind: 'loading' },
      { readGap: async () => ({ kind: 'known', commits: [] }), findRevisions: async () => {} }
    );
    expect(document.getElementById('timeline-message')?.textContent).toBe('読み込み中');
    expect([points(), unplaced()]).toEqual([[], []]);
  });

  it('cannot be reloaded until every value is settled, and then shows when it was read in Japan time', () => {
    const page = document.getElementById('status-page')!;
    const button = document.getElementById('status-reload') as HTMLButtonElement;
    renderProgress({ state: 'loading' });
    expect([page.dataset.state, button.disabled]).toEqual(['loading', true]);
    renderProgress({ state: 'ready', fetchedAt: new Date('2026-12-27T08:31:08Z') });
    expect([page.dataset.state, button.disabled]).toEqual(['ready', false]);
    expect(document.getElementById('status-fetched-at')?.textContent).toBe('2026-12-27 17:31 時点');
  });
});

describe('status/index.html', () => {
  it('asks search engines not to index the page and loads nothing from another origin (#1413)', () => {
    expect(HTML).toMatch(/<meta name="robots" content="noindex">/);
    expect([...HTML.matchAll(/<(?:link|script)\b[^>]*\b(?:href|src)="https?:/g)]).toEqual([]);
  });
});
