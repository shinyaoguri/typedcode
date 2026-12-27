import { describe, expect, it } from 'vitest';
import {
  type Cell,
  describeDistance,
  describeMembers,
  formatJst,
  groupByCommit,
  parseCommits,
  parseCompare,
  parseHealth,
  parseLatestState,
  parseVersionFile,
  recordedCell,
  type StatusCell,
} from '../model.js';

const VERSION_FILE = {
  app: 'editor',
  version: 'dev+53593f6',
  gitCommit: '53593f6',
  gitCommitDate: '2026-12-27T16:00:00+09:00',
  buildDate: '2026-12-27T08:31:08.000Z',
  apiOrigin: 'https://api.example.workers.dev',
};

const SHA = '5ccd31ad73b30edc4a1322111024e1f8f43300c1';

function cell(environment: StatusCell['environment'], app: StatusCell['app'], commit: string | null): StatusCell {
  const value: Cell = { kind: 'live', version: '1.0.0', commit, buildDate: null };
  return { environment, app, url: null, cell: value, distance: null };
}

describe('parseVersionFile', () => {
  it('reads the version, the commit, the build time and the API origin the build carries', () => {
    expect(parseVersionFile(VERSION_FILE, 'editor')).toEqual({
      cell: { kind: 'live', version: 'dev+53593f6', commit: '53593f6', buildDate: VERSION_FILE.buildDate },
      apiOrigin: 'https://api.example.workers.dev',
    });
  });

  it.each([
    ['an HTML page parsed as nothing', null],
    ['another app', { ...VERSION_FILE, app: 'verify' }],
    ['a version with markup', { ...VERSION_FILE, version: '<img src=x>' }],
    ['a commit that is not hexadecimal', { ...VERSION_FILE, gitCommit: '../../evil' }],
    ['a missing commit', { ...VERSION_FILE, gitCommit: undefined }],
  ])('refuses %s instead of showing part of it', (_label, raw) => {
    expect(parseVersionFile(raw, 'editor')).toBeNull();
  });

  it('takes a build without git as an unknown commit', () => {
    expect(
      parseVersionFile({ ...VERSION_FILE, version: 'dev', gitCommit: 'unknown' }, 'editor')?.cell.commit
    ).toBeNull();
  });

  it.each(['https://api.example.workers.dev/path', 'javascript:alert(1)', 'https://user@api.example.dev', 42, null])(
    'does not turn %s into an address to read',
    (apiOrigin) => {
      expect(parseVersionFile({ ...VERSION_FILE, apiOrigin }, 'editor')?.apiOrigin).toBeNull();
    }
  );
});

describe('parseHealth', () => {
  it('keeps the version next to a failed signing check', () => {
    const body = { status: 'error', signing: { ok: false, reason: 'SIGNING_KEY_MISMATCH' }, version: '2027.2.0' };
    expect(parseHealth({ ...body, gitCommit: '53593f6' })).toEqual({
      kind: 'live',
      version: '2027.2.0',
      commit: '53593f6',
      buildDate: null,
      signing: { ok: false, detail: 'SIGNING_KEY_MISMATCH' },
    });
  });

  it('leaves the version unknown when the Worker was deployed without one', () => {
    expect(parseHealth({ status: 'ok', signing: { ok: true, keyId: 'k' } })).toMatchObject({
      version: null,
      commit: null,
      signing: { ok: true },
    });
  });

  it('refuses a body that is not a health report', () => {
    expect(parseHealth({ success: false, message: 'Internal server error' })).toBeNull();
    expect(parseHealth({ signing: { ok: true }, gitCommit: 'not-hex' })).toBeNull();
  });
});

describe('distance from main', () => {
  it.each([
    [0, 0, 'main と同じ'],
    [12, 0, 'main より 12 コミット前'],
    [312, 1, 'main より 312 コミット前 (main に無いコミットが 1 個)'],
    [0, 2, 'main に無いコミットが 2 個'],
  ])('describes %i behind and %i ahead without calling a diverged commit the same as main', (behind, ahead, text) => {
    const raw = { ahead_by: behind, behind_by: ahead, merge_base_commit: { sha: SHA } };
    expect(describeDistance(parseCompare(raw)!)).toBe(text);
  });

  it('refuses a comparison without both counts and the commit it was made from', () => {
    const merge_base_commit = { sha: SHA };
    expect(parseCompare({ ahead_by: 3, merge_base_commit })).toBeNull();
    expect(parseCompare({ ahead_by: '3', behind_by: 0, merge_base_commit })).toBeNull();
    expect(parseCompare({ ahead_by: 3, behind_by: 0 })).toBeNull();
    expect(parseCompare({ ahead_by: 3, behind_by: 0, merge_base_commit: { sha: '53593f6' } })).toBeNull();
    expect(parseCompare({ message: 'API rate limit exceeded' })).toBeNull();
  });
});

describe('parseCommits', () => {
  const entry = {
    sha: SHA,
    commit: { message: 'fix: 直す (#1)\n\n本文', committer: { date: '2026-11-20T00:41:41Z' } },
  };

  it('keeps only the first line of the message', () => {
    expect(parseCommits([entry])).toEqual([{ sha: SHA, date: '2026-11-20T00:41:41Z', subject: 'fix: 直す (#1)' }]);
  });

  it.each([
    ['an abbreviated commit', { ...entry, sha: '5ccd31a' }],
    ['no message', { ...entry, commit: { ...entry.commit, message: undefined } }],
    ['a date that is not a date', { ...entry, commit: { ...entry.commit, committer: { date: '<b>' } } }],
  ])(
    'refuses the whole list when one commit has %s, since a gap in it would shift every position',
    (_label, broken) => {
      expect(parseCommits([entry, broken])).toBeNull();
    }
  );
});

describe('groupByCommit', () => {
  it('puts abbreviations of different lengths of one commit under one mark, and other commits under another', () => {
    const cells = [
      cell('dev', 'editor', '53593f6'),
      cell('dev', 'verify', null),
      cell('beta', 'editor', '53593f67'),
      cell('production', 'editor', '5ccd31ad73b30edc4a1322111024e1f8f43300c1'),
    ];
    expect(groupByCommit(cells).map(({ label, commit, members }) => [label, commit, describeMembers(members)])).toEqual(
      [
        ['A', '53593f67', '開発版 (editor)、ベータ版 (editor)'],
        ['B', '5ccd31ad73b30edc4a1322111024e1f8f43300c1', '本番 (editor)'],
      ]
    );
  });

  it('says すべて only when every app of the environment is on the commit', () => {
    const all = (['editor', 'verify', 'author', 'workers'] as const).map((app) => cell('beta', app, '53593f6'));
    expect(describeMembers(all)).toBe('ベータ版 (すべて)');
    expect(describeMembers(all.slice(1))).toBe('ベータ版 (verify・author・workers)');
  });
});

describe('deployment records', () => {
  it('stands in only for the releases before version.json, so that a later one that cannot be read is not hidden', () => {
    const deployedAt = '2026-11-20T06:23:43Z';
    const recorded = { kind: 'recorded', version: '1.5.1', commit: SHA, deployedAt };
    expect(recordedCell({ id: 1, ref: 'v1.5.1', sha: SHA }, deployedAt)).toEqual(recorded);
    for (const beta of [1, 9, 10, 24]) {
      const version = `2027.2.0-beta.${beta}`;
      expect(recordedCell({ id: 1, ref: `v${version}`, sha: SHA }, deployedAt)).toEqual({ ...recorded, version });
    }
    const later = ['v2027.2.0-beta.25', 'v2027.2.0-beta.240', 'v2027.8.0-beta.1', 'v2027.2.0', 'v10.0.0'];
    for (const ref of [...later, 'v2027.2.0-beta.0', 'main', 'v1.5.1/<b>']) {
      expect(recordedCell({ id: 1, ref, sha: SHA }, deployedAt), ref).toBeNull();
    }
  });

  it('takes the newest status of a deployment regardless of the order', () => {
    const statuses = [
      { state: 'success', created_at: '2026-11-20T06:23:43Z' },
      { state: 'inactive', created_at: '2026-11-21T00:00:00Z' },
      { state: 'waiting', created_at: '2026-11-20T06:22:02Z' },
    ];
    expect(parseLatestState(statuses)).toEqual({ state: 'inactive', at: '2026-11-21T00:00:00Z' });
    expect(parseLatestState([])).toEqual({ state: '', at: '' });
    expect(parseLatestState([{ state: 'success' }])).toBeNull();
  });
});

describe('formatJst', () => {
  it('shows a time in Japan regardless of the time zone it was written in', () => {
    expect(formatJst('2026-12-27T15:30:05Z')).toBe('2026-12-28 00:30');
    expect(formatJst('2026-12-27T16:00:09+09:00', { seconds: true })).toBe('2026-12-27 16:00:09');
    expect(formatJst('yesterday')).toBeNull();
  });
});
