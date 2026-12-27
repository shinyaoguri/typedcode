// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { openMainHistory } from '../history.js';
import type { StatusSnapshot } from '../model.js';
import { jsonReader } from '../request.js';
import { loadStatus } from '../sources.js';
import { renderProgress, renderStatus } from '../view.js';
import { type Answer, answers, serve, TARGETS } from './statusServer.js';

/** 実際の status/index.html の body を使う (ID の改名・削除を見つけるため)。script は動かさない */
const HTML = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../../status/index.html'), 'utf8');

async function show(overrides: Record<string, Answer> = {}): Promise<void> {
  const { fetch } = serve({ ...answers(), ...overrides });
  const read = jsonReader({ fetch });
  await loadStatus({ targets: TARGETS, read, history: openMainHistory(read), onUpdate: renderStatus });
}

const cell = (environment: string, app: string): HTMLElement =>
  document.querySelector<HTMLElement>(`.status-cell[data-environment="${environment}"][data-app="${app}"]`)!;

beforeEach(() => {
  document.body.innerHTML = (/<body>([\s\S]*)<\/body>/.exec(HTML)?.[1] ?? '').replace(/<script[\s\S]*?<\/script>/g, '');
});

describe('status page view', () => {
  it('gives the environments on one commit the same mark and lists them on one line', async () => {
    await show();
    const mark = cell('staging', 'editor').dataset.commitGroup;
    expect(mark).toBeTruthy();
    expect(cell('beta', 'workers').dataset.commitGroup).toBe(mark);
    expect(cell('production', 'editor').dataset.commitGroup).not.toBe(mark);
    const lines = [...document.querySelectorAll<HTMLElement>('#status-commits li')];
    expect(lines.map((line) => line.dataset.environments)).toEqual(['staging beta', 'production']);
  });

  it('names each environment, its internal id, and when it is updated', async () => {
    await show();
    const headings = [...document.querySelectorAll('#status-environments th')];
    expect(headings.map((heading) => [...heading.childNodes].map((node) => node.textContent))).toEqual([
      ['開発版', 'staging', 'main に入ると自動で更新'],
      ['ベータ版', 'beta', '開発版から昇格して更新'],
      ['本番', 'production', '2 月と 8 月にベータ版から昇格'],
    ]);
    const members = [...document.querySelectorAll('#status-commits .status-members')];
    expect(members.map((line) => line.textContent)).toEqual(['開発版 (すべて)、ベータ版 (すべて)', '本番 (すべて)']);
    expect(cell('staging', 'editor').querySelector('.status-open a')?.getAttribute('aria-label')).toBe(
      '開発版の editor を開く'
    );
  });

  it('links each commit to GitHub in a new tab without handing over the opener', async () => {
    await show();
    const link = cell('beta', 'editor').querySelector<HTMLAnchorElement>('.status-commit')!;
    expect(link.href).toBe('https://github.com/shinyaoguri/typedcode/commit/53593f67');
    expect([link.target, link.rel]).toEqual(['_blank', 'noopener noreferrer']);
  });

  it('says that a recorded version comes from the records', async () => {
    await show();
    expect(cell('production', 'author').dataset.state).toBe('recorded');
    expect(cell('production', 'author').textContent).toContain('配信の記録');
    expect(cell('beta', 'author').textContent).not.toContain('配信の記録');
  });

  it('shows no version, commit or mark for an app that cannot be read', async () => {
    await show({ 'https://verify-beta.typedcode.dev/version.json': 'offline' });
    const failed = cell('beta', 'verify');
    expect({ ...failed.dataset }).toEqual({
      environment: 'beta',
      app: 'verify',
      state: 'unavailable',
      reason: 'network',
    });
    expect(failed.textContent).toContain('取得できない');
  });

  it('shows the signing failure of a Worker as text, not as markup', async () => {
    const signing = { ok: false, reason: '<img src=x onerror=alert(1)>' };
    await show({ 'https://api-beta.example/health': { status: 503, body: { signing, version: '2027.2.0' } } });
    const workers = cell('beta', 'workers');
    expect(workers.dataset.signing).toBe('error');
    expect(workers.querySelector('img')).toBeNull();
    expect(workers.textContent).toContain(signing.reason);
  });

  it('cannot be reloaded until every value is settled, and then shows when it was read in Japan time', () => {
    const page = document.getElementById('status-page')!;
    const button = document.getElementById('status-reload') as HTMLButtonElement;
    renderProgress({ state: 'loading' });
    expect([page.dataset.state, button.disabled]).toEqual(['loading', true]);
    renderProgress({ state: 'ready', fetchedAt: new Date('2026-12-27T08:31:08Z') });
    expect([page.dataset.state, button.disabled]).toEqual(['ready', false]);
    expect(document.getElementById('status-fetched-at')?.textContent).toContain('2026-12-27 17:31:08');
  });

  it('draws a full table of loading cells before any answer arrives', () => {
    const cells: StatusSnapshot['cells'] = TARGETS.flatMap(({ id }) =>
      (['editor', 'verify', 'author', 'workers'] as const).map((app) => ({
        environment: id,
        app,
        url: null,
        cell: { kind: 'loading' as const },
        distance: null,
      }))
    );
    renderStatus({ cells, main: { kind: 'loading' } });
    expect(document.querySelectorAll('.status-cell[data-state="loading"]')).toHaveLength(12);
  });
});

describe('status/index.html', () => {
  it('asks search engines not to index the page and loads nothing from another origin (#1413)', () => {
    expect(HTML).toMatch(/<meta name="robots" content="noindex">/);
    expect([...HTML.matchAll(/<(?:link|script)\b[^>]*\b(?:href|src)="https?:/g)]).toEqual([]);
  });
});
