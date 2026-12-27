import { describe, expect, it } from 'vitest';
import type { AppId, EnvironmentId, StatusCell, StatusSnapshot } from '../model.js';
import { openMainHistory } from '../history.js';
import { jsonReader } from '../request.js';
import { loadStatus } from '../sources.js';
import {
  type Answer,
  answers,
  compare,
  GITHUB,
  HEAD,
  serve,
  TARGETS,
  V1_COMMIT,
  V1_MERGE_BASE,
  versionFile,
} from './statusServer.js';

async function load(overrides: Record<string, Answer> = {}, timeoutMs?: number) {
  const { fetch, requested } = serve({ ...answers(), ...overrides });
  const updates: StatusSnapshot[] = [];
  const read = jsonReader({ fetch, timeoutMs });
  const onUpdate = (snapshot: StatusSnapshot) => updates.push(snapshot);
  await loadStatus({ targets: TARGETS, read, history: openMainHistory(read), onUpdate });
  const { cells, main } = updates.at(-1)!;
  const at = (environment: EnvironmentId, app: AppId): StatusCell =>
    cells.find((cell) => cell.environment === environment && cell.app === app)!;
  return { at, cells, main, requested, updates };
}

const RECORDED = { kind: 'recorded', version: '1.5.1', commit: V1_COMMIT, deployedAt: '2026-11-20T06:23:43Z' };

describe('loadStatus', () => {
  it('fills every app of every environment and starts from a table without any earlier value', async () => {
    const { at, cells, updates } = await load();
    expect(updates[0]?.cells.every(({ cell }) => cell.kind === 'loading')).toBe(true);
    expect(cells).toHaveLength(12);
    expect(at('dev', 'verify')).toMatchObject({
      url: 'https://dev-verify.example/',
      cell: { kind: 'live', version: 'dev+53593f6', commit: '53593f6' },
      distance: { kind: 'known', behind: 0, ahead: 0 },
    });
    expect(at('beta', 'workers')).toMatchObject({
      url: 'https://api-beta.example/health',
      cell: { kind: 'live', version: '2027.2.0-beta.24', signing: { ok: true } },
    });
  });

  it('asks GitHub for the distance of one commit once, whatever length each app abbreviates it to', async () => {
    const { requested } = await load();
    const compared = requested.filter((url) => url.startsWith(`${GITHUB}/compare/`));
    expect(compared).toHaveLength(2);
    expect(compared.filter((url) => url.includes('/53593f6'))).toHaveLength(1);
  });

  it('marks only the app that cannot be read as unavailable, with the reason', async () => {
    const { at, cells } = await load({
      'https://dev-verify.example/version.json': 'offline',
      'https://dev-author.example/version.json': { status: 500, body: {} },
      'https://verify-beta.typedcode.dev/version.json': versionFile('editor', '2027.2.0', '53593f6'),
    });
    expect(at('dev', 'verify').cell).toEqual({ kind: 'unavailable', reason: 'network' });
    expect(at('dev', 'author').cell).toEqual({ kind: 'unavailable', reason: 'http', httpStatus: 500 });
    expect(at('beta', 'verify').cell).toEqual({ kind: 'unavailable', reason: 'format' });
    expect(cells.filter(({ cell }) => cell.kind === 'unavailable')).toHaveLength(3);
  });

  it('gives up on an app that never answers and still finishes the rest', async () => {
    const { at } = await load({ 'https://beta.typedcode.dev/version.json': 'hang' }, 50);
    expect(at('beta', 'editor').cell).toEqual({ kind: 'unavailable', reason: 'timeout' });
    // Worker の URL は editor から決まるので、推測で埋めない
    expect(at('beta', 'workers')).toMatchObject({ url: null, cell: { kind: 'unavailable', reason: 'no-address' } });
    expect(at('beta', 'author').cell.kind).toBe('live');
  });

  it('shows the version of a Worker whose signing key is not ready, which answers with 503', async () => {
    const body = { status: 'error', signing: { ok: false, reason: 'SIGNING_KEY_MISMATCH' }, version: '2027.2.0' };
    const { at } = await load({ 'https://api-beta.example/health': { status: 503, body } });
    expect(at('beta', 'workers').cell).toMatchObject({
      kind: 'live',
      version: '2027.2.0',
      signing: { ok: false, detail: 'SIGNING_KEY_MISMATCH' },
    });
  });

  it('compares with the head it read first, so that main moving meanwhile does not shift the counts', async () => {
    const { at, main, requested } = await load();
    expect(main).toEqual({ kind: 'known', commit: HEAD, date: '2026-12-27T04:45:42Z' });
    expect(at('production', 'editor').distance).toEqual({
      kind: 'known',
      behind: 312,
      ahead: 1,
      mergeBase: V1_MERGE_BASE,
    });
    // 奥のページは、間を開くまで読まない
    expect(requested.filter((url) => url.startsWith(`${GITHUB}/commits`))).toEqual([`${GITHUB}/commits?page=1`]);
  });

  it('still shows the distance from the branch when the head of main cannot be read', async () => {
    const { at, main } = await load({
      [`${GITHUB}/commits?page=1`]: { status: 403, body: {} },
      [`${GITHUB}/compare/${V1_COMMIT}...main`]: compare(312, 1),
    });
    expect(main).toEqual({ kind: 'unavailable', reason: 'http', httpStatus: 403 });
    expect(at('production', 'editor').distance).toMatchObject({ kind: 'known', behind: 312 });
  });

  it('keeps the version when only the distance from main cannot be read', async () => {
    const { at } = await load({ [`${GITHUB}/compare/${V1_COMMIT}...${HEAD}`]: { status: 403, body: {} } });
    expect(at('production', 'editor')).toMatchObject({
      cell: RECORDED,
      distance: { kind: 'unavailable', reason: 'http', httpStatus: 403 },
    });
    expect(at('dev', 'editor').distance).toMatchObject({ kind: 'known' });
  });
});

describe('loadStatus for a production that does not have version.json yet', () => {
  it('fills every app from the newest successful v1 deployment and links to where v1 serves them', async () => {
    const { at } = await load();
    for (const app of ['editor', 'verify', 'author', 'workers'] as const) {
      expect(at('production', app).cell, app).toEqual(RECORDED);
    }
    expect(at('production', 'editor').url).toBe('https://typedcode.dev/');
    expect(at('production', 'verify').url).toBe('https://typedcode.dev/verify');
    expect(at('production', 'author').url).toBe('https://typedcode.dev/author');
    expect(at('production', 'workers').url).toBeNull();
  });

  it('does not fall back to an older v1 deployment once a later release has succeeded', async () => {
    const { at } = await load({
      [`${GITHUB}/deployments/3/statuses`]: { body: [{ state: 'success', created_at: '2027-02-01T00:00:00Z' }] },
    });
    for (const app of ['editor', 'verify', 'author', 'workers'] as const) {
      expect(at('production', app).cell.kind, app).toBe('unavailable');
    }
  });

  it('does not skip a deployment whose state cannot be read', async () => {
    const { at } = await load({ [`${GITHUB}/deployments/3/statuses`]: 'offline' });
    expect(at('production', 'editor').cell).toEqual({ kind: 'unavailable', reason: 'format' });
  });

  it('never fills dev from the records', async () => {
    const { at, requested } = await load({ 'https://dev-editor.example/version.json': 'offline' });
    expect(at('dev', 'editor').cell).toEqual({ kind: 'unavailable', reason: 'network' });
    expect(requested).not.toContain(`${GITHUB}/deployments?environment=dev`);
  });

  it('does not read the records when production answers for itself', async () => {
    const live = (app: string, extra = {}) => versionFile(app, '2027.2.0', '53593f6', extra);
    const { at, requested } = await load({
      'https://typedcode.dev/version.json': live('editor', { apiOrigin: 'https://api.example' }),
      'https://verify.typedcode.dev/version.json': live('verify'),
      'https://author.typedcode.dev/version.json': live('author'),
      'https://api.example/health': 'offline',
    });
    expect(at('production', 'author').cell).toMatchObject({ kind: 'live', version: '2027.2.0' });
    // 新しい版の editor が出ている以上、Worker を読めないことを v1 の記録で隠さない
    expect(at('production', 'workers').cell).toEqual({ kind: 'unavailable', reason: 'network' });
    expect(requested.filter((url) => url.startsWith(`${GITHUB}/deployments`))).toEqual([]);
  });
});

describe('loadStatus for a beta', () => {
  const betaRecord = (ref: string): Record<string, Answer> => ({
    'https://beta.typedcode.dev/version.json': 'html',
    'https://verify-beta.typedcode.dev/version.json': 'html',
    'https://author-beta.typedcode.dev/version.json': 'html',
    [`${GITHUB}/deployments?environment=beta`]: { body: [{ id: 9, ref, sha: HEAD }] },
    [`${GITHUB}/deployments/9/statuses`]: { body: [{ state: 'success', created_at: '2026-12-27T05:07:05Z' }] },
    [`${GITHUB}/compare/${HEAD}...${HEAD}`]: compare(0),
  });

  it('fills a beta published before version.json from its own records, not from those of production', async () => {
    const { at } = await load(betaRecord('v2027.2.0-beta.24'));
    for (const app of ['editor', 'verify', 'author', 'workers'] as const) {
      expect(at('beta', app), app).toMatchObject({
        cell: { kind: 'recorded', version: '2027.2.0-beta.24', commit: HEAD, deployedAt: '2026-12-27T05:07:05Z' },
        distance: { kind: 'known', behind: 0 },
      });
    }
    expect(at('beta', 'verify').url).toBe('https://verify-beta.typedcode.dev/');
    expect(at('beta', 'workers').url).toBeNull();
    expect(at('production', 'editor').cell).toEqual(RECORDED);
  });

  it('does not hide a failure of a beta that has version.json', async () => {
    const { at } = await load(betaRecord('v2027.2.0-beta.25'));
    expect(at('beta', 'editor').cell).toEqual({ kind: 'unavailable', reason: 'format' });
    expect(at('beta', 'workers').cell).toEqual({ kind: 'unavailable', reason: 'no-address' });
  });
});
