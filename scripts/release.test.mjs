/**
 * scripts/release.mjs (changelog.d の断片から Release ノートを組む・断片を検査する。#842 / 次の beta 版と
 * 打つコミットを決める。#843 / ADR-0055) の検証。
 * 実行: `node --test scripts/release.test.mjs` (CI は check job が scripts/*.test.mjs を回す)。
 *
 * notes と beta の git の扱い (前回のタグ・追加された断片・断片を足したコミットの除外・タグ以降のコミット) は、
 * 使い捨ての git リポジトリを組み立てて CLI を実際に打って確かめる。beta が読む Deploy の run は
 * RELEASE_DEPLOY_RUNS_FILE で差し替える。正式版の昇格・patch・タグの位置の検証 (#844) は純関数で決め、
 * promote / patch / verify-tag の CLI も同じ足場で打つ。2 月・8 月のメンテナンス期間中に main から何回も出す形
 * (#1106) は、期間の中と外の日付で同じ CLI を打ち分けて確かめる。末尾で deploy.yml・publish-app.yml・release.yml の条件も
 * 固定する (どの ref でどの環境の job が走るか・環境ごとの値が別の環境の値に落ちないかは、GitHub の式を評価して見る。#845)。
 */

import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildReleaseNotes,
  checkTagPlacement,
  cycleFor,
  EMPTY_NOTES,
  EXIT_SKIP,
  inMaintenancePeriod,
  isReleaseSubject,
  jstYearMonth,
  lintFragments,
  nextBetaVersion,
  parseVersionTag,
  pickVerifiedCommit,
  planBeta,
  planPatch,
  planPromotion,
  verifiedShasFromRuns,
} from './release.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'release.mjs');

describe('buildReleaseNotes', () => {
  it('orders sections as breaking, feature, fix, perf, docs and omits empty ones', () => {
    const notes = buildReleaseNotes({
      fragments: [
        { name: 'b.docs.md', body: 'docs item' },
        { name: 'a.fix.md', body: 'fix item' },
        { name: 'c.breaking.md', body: 'breaking item' },
      ],
      commits: [{ subject: 'feat(editor): new thing', addedFragments: [] }],
    });
    assert.equal(
      notes,
      [
        '## 破壊的変更',
        '',
        '- breaking item',
        '',
        '## 新機能',
        '',
        '- feat(editor): new thing',
        '',
        '## 修正',
        '',
        '- fix item',
        '',
        '## ドキュメント',
        '',
        '- docs item',
        '',
      ].join('\n')
    );
  });

  it('lists fragments by name before commit subjects (oldest first) within a section', () => {
    const notes = buildReleaseNotes({
      fragments: [
        { name: 'zeta.fix.md', body: 'zeta' },
        { name: 'alpha.fix.md', body: 'alpha' },
      ],
      commits: [
        { subject: 'fix: older', addedFragments: [] },
        { subject: 'fix: newer', addedFragments: [] },
      ],
    });
    assert.equal(notes, '## 修正\n\n- alpha\n- zeta\n- fix: older\n- fix: newer\n');
  });

  it('keeps a multi-paragraph fragment inside one bullet item by indenting the following lines', () => {
    const notes = buildReleaseNotes({
      fragments: [{ name: 'x.breaking.md', body: 'First line.\nSecond line.\n\nMigration:\n1. do this\n' }],
      commits: [],
    });
    assert.equal(notes, '## 破壊的変更\n\n- First line.\n  Second line.\n\n  Migration:\n  1. do this\n');
  });

  it('drops HTML comments from fragment bodies', () => {
    const notes = buildReleaseNotes({
      fragments: [{ name: 'x.fix.md', body: '<!-- 書き方のメモ -->\nVisible text.<!-- inline -->\n' }],
      commits: [],
    });
    assert.equal(notes, '## 修正\n\n- Visible text.\n');
  });

  it('prints the single no-change line when there is no section', () => {
    const notes = buildReleaseNotes({
      fragments: [],
      commits: [
        { subject: 'docs: update', addedFragments: [] },
        { subject: 'chore: tidy', addedFragments: [] },
      ],
    });
    assert.equal(notes, `${EMPTY_NOTES}\n`);
  });

  it('puts a breaking (!) commit without a fragment into the breaking section', () => {
    const notes = buildReleaseNotes({
      fragments: [],
      commits: [{ subject: 'feat(editor)!: drop x', addedFragments: [] }],
    });
    assert.equal(notes, '## 破壊的変更\n\n- feat(editor)!: drop x\n');
  });

  it('omits the subject of a commit that added a fragment', () => {
    const notes = buildReleaseNotes({
      fragments: [{ name: 'tab.fix.md', body: 'Tab names fixed.' }],
      commits: [{ subject: 'fix: tab name', addedFragments: ['changelog.d/tab.fix.md'] }],
    });
    assert.equal(notes, '## 修正\n\n- Tab names fixed.\n');
  });

  // #1103: beta の prerelease だけが、試す先の URL を先頭に載せる
  it('starts the notes with the three beta URLs when the channel is beta, followed by the usual notes', () => {
    const input = { fragments: [{ name: 'a.fix.md', body: 'fix item' }], commits: [] };
    const [first, ...rest] = buildReleaseNotes({ ...input, channel: 'beta' }).split(/\n\n(?=## 修正)/);
    assert.deepEqual(
      [...first.matchAll(/^- (.+): (https:\S+)$/gm)].map(([, name, url]) => [name, url]),
      [
        ['エディタ', 'https://beta.typedcode.dev'],
        ['検証アプリ', 'https://verify-beta.typedcode.dev'],
        ['作問画面', 'https://author-beta.typedcode.dev'],
      ]
    );
    assert.equal(rest.join(''), buildReleaseNotes(input));
  });

  it('keeps the beta URLs at the top when nothing visible changed', () => {
    const notes = buildReleaseNotes({ fragments: [], commits: [], channel: 'beta' });
    assert.ok(notes.indexOf('https://beta.typedcode.dev') < notes.indexOf(EMPTY_NOTES), notes);
  });
});

describe('isReleaseSubject', () => {
  for (const subject of ['fix: x', 'feat(editor): x', 'feat(editor)!: x']) {
    it(`treats "${subject}" as a user-facing change`, () => {
      assert.equal(isReleaseSubject(subject), true);
    });
  }
  for (const subject of ['docs: x', 'chore: x', 'ci: x', 'refactor: x']) {
    it(`does not treat "${subject}" as a user-facing change`, () => {
      assert.equal(isReleaseSubject(subject), false);
    });
  }
});

describe('lintFragments', () => {
  const file = (name, body = 'Some change.') => ({ name, isDirectory: false, body });

  for (const name of ['Bad Name.md', 'UPPER.fix.md', 'thing.unknown.md']) {
    it(`reports a fragment whose name does not match the form: ${name}`, () => {
      assert.deepEqual(
        lintFragments([file(name)]).map((p) => p.name),
        [name]
      );
    });
  }

  it('reports an empty fragment', () => {
    assert.deepEqual(
      lintFragments([file('empty.fix.md', '  \n')]).map((p) => p.name),
      ['empty.fix.md']
    );
  });

  it('reports a fragment that holds only an HTML comment', () => {
    assert.deepEqual(
      lintFragments([file('comment.fix.md', '<!-- todo -->\n')]).map((p) => p.name),
      ['comment.fix.md']
    );
  });

  it('passes a well-formed fragment, README.md and a subdirectory', () => {
    assert.deepEqual(
      lintFragments([
        file('fix-tab-name.fix.md'),
        file('a1-b2.breaking.md'),
        file('README.md', ''),
        { name: 'Archive Dir', isDirectory: true },
      ]),
      []
    );
  });
});

describe('release.mjs lint (CLI)', () => {
  let dir;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'release-lint-'));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  it('exits 0 when changelog.d does not exist', () => {
    const result = spawnSync(process.execPath, [SCRIPT, 'lint'], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 0);
  });

  it('exits 1 and names the file when a fragment is malformed, ignoring files in subdirectories', () => {
    mkdirSync(join(dir, 'changelog.d', 'old'), { recursive: true });
    writeFileSync(join(dir, 'changelog.d', 'old', 'Whatever.txt'), '');
    writeFileSync(join(dir, 'changelog.d', 'good.fix.md'), 'Fixed.\n');
    writeFileSync(join(dir, 'changelog.d', 'Bad Name.md'), 'x\n');
    const result = spawnSync(process.execPath, [SCRIPT, 'lint'], { cwd: dir, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Bad Name\.md/);
    assert.doesNotMatch(result.stderr, /good\.fix\.md|Whatever/);
  });
});

/** 使い捨ての git リポジトリの足場 (notes と beta の CLI の結合テストが使う)。 */
function throwawayRepo(prefix) {
  const repo = mkdtempSync(join(tmpdir(), prefix));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  const commit = (subject, files = {}) => {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), body);
    }
    git('add', '-A');
    git('commit', '--allow-empty', '-q', '-m', subject);
    return git('rev-parse', 'HEAD').trim();
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Release Test');
  git('config', 'user.email', 'release-test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'tag.gpgsign', 'false');
  return { repo, git, commit };
}

describe('release.mjs notes (CLI on a throwaway git repository)', () => {
  let repo;
  let git;
  let commit;
  const notes = (...args) => spawnSync(process.execPath, [SCRIPT, 'notes', ...args], { cwd: repo, encoding: 'utf8' });

  before(() => {
    ({ repo, git, commit } = throwawayRepo('release-notes-'));
    commit('chore: init', { 'README.md': 'repo\n' });
    commit('fix: old thing', { 'changelog.d/old-thing.fix.md': 'Old thing body.\n' });
    git('tag', 'v1.0.0');
    // タグより前の断片を後から書き直しても、追加ではないので今回のノートには載らない
    commit('docs: reword old fragment', { 'changelog.d/old-thing.fix.md': 'Old thing body, reworded.\n' });
    commit('fix: tab name subject', { 'changelog.d/fix-tab-name.fix.md': 'Tab name body.\n' });
    commit('feat(editor): 何か');
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  it('builds notes from fragments added since the nearest v* tag and fix / feat commits without fragments', () => {
    const result = notes();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '## 新機能\n\n- feat(editor): 何か\n\n## 修正\n\n- Tab name body.\n');
    assert.doesNotMatch(result.stdout, /Old thing body/);
    assert.doesNotMatch(result.stdout, /fix: tab name subject/);
  });

  it('uses --since instead of the nearest tag', () => {
    const since = git('rev-list', '--max-parents=0', 'HEAD').trim();
    const result = notes('--since', since);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Old thing body/);
    assert.match(result.stdout, /Tab name body/);
  });

  it('exits 1 with a reason when no v* tag is reachable and --since is not given', () => {
    const first = git('rev-list', '--max-parents=0', 'HEAD').trim();
    const result = notes('--to', first);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /v\* タグが無い/);
  });

  // #1103: 付けたときだけ beta 環境の URL が先頭に出る。付けない呼び出し (正式版と patch) の出力は変わらない
  it('puts the beta URLs before the notes with --channel beta, and not without it', () => {
    const plain = notes();
    const beta = notes('--channel', 'beta');
    assert.equal(beta.status, 0, beta.stderr);
    assert.ok(beta.stdout.endsWith(`\n\n${plain.stdout}`), beta.stdout);
    for (const url of [
      'https://beta.typedcode.dev',
      'https://verify-beta.typedcode.dev',
      'https://author-beta.typedcode.dev',
    ]) {
      assert.ok(beta.stdout.slice(0, -plain.stdout.length).includes(url), url);
      assert.ok(!plain.stdout.includes(url), url);
    }
  });

  it('rejects a channel other than beta', () => {
    const result = notes('--channel', 'stable');
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /--channel/);
  });
});

// ---------------------------------------------------------------------------
// beta 版 (#843 / ADR-0055 の決定 2・4)
// ---------------------------------------------------------------------------

const betas = (year, month, from, to, patch = 0) =>
  Array.from({ length: to - from + 1 }, (_, i) => `v${year}.${month}.${patch}-beta.${from + i}`);

describe('nextBetaVersion', () => {
  const cases = [
    { today: { year: 2026, month: 11 }, tags: ['v1.4.0'], expected: 'v2027.2.0-beta.1' },
    { today: { year: 2026, month: 12 }, tags: ['v1.4.0', ...betas(2027, 2, 1, 9)], expected: 'v2027.2.0-beta.10' },
    { today: { year: 2027, month: 2 }, tags: ['v1.4.0', ...betas(2027, 2, 1, 40)], expected: 'v2027.2.0-beta.41' },
    // メンテナンス期間 (2 月) の中は、正式版を出した後もそのサイクルに留まり、次の版の beta になる (#1106)
    { today: { year: 2027, month: 2 }, tags: [...betas(2027, 2, 1, 40), 'v2027.2.0'], expected: 'v2027.2.1-beta.1' },
    {
      today: { year: 2027, month: 2 },
      tags: [...betas(2027, 2, 1, 40), 'v2027.2.0', ...betas(2027, 2, 1, 3, 1)],
      expected: 'v2027.2.1-beta.4',
    },
    {
      today: { year: 2027, month: 2 },
      tags: ['v2027.2.0', ...betas(2027, 2, 1, 3, 1), 'v2027.2.1'],
      expected: 'v2027.2.2-beta.1',
    },
    { today: { year: 2027, month: 8 }, tags: ['v2027.2.0', 'v2027.2.1', 'v2027.8.0'], expected: 'v2027.8.1-beta.1' },
    // 期間が終われば次のサイクルの .0 へ進む
    { today: { year: 2027, month: 3 }, tags: ['v1.4.0', ...betas(2027, 2, 1, 40)], expected: 'v2027.8.0-beta.1' },
    { today: { year: 2027, month: 3 }, tags: ['v2027.2.0', 'v2027.2.1', 'v2027.2.2'], expected: 'v2027.8.0-beta.1' },
  ];
  for (const { today, tags, expected } of cases) {
    const shown = tags.length > 3 ? `${tags.length} tags` : tags.join(', ');
    it(`picks ${expected} on ${today.year}-${today.month} with ${shown}`, () => {
      assert.equal(nextBetaVersion(today, tags), expected);
    });
  }

  it('compares N as a number, so beta.2 and beta.10 lead to beta.11', () => {
    assert.equal(
      nextBetaVersion({ year: 2026, month: 12 }, ['v2027.2.0-beta.2', 'v2027.2.0-beta.10']),
      'v2027.2.0-beta.11'
    );
  });

  it('does not count beta tags of another cycle', () => {
    assert.equal(
      nextBetaVersion({ year: 2027, month: 3 }, ['v2027.2.0-beta.7', 'v2028.2.0-beta.3', 'v2027.8.0-beta.2x']),
      'v2027.8.0-beta.1'
    );
  });

  it('numbers the patch from the releases of its own cycle only, ignoring other series and beta tags', () => {
    assert.equal(
      nextBetaVersion({ year: 2027, month: 2 }, [
        'v2027.2.0',
        'v2026.2.5',
        'v2027.8.3',
        'v20272.2.4',
        'v2027.2.3-beta.1',
      ]),
      'v2027.2.1-beta.1'
    );
  });
});

describe('cycleFor', () => {
  const cases = [
    { today: { year: 2027, month: 1 }, expected: { year: 2027, month: 2 } },
    { today: { year: 2027, month: 2 }, expected: { year: 2027, month: 2 } },
    { today: { year: 2027, month: 3 }, expected: { year: 2027, month: 8 } },
    { today: { year: 2027, month: 8 }, expected: { year: 2027, month: 8 } },
    { today: { year: 2027, month: 9 }, expected: { year: 2028, month: 2 } },
    { today: { year: 2027, month: 12 }, expected: { year: 2028, month: 2 } },
  ];
  for (const { today, expected } of cases) {
    it(`heads for ${expected.year}.${expected.month} on ${today.year}-${today.month}`, () => {
      assert.deepEqual(cycleFor(today), expected);
    });
  }
});

describe('inMaintenancePeriod', () => {
  for (const month of [2, 8]) {
    it(`treats the whole of month ${month} as the maintenance period`, () => {
      assert.equal(inMaintenancePeriod({ year: 2027, month }), true);
    });
  }
  for (const month of [1, 3, 7, 9, 12]) {
    it(`treats month ${month} as outside the maintenance period`, () => {
      assert.equal(inMaintenancePeriod({ year: 2027, month }), false);
    });
  }
});

describe('jstYearMonth', () => {
  it('reads 20:47 UTC on Feb 28 as March in JST', () => {
    assert.deepEqual(jstYearMonth(new Date('2027-02-28T20:47:00Z')), { year: 2027, month: 3 });
  });

  it('reads 14:59 UTC on Feb 28 as February in JST', () => {
    assert.deepEqual(jstYearMonth(new Date('2027-02-28T14:59:00Z')), { year: 2027, month: 2 });
  });
});

describe('verifiedShasFromRuns', () => {
  it('counts only successful runs, not failed, cancelled or in-progress ones', () => {
    const shas = verifiedShasFromRuns([
      { head_sha: 'ok', conclusion: 'success' },
      { head_sha: 'failed', conclusion: 'failure' },
      { head_sha: 'cancelled', conclusion: 'cancelled' },
      { head_sha: 'running', conclusion: null },
    ]);
    assert.deepEqual([...shas], ['ok']);
  });

  it('throws when the runs are not an array', () => {
    assert.throws(() => verifiedShasFromRuns(undefined), /配列ではない/);
  });
});

describe('pickVerifiedCommit', () => {
  const commits = [
    { sha: 'tip', subject: 'fix: tip' },
    { sha: 'mid', subject: 'docs: mid' },
    { sha: 'old', subject: 'fix: old' },
  ];

  it('skips an unverified tip and picks the newest verified commit behind it', () => {
    assert.equal(pickVerifiedCommit(commits, new Set(['old', 'mid']))?.sha, 'mid');
  });

  it('returns null when no commit is verified', () => {
    assert.equal(pickVerifiedCommit(commits, ['elsewhere']), null);
  });

  it('returns null for no commits', () => {
    assert.equal(pickVerifiedCommit([], ['tip']), null);
  });
});

describe('planBeta', () => {
  const today = { year: 2026, month: 11 };
  const tags = ['v1.4.0'];

  it('skips when the commits are only docs / chore / ci', () => {
    const plan = planBeta({
      today,
      tags,
      commits: [
        { sha: 'c', subject: 'ci: c' },
        { sha: 'b', subject: 'chore: b' },
        { sha: 'a', subject: 'docs: a' },
      ],
      verifiedShas: ['c'],
    });
    assert.equal(plan.release, false);
    assert.match(plan.reason, /fix \/ feat が無い/);
  });

  it('skips when the only fix is newer than the verified commit', () => {
    const plan = planBeta({
      today,
      tags,
      commits: [
        { sha: 'new', subject: 'fix: not deployed yet' },
        { sha: 'verified', subject: 'docs: deployed' },
      ],
      verifiedShas: ['verified'],
    });
    assert.equal(plan.release, false);
    assert.match(plan.reason, /fix \/ feat が無い/);
  });

  it('releases the verified commit when it or an older commit since the tag is a feat', () => {
    const plan = planBeta({
      today,
      tags,
      commits: [
        { sha: 'new', subject: 'docs: newer' },
        { sha: 'verified', subject: 'chore: deployed' },
        { sha: 'old', subject: 'feat(editor): older' },
      ],
      verifiedShas: ['verified', 'old'],
    });
    assert.deepEqual(plan, { release: true, tag: 'v2027.2.0-beta.1', sha: 'verified' });
  });

  it('skips with its own reason when there is no commit since the latest tag', () => {
    const plan = planBeta({ today, tags, commits: [], verifiedShas: ['x'] });
    assert.equal(plan.release, false);
    assert.match(plan.reason, /コミットが無い/);
  });

  it('skips when no commit since the latest tag has a successful Deploy', () => {
    const plan = planBeta({ today, tags, commits: [{ sha: 'a', subject: 'fix: a' }], verifiedShas: [] });
    assert.equal(plan.release, false);
    assert.match(plan.reason, /Deploy が success のものが無い/);
  });
});

describe('planBeta with a confirmed commit (#1528)', () => {
  const plan = (commit, verifiedShas = ['new', 'confirmed', 'old']) =>
    planBeta({
      today: { year: 2026, month: 12 },
      tags: ['v1.4.0'],
      commits: [
        { sha: 'new', subject: 'fix: merged after the check' },
        { sha: 'confirmed', subject: 'docs: checked' },
        { sha: 'old', subject: 'feat: older' },
      ],
      verifiedShas,
      commit,
    });

  it('releases the confirmed commit even when a newer one is verified', () => {
    assert.deepEqual(plan('confirmed'), { release: true, tag: 'v2027.2.0-beta.1', sha: 'confirmed' });
  });

  it('refuses a commit whose Deploy did not succeed instead of falling back to another', () => {
    const result = plan('confirmed', ['new', 'old']);
    assert.equal(result.release, false);
    assert.match(result.reason, /confirmed.*Deploy が success でない/);
  });

  it('refuses a commit that is not newer than the latest tag', () => {
    const result = plan('elsewhere');
    assert.equal(result.release, false);
    assert.match(result.reason, /elsewhere.*最新のタグより新しいコミットの中に無い/);
  });
});

describe('release.mjs beta (CLI on a throwaway git repository)', () => {
  let repo;
  let git;
  let commit;
  let fixSha;
  let docsSha;
  let docsOnlySha;
  let runsDir;
  let runsCount = 0;
  /** Deploy の run の一覧を API の応答と同じ形で書き、RELEASE_DEPLOY_RUNS_FILE で渡す (gh を呼ばない)。 */
  const beta = (runs, ...args) => {
    runsCount += 1;
    const file = join(runsDir, `runs-${runsCount}.json`);
    writeFileSync(file, JSON.stringify({ workflow_runs: runs }));
    return spawnSync(process.execPath, [SCRIPT, 'beta', ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, RELEASE_DEPLOY_RUNS_FILE: file, GITHUB_REPOSITORY: '' },
    });
  };

  before(() => {
    runsDir = mkdtempSync(join(tmpdir(), 'release-beta-runs-'));
    ({ repo, git, commit } = throwawayRepo('release-beta-'));
    commit('chore: init', { 'README.md': 'repo\n' });
    git('tag', 'v1.4.0');
    fixSha = commit('fix(editor): a');
    docsSha = commit('docs: b');
    // タグから docs だけが積まれた枝 (fix / feat が無いときの見送り)
    git('checkout', '-q', '-b', 'docs-only', 'v1.4.0');
    docsOnlySha = commit('docs: only docs');
    git('checkout', '-q', 'main');
  });
  after(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  });

  it('prints tag= and sha= of the newest verified commit and exits 0', () => {
    const result = beta(
      [
        { head_sha: fixSha, conclusion: 'success' },
        { head_sha: docsSha, conclusion: null },
      ],
      '--ref',
      'HEAD',
      '--today',
      '2026-11-20'
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `tag=v2027.2.0-beta.1\nsha=${fixSha}\n`);
  });

  it('exits 3 with a reason on stderr when there is no fix / feat up to the verified commit', () => {
    const result = beta(
      [{ head_sha: docsOnlySha, conclusion: 'success' }],
      '--ref',
      'docs-only',
      '--today',
      '2026-11-20'
    );
    assert.equal(result.status, EXIT_SKIP);
    assert.equal(EXIT_SKIP, 3);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /見送り: .*fix \/ feat が無い/);
  });

  it('exits 3 when no commit since the latest tag has a successful Deploy run', () => {
    const result = beta(
      [
        { head_sha: fixSha, conclusion: 'failure' },
        { head_sha: docsSha, conclusion: 'cancelled' },
      ],
      '--ref',
      'HEAD',
      '--today',
      '2026-11-20'
    );
    assert.equal(result.status, EXIT_SKIP);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Deploy が success のものが無い/);
  });

  it('tags the commit given by an abbreviated --commit, not the newest verified one', () => {
    const runs = [fixSha, docsSha].map((head_sha) => ({ head_sha, conclusion: 'success' }));
    const args = ['--ref', 'HEAD', '--today', '2026-11-20'];
    assert.match(beta(runs, ...args).stdout, new RegExp(`sha=${docsSha}`));
    const result = beta(runs, ...args, '--commit', fixSha.slice(0, 10));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `tag=v2027.2.0-beta.1\nsha=${fixSha}\n`);
  });

  it('exits 2 when --commit does not exist', () => {
    const result = beta([], '--ref', 'HEAD', '--commit', 'f'.repeat(40));
    assert.equal(result.status, 2);
    assert.match(result.stderr, /--commit のコミットが無い/);
  });

  it('exits 2 when --today is malformed', () => {
    const result = beta([{ head_sha: fixSha, conclusion: 'success' }], '--ref', 'HEAD', '--today', '2026/11/20');
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /YYYY-MM-DD/);
  });
});

describe('release.mjs beta after v2027.2.0, in and after the maintenance period (CLI, #1106)', () => {
  let repo;
  let git;
  let commit;
  let fixSha;
  let runsDir;
  let runsFile;
  const beta = (today) =>
    spawnSync(process.execPath, [SCRIPT, 'beta', '--ref', 'HEAD', '--today', today], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, RELEASE_DEPLOY_RUNS_FILE: runsFile, GITHUB_REPOSITORY: '' },
    });

  before(() => {
    ({ repo, git, commit } = throwawayRepo('release-beta-period-'));
    commit('chore: init', { 'README.md': 'repo\n' });
    git('tag', 'v1.5.0');
    commit('feat: a');
    git('tag', 'v2027.2.0-beta.1');
    git('tag', 'v2027.2.0');
    fixSha = commit('fix: after the release');
    runsDir = mkdtempSync(join(tmpdir(), 'release-beta-period-runs-'));
    runsFile = join(runsDir, 'runs.json');
    writeFileSync(runsFile, JSON.stringify({ workflow_runs: [{ head_sha: fixSha, conclusion: 'success' }] }));
  });
  after(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(runsDir, { recursive: true, force: true });
  });

  for (const today of ['2027-02-10', '2027-02-28']) {
    it(`stays in the 2027.2 cycle and prints v2027.2.1-beta.1 on ${today}`, () => {
      const result = beta(today);
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout, `tag=v2027.2.1-beta.1\nsha=${fixSha}\n`);
    });
  }

  it('moves on to v2027.8.0-beta.1 on 2027-03-01, once the maintenance period is over', () => {
    const result = beta('2027-03-01');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `tag=v2027.8.0-beta.1\nsha=${fixSha}\n`);
  });
});

// ---------------------------------------------------------------------------
// 正式版の昇格と patch (#844 / ADR-0055 の決定 5・6)
// ---------------------------------------------------------------------------

describe('parseVersionTag', () => {
  it('reads release, patch and beta tags and rejects anything else', () => {
    assert.deepEqual(parseVersionTag('v2027.2.0-beta.40'), { a: 2027, b: 2, patch: 0, beta: 40 });
    assert.deepEqual(parseVersionTag('v1.5.10'), { a: 1, b: 5, patch: 10, beta: null });
    for (const tag of ['main', 'v1.5', 'v1.5.0-rc.1', '1.5.0', 'v1.5.0-beta.']) {
      assert.equal(parseVersionTag(tag), null, tag);
    }
  });
});

describe('planPromotion', () => {
  const ym = (year, month) => ({ year, month });

  const accepted = [
    { betaTag: 'v2027.2.0-beta.7', tags: ['v1.5.0', 'v2027.2.0-beta.7'], today: ym(2027, 2), expected: 'v2027.2.0' },
    {
      betaTag: 'v2027.2.0-beta.40',
      tags: ['v1.5.0', 'v2027.2.0-beta.40', 'v2027.8.0-beta.1'],
      today: ym(2027, 3),
      expected: 'v2027.2.0',
    },
    { betaTag: 'v2027.8.0-beta.3', tags: ['v2027.2.0', 'v2027.8.0-beta.3'], today: ym(2027, 8), expected: 'v2027.8.0' },
    { betaTag: 'v2028.2.0-beta.1', tags: ['v2027.8.0', 'v2028.2.0-beta.1'], today: ym(2028, 2), expected: 'v2028.2.0' },
    // メンテナンス期間中は、.0 の後の版も main の beta から昇格できる (#1106)
    {
      betaTag: 'v2027.2.1-beta.3',
      tags: ['v2027.2.0', 'v2027.2.1-beta.3'],
      today: ym(2027, 2),
      expected: 'v2027.2.1',
    },
    {
      betaTag: 'v2027.8.2-beta.1',
      tags: ['v2027.8.0', 'v2027.8.1', 'v2027.8.2-beta.1'],
      today: ym(2027, 8),
      expected: 'v2027.8.2',
    },
  ];
  for (const { betaTag, tags, today, expected } of accepted) {
    it(`promotes ${betaTag} to ${expected} on ${today.year}-${today.month}`, () => {
      assert.deepEqual(planPromotion({ betaTag, tags, today }), { ok: true, tag: expected });
    });
  }

  for (const betaTag of ['v2027.2.0', 'v2027.2.1', 'v1.5.0', 'main']) {
    it(`rejects ${betaTag}, which is not a beta tag`, () => {
      const plan = planPromotion({ betaTag, tags: [betaTag], today: ym(2027, 2) });
      assert.equal(plan.ok, false);
      assert.match(plan.reason, /beta 形/);
    });
  }

  it('rejects a beta tag that does not exist', () => {
    const plan = planPromotion({ betaTag: 'v2027.2.0-beta.7', tags: ['v2027.2.0-beta.6'], today: ym(2027, 2) });
    assert.equal(plan.ok, false);
    assert.match(plan.reason, /タグが無い/);
  });

  it('rejects a beta of a cycle whose release is already out', () => {
    const plan = planPromotion({
      betaTag: 'v2027.2.0-beta.7',
      tags: ['v2027.2.0-beta.7', 'v2027.2.0'],
      today: ym(2027, 2),
    });
    assert.equal(plan.ok, false);
    assert.match(plan.reason, /既に出ている/);
  });

  it('rejects a beta whose version was already released in the maintenance period', () => {
    const plan = planPromotion({
      betaTag: 'v2027.2.1-beta.2',
      tags: ['v2027.2.0', 'v2027.2.1-beta.2', 'v2027.2.1-beta.3', 'v2027.2.1'],
      today: ym(2027, 2),
    });
    assert.equal(plan.ok, false);
    assert.match(plan.reason, /v2027\.2\.1 は既に出ている/);
  });

  const notYet = [
    { betaTag: 'v2027.8.0-beta.1', today: ym(2027, 3) },
    { betaTag: 'v2027.2.0-beta.1', today: ym(2026, 11) },
    { betaTag: 'v2028.2.0-beta.1', today: ym(2027, 12) },
    { betaTag: 'v2028.2.0-beta.1', today: ym(2028, 1) },
    { betaTag: 'v2027.8.1-beta.1', today: ym(2027, 7) },
  ];
  for (const { betaTag, today } of notYet) {
    it(`rejects ${betaTag} on ${today.year}-${today.month} because the cycle's month has not come yet`, () => {
      const plan = planPromotion({ betaTag, tags: [betaTag], today });
      assert.equal(plan.ok, false);
      assert.match(plan.reason, /月がまだ来ていない/);
    });
  }

  // .0 の後の版は、そのサイクルのメンテナンス期間 (リリース月の 1 日〜月末) の外では昇格しない (#1106)。
  // 期間外の緊急修正は release/A.B の patch で出す
  const outOfPeriod = [ym(2027, 3), ym(2027, 8), ym(2028, 2)];
  for (const today of outOfPeriod) {
    it(`rejects v2027.2.1-beta.3 on ${today.year}-${today.month}, outside the maintenance period of 2027.2`, () => {
      const plan = planPromotion({ betaTag: 'v2027.2.1-beta.3', tags: ['v2027.2.0', 'v2027.2.1-beta.3'], today });
      assert.equal(plan.ok, false);
      assert.match(plan.reason, /期間外/);
      assert.match(plan.reason, /release\/2027\.2/);
    });
  }
});

describe('planPatch', () => {
  it('numbers the first patch of release/1.5 as v1.5.1', () => {
    assert.deepEqual(planPatch({ branch: 'release/1.5', tags: ['v1.4.0', 'v1.5.0'] }), {
      ok: true,
      tag: 'v1.5.1',
      base: 'v1.5.0',
    });
  });

  it('compares P as a number, so v1.5.9 is followed by v1.5.10', () => {
    const tags = ['v1.5.0', ...Array.from({ length: 9 }, (_, i) => `v1.5.${i + 1}`)].reverse();
    assert.equal(planPatch({ branch: 'release/1.5', tags }).tag, 'v1.5.10');
    assert.equal(planPatch({ branch: 'release/1.5', tags: ['v1.5.0', 'v1.5.2', 'v1.5.10'] }).tag, 'v1.5.11');
  });

  it('does not count beta tags of the same cycle', () => {
    const plan = planPatch({ branch: 'release/2027.2', tags: ['v2027.2.0', 'v2027.2.0-beta.3'] });
    assert.deepEqual(plan, { ok: true, tag: 'v2027.2.1', base: 'v2027.2.0' });
    assert.equal(planPatch({ branch: 'release/1.5', tags: ['v1.5.0', 'v1.5.3-beta.1'] }).tag, 'v1.5.1');
  });

  it('does not count patch tags of another series', () => {
    const plan = planPatch({ branch: 'release/1.5', tags: ['v1.5.0', 'v1.4.3', 'v11.5.2', 'v1.55.4'] });
    assert.equal(plan.tag, 'v1.5.1');
  });

  it('follows the last release of the cycle made on main in the maintenance period, v2027.2.2, with v2027.2.3', () => {
    const plan = planPatch({
      branch: 'release/2027.2',
      tags: ['v2027.2.0', 'v2027.2.1-beta.2', 'v2027.2.1', 'v2027.2.2-beta.1', 'v2027.2.2', 'v2027.8.0-beta.4'],
    });
    assert.deepEqual(plan, { ok: true, tag: 'v2027.2.3', base: 'v2027.2.0' });
  });

  it('rejects release/1.5 when v1.5.0 does not exist', () => {
    const plan = planPatch({ branch: 'release/1.5', tags: ['v1.4.0', 'v1.5.1'] });
    assert.equal(plan.ok, false);
    assert.match(plan.reason, /v1\.5\.0 が無い/);
  });

  for (const branch of ['main', 'release/1', 'release/1.5.0', 'feat/release/1.5']) {
    it(`rejects the branch ${branch}, which is not release/A.B`, () => {
      const plan = planPatch({ branch, tags: ['v1.5.0'] });
      assert.equal(plan.ok, false);
      assert.match(plan.reason, /release\/A\.B の形/);
    });
  }
});

describe('checkTagPlacement', () => {
  /** 与えた「祖先 → 子孫」の組だけを真と答える偽物。呼ばれた引数を記録する。 */
  const fakeAncestry = (pairs) => {
    const known = new Set(pairs.map(([ancestor, descendant]) => `${ancestor} ${descendant}`));
    const calls = [];
    const isAncestorOf = (ancestor, descendant) => {
      calls.push([ancestor, descendant]);
      return known.has(`${ancestor} ${descendant}`);
    };
    return { isAncestorOf, calls };
  };

  it('accepts a release (.0) that is an ancestor of origin/main', () => {
    const { isAncestorOf, calls } = fakeAncestry([['v2027.2.0', 'origin/main']]);
    assert.deepEqual(checkTagPlacement({ tag: 'v2027.2.0', isAncestorOf }), { ok: true });
    assert.deepEqual(calls, [['v2027.2.0', 'origin/main']]);
  });

  it('rejects a release (.0) that is not on main', () => {
    const { isAncestorOf } = fakeAncestry([['v2027.2.0', 'origin/release/2027.2']]);
    const result = checkTagPlacement({ tag: 'v2027.2.0', isAncestorOf });
    assert.equal(result.ok, false);
    assert.match(result.reason, /origin\/main の祖先ではない/);
  });

  it('accepts a patch on origin/release/2027.2 that descends from v2027.2.0', () => {
    const { isAncestorOf, calls } = fakeAncestry([
      ['v2027.2.1', 'origin/release/2027.2'],
      ['v2027.2.0', 'v2027.2.1'],
    ]);
    assert.deepEqual(checkTagPlacement({ tag: 'v2027.2.1', isAncestorOf }), { ok: true });
    assert.deepEqual(calls, [
      ['v2027.2.1', 'origin/main'],
      ['v2027.2.1', 'origin/release/2027.2'],
      ['v2027.2.0', 'v2027.2.1'],
    ]);
  });

  // メンテナンス期間中に main の beta から出した版 (#1106)。期間中は release/A.B が無くてよいので、見に行かない
  it('accepts v2027.2.1 on origin/main that descends from v2027.2.0, without looking at origin/release/2027.2', () => {
    const { isAncestorOf, calls } = fakeAncestry([
      ['v2027.2.1', 'origin/main'],
      ['v2027.2.0', 'v2027.2.1'],
    ]);
    assert.deepEqual(checkTagPlacement({ tag: 'v2027.2.1', isAncestorOf }), { ok: true });
    assert.deepEqual(calls, [
      ['v2027.2.1', 'origin/main'],
      ['v2027.2.0', 'v2027.2.1'],
    ]);
  });

  it('rejects v2027.2.1 on origin/main that does not descend from v2027.2.0', () => {
    const { isAncestorOf } = fakeAncestry([['v2027.2.1', 'origin/main']]);
    const result = checkTagPlacement({ tag: 'v2027.2.1', isAncestorOf });
    assert.equal(result.ok, false);
    assert.match(result.reason, /v2027\.2\.0 の子孫ではない/);
    assert.doesNotMatch(result.reason, /祖先でもない/);
  });

  it('rejects v2027.2.1 that descends from v2027.2.0 but is on neither origin/main nor origin/release/2027.2', () => {
    const { isAncestorOf } = fakeAncestry([['v2027.2.0', 'v2027.2.1']]);
    const result = checkTagPlacement({ tag: 'v2027.2.1', isAncestorOf });
    assert.equal(result.ok, false);
    assert.match(result.reason, /origin\/main の祖先でも origin\/release\/2027\.2 の祖先でもない/);
    assert.doesNotMatch(result.reason, /子孫ではない/);
  });

  it('accepts v1.5.1 on origin/release/1.5 that descends from v1.5.0', () => {
    const { isAncestorOf } = fakeAncestry([
      ['v1.5.1', 'origin/release/1.5'],
      ['v1.5.0', 'v1.5.1'],
    ]);
    assert.deepEqual(checkTagPlacement({ tag: 'v1.5.1', isAncestorOf }), { ok: true });
  });

  it('rejects a patch on its release branch that does not descend from the .0 release', () => {
    const { isAncestorOf } = fakeAncestry([['v2027.2.1', 'origin/release/2027.2']]);
    const result = checkTagPlacement({ tag: 'v2027.2.1', isAncestorOf });
    assert.equal(result.ok, false);
    assert.match(result.reason, /v2027\.2\.0 の子孫ではない/);
    assert.doesNotMatch(result.reason, /祖先ではない/);
  });

  for (const tag of ['v2027.2.0-beta.3', 'main', 'v1.5']) {
    it(`rejects ${tag} as outside production wherever it is`, () => {
      const everywhere = () => true;
      const result = checkTagPlacement({ tag, isAncestorOf: everywhere });
      assert.equal(result.ok, false);
      assert.match(result.reason, /production の対象外/);
    });
  }
});

describe('release.mjs promote (CLI on a throwaway git repository)', () => {
  let repo;
  let git;
  let commit;
  let betaSha;
  const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo, encoding: 'utf8' });

  before(() => {
    ({ repo, git, commit } = throwawayRepo('release-promote-'));
    commit('chore: init', { 'README.md': 'repo\n' });
    git('tag', 'v1.5.0');
    commit('fix: a', { 'changelog.d/fragment-a.fix.md': 'Fragment A body.\n' });
    git('tag', 'v2027.2.0-beta.1');
    betaSha = commit('feat: b', { 'changelog.d/fragment-b.feature.md': 'Fragment B body.\n' });
    git('tag', 'v2027.2.0-beta.2');
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  it('prints the release tag, the beta commit and the previous release, skipping intermediate betas', () => {
    const result = run('promote', '--beta', 'v2027.2.0-beta.2', '--today', '2027-02-10');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `tag=v2027.2.0\nsha=${betaSha}\nsince=v1.5.0\n`);
  });

  it('builds release notes from every fragment since the previous release, across beta tags', () => {
    const result = run('notes', '--since', 'v1.5.0', '--to', betaSha);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Fragment A body\./);
    assert.match(result.stdout, /Fragment B body\./);
  });

  it('exits 2 with a reason when the cycle month has not come yet', () => {
    const result = run('promote', '--beta', 'v2027.2.0-beta.2', '--today', '2026-11-20');
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /月がまだ来ていない/);
  });

  it('exits 2 when the beta tag does not exist', () => {
    const result = run('promote', '--beta', 'v2027.2.0-beta.9', '--today', '2027-02-10');
    assert.equal(result.status, 2);
    assert.match(result.stderr, /タグが無い/);
  });
});

describe('release.mjs promote of v2027.2.1-beta.N, in and after the maintenance period (CLI, #1106)', () => {
  let repo;
  let git;
  let commit;
  let betaSha;
  const promote = (today) =>
    spawnSync(process.execPath, [SCRIPT, 'promote', '--beta', 'v2027.2.1-beta.1', '--today', today], {
      cwd: repo,
      encoding: 'utf8',
    });

  before(() => {
    ({ repo, git, commit } = throwawayRepo('release-promote-period-'));
    commit('chore: init', { 'README.md': 'repo\n' });
    git('tag', 'v1.5.0');
    commit('feat: a');
    git('tag', 'v2027.2.0-beta.1');
    git('tag', 'v2027.2.0');
    betaSha = commit('fix: c', { 'changelog.d/fragment-c.fix.md': 'Fragment C body.\n' });
    git('tag', 'v2027.2.1-beta.1');
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  it('promotes it to v2027.2.1 on 2027-02-28, with v2027.2.0 as the previous release', () => {
    const result = promote('2027-02-28');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `tag=v2027.2.1\nsha=${betaSha}\nsince=v2027.2.0\n`);
  });

  it('exits 2 on 2027-03-01, outside the maintenance period', () => {
    const result = promote('2027-03-01');
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /期間外/);
  });
});

describe('release.mjs patch (CLI on a throwaway git repository)', () => {
  let repo;
  let git;
  let commit;
  let tipSha;
  const patch = (...args) => spawnSync(process.execPath, [SCRIPT, 'patch', ...args], { cwd: repo, encoding: 'utf8' });

  before(() => {
    ({ repo, git, commit } = throwawayRepo('release-patch-'));
    commit('chore: init', { 'README.md': 'repo\n' });
    git('branch', 'before-release');
    commit('feat: released');
    git('tag', 'v1.5.0');
    commit('feat: main only');
    git('branch', 'stale-1.5', 'v1.5.0');
    git('checkout', '-q', '-b', 'release/1.5', 'v1.5.0');
    tipSha = commit('fix: backport');
    git('checkout', '-q', 'main');
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  it('prints the next patch tag and the tip of the release branch', () => {
    const result = patch('--branch', 'release/1.5', '--ref', 'release/1.5');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `tag=v1.5.1\nsha=${tipSha}\n`);
  });

  it('exits 2 when no commit was added on top of v1.5.0', () => {
    const result = patch('--branch', 'release/1.5', '--ref', 'stale-1.5');
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /既に v1\.5\.0 が付いている/);
  });

  it('exits 2 when the tip does not descend from v1.5.0', () => {
    const result = patch('--branch', 'release/1.5', '--ref', 'before-release');
    assert.equal(result.status, 2);
    assert.match(result.stderr, /v1\.5\.0 の子孫ではない/);
  });

  it('exits 2 when the base release v1.6.0 does not exist', () => {
    const result = patch('--branch', 'release/1.6', '--ref', 'release/1.5');
    assert.equal(result.status, 2);
    assert.match(result.stderr, /v1\.6\.0 が無い/);
  });
});

describe('release.mjs patch from release/2027.2 cut from v2027.2.2, the last release of the maintenance period (CLI, #1106)', () => {
  let repo;
  let git;
  let commit;
  let tipSha;
  const patch = (...args) => spawnSync(process.execPath, [SCRIPT, 'patch', ...args], { cwd: repo, encoding: 'utf8' });

  before(() => {
    ({ repo, git, commit } = throwawayRepo('release-patch-period-'));
    commit('chore: init', { 'README.md': 'repo\n' });
    // 2 月中に main の beta から 3 回出した (v2027.2.0 → v2027.2.1 → v2027.2.2)
    for (const patchNumber of [0, 1, 2]) {
      commit(`feat: release ${patchNumber}`);
      git('tag', `v2027.2.${patchNumber}-beta.1`);
      git('tag', `v2027.2.${patchNumber}`);
    }
    commit('feat: after the maintenance period');
    git('tag', 'v2027.8.0-beta.1');
    // 期間外の緊急修正: そのサイクルの最後の版 v2027.2.2 から release/2027.2 を切り、fix を cherry-pick する
    git('checkout', '-q', '-b', 'release/2027.2', 'v2027.2.2');
    tipSha = commit('fix: backport');
    git('checkout', '-q', 'main');
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  it('prints v2027.2.3 and the tip of release/2027.2', () => {
    const result = patch('--branch', 'release/2027.2', '--ref', 'release/2027.2');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, `tag=v2027.2.3\nsha=${tipSha}\n`);
  });
});

describe('release.mjs verify-tag (CLI on a throwaway git repository with origin/* refs)', () => {
  let repo;
  let git;
  let commit;
  const verify = (tag) => spawnSync(process.execPath, [SCRIPT, 'verify-tag', tag], { cwd: repo, encoding: 'utf8' });

  before(() => {
    ({ repo, git, commit } = throwawayRepo('release-verify-'));
    commit('chore: init', { 'README.md': 'repo\n' });
    git('tag', 'v1.5.0');
    git('tag', 'v1.7.0');
    // v2027.2.0 より前の main のコミット (main の祖先だが v2027.2.0 の子孫ではない)
    git('tag', 'v2027.2.5');
    git('checkout', '-q', '-b', 'release/1.5', 'v1.5.0');
    commit('fix: backport');
    git('tag', 'v1.5.1');
    git('checkout', '-q', 'main');
    commit('feat: a');
    git('tag', 'v2027.2.0');
    // 2027 年 2 月のメンテナンス期間中に main の beta から出した版 (#1106)
    commit('feat: b');
    git('tag', 'v2027.2.1');
    git('tag', 'v2027.2.0-beta.3');
    // 期間外の緊急修正 (release/2027.2 はそのサイクルの最後の版 v2027.2.1 から切る)
    git('checkout', '-q', '-b', 'release/2027.2', 'v2027.2.1');
    commit('fix: backport 2027.2');
    git('tag', 'v2027.2.2');
    // main にも release/2027.2 にも入っていない枝
    git('checkout', '-q', '-b', 'unmerged', 'v2027.2.1');
    commit('feat: unmerged');
    git('tag', 'v2027.2.3');
    git('tag', 'v1.7.1');
    // 2027 年 8 月のメンテナンス期間中に main から出した版。release/2027.8 はまだ無い
    git('checkout', '-q', 'main');
    commit('feat: c');
    git('tag', 'v2027.8.0');
    commit('feat: d');
    git('tag', 'v2027.8.1');
    // deploy.yml が fetch するリモート追跡の参照を、手元のブランチから作る
    git('update-ref', 'refs/remotes/origin/main', 'main');
    git('update-ref', 'refs/remotes/origin/release/1.5', 'release/1.5');
    git('update-ref', 'refs/remotes/origin/release/2027.2', 'release/2027.2');
  });
  after(() => rmSync(repo, { recursive: true, force: true }));

  for (const tag of ['v1.5.0', 'v1.5.1', 'v2027.2.0', 'v2027.2.1', 'v2027.2.2', 'v2027.8.0']) {
    it(`exits 0 for ${tag}, which is in place`, () => {
      const result = verify(tag);
      assert.equal(result.status, 0, result.stderr);
    });
  }

  it('exits 0 for v2027.8.1, which is on main and descends from v2027.8.0, while release/2027.8 does not exist', () => {
    const result = verify('v2027.8.1');
    assert.equal(result.status, 0, result.stderr);
  });

  it('exits 1 for v2027.2.5, which is on main but does not descend from v2027.2.0', () => {
    const result = verify('v2027.2.5');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /v2027\.2\.0 の子孫ではない/);
  });

  it('exits 1 for v2027.2.3, which is on neither main nor release/2027.2', () => {
    const result = verify('v2027.2.3');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /origin\/main の祖先でも origin\/release\/2027\.2 の祖先でもない/);
  });

  it('exits 1 naming the unresolved ref when the tag is off main and its release branch is not fetched', () => {
    const result = verify('v1.7.1');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /origin\/release\/1\.7 が解決できない/);
  });

  it('exits 1 when the tag itself does not exist', () => {
    const result = verify('v1.8.0');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /v1\.8\.0 が解決できない/);
  });

  for (const tag of ['v2027.2.0-beta.3', 'main']) {
    it(`exits 1 for ${tag}, which is outside production`, () => {
      const result = verify(tag);
      assert.equal(result.status, 1);
      assert.match(result.stderr, /production の対象外/);
    });
  }
});

// ---------------------------------------------------------------------------
// ワークフローの条件の固定 (YAML の依存を足さないため、行で job の範囲を切り出して読む)
// ---------------------------------------------------------------------------

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readWorkflow = (name) => readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8');

/**
 * `header` に一致する行の下の、インデントが `indent` より深い行 (空行とコメントは素通し)。
 * header が無ければ throw。
 */
function section(lines, header, indent) {
  const start = lines.findIndex((line) => header.test(line));
  if (start < 0) throw new Error(`${header} not found`);
  const body = [];
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed !== '' && !trimmed.startsWith('#') && line.length - line.trimStart().length <= indent) break;
    body.push(line);
  }
  return body;
}

/** job の範囲の行。 */
const jobLines = (workflowText, job) => section(workflowText.split('\n'), new RegExp(`^ {2}${job}:\\s*$`), 2);

/** job の直下のキーの値。`>-` などの複数行の値は、続く深い行を空白でつないで返す。無ければ null。 */
function jobValue(workflowText, job, key) {
  const lines = jobLines(workflowText, job);
  const start = lines.findIndex((line) => new RegExp(`^ {4}${key}:`).test(line));
  if (start < 0) return null;
  const value = lines[start].replace(new RegExp(`^ {4}${key}:\\s*`), '');
  if (!/^[>|]/.test(value)) return value;
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && line.length - line.trimStart().length <= 4) break;
    body.push(line.trim());
  }
  return body.join(' ').trim();
}

/** job の直下の `if:` の値。job か `if:` が無ければ throw。 */
function jobIf(workflowText, job) {
  const condition = jobValue(workflowText, job, 'if');
  if (condition === null) throw new Error(`if: not found directly under job ${job}`);
  return condition;
}

/** job の直下の `needs: [a, b]` の名前。無ければ []。 */
function jobNeeds(workflowText, job) {
  const value = jobValue(workflowText, job, 'needs') ?? '';
  return value
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

/** 再利用ワークフローを呼ぶ job の `with:` の値 (`key: value` の組)。 */
function jobWith(workflowText, job) {
  const lines = jobLines(workflowText, job);
  const start = lines.findIndex((line) => /^ {4}with:\s*$/.test(line));
  if (start < 0) return {};
  const entries = {};
  for (const line of lines.slice(start + 1)) {
    const match = /^ {6}([\w-]+):\s*(.*)$/.exec(line);
    if (!match) break;
    entries[match[1]] = match[2];
  }
  return entries;
}

/** ワークフローの jobs の名前。 */
const jobNames = (workflowText) =>
  section(workflowText.split('\n'), /^jobs:\s*$/, 0)
    .map((line) => /^ {2}([\w-]+):\s*$/.exec(line)?.[1])
    .filter(Boolean);

/** job の step ごとに、`if:` の値 (無ければ null) とコメントを除いた本文。 */
function jobSteps(workflowText, job) {
  const steps = [];
  for (const line of jobLines(workflowText, job)) {
    if (/^ {6}- /.test(line)) steps.push({ if: null, text: [] });
    const step = steps.at(-1);
    if (!step || line.trim().startsWith('#')) continue;
    const match = /^ {8}if:\s*(.+)$/.exec(line);
    if (match) step.if = match[1];
    step.text.push(line);
  }
  return steps.map((step) => ({ if: step.if, text: step.text.join('\n') }));
}

/** `on:` の下の、あるトリガの範囲の行。 */
const triggerLines = (workflowText, trigger) =>
  section(section(workflowText.split('\n'), /^on:\s*$/, 0), new RegExp(`^ {2}${trigger}:`), 2);

/**
 * GitHub Actions の式 (`if:` の値か `${{ }}` の中身) を評価する。ワークフローが使っている分だけを持つ:
 * 文字列・`!`・`==`・`!=`・`&&`・`||` と、contains・startsWith・format・cancelled。`&&` と `||` は GitHub と同じく
 * 値そのものを返し、無いコンテキストは空文字になる。知らない関数は throw する (黙って真偽を決めない)。
 * 文字列の比較は GitHub と同じく大文字と小文字を区別しない。
 */
function evaluateExpression(expression, context) {
  const tokens = expression.match(/'(?:[^']|'')*'|&&|\|\||==|!=|[!(),]|[\w.-]+/g) ?? [];
  let at = 0;
  const peek = () => tokens[at];
  const expect = (token) => {
    if (tokens[at++] !== token) throw new Error(`式を読めない (${token} が無い): ${expression}`);
  };
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  const functions = {
    contains: (text, part) => String(text).toLowerCase().includes(String(part).toLowerCase()),
    startsWith: (text, prefix) => String(text).toLowerCase().startsWith(String(prefix).toLowerCase()),
    format: (template, ...args) => template.replace(/\{(\d+)\}/g, (_, index) => String(args[index])),
    cancelled: () => false,
  };
  const primary = () => {
    const token = tokens[at++];
    if (token === undefined) throw new Error(`式が途中で終わっている: ${expression}`);
    if (token === '!') return !primary();
    if (token === '(') {
      const value = or();
      expect(')');
      return value;
    }
    if (token.startsWith("'")) return token.slice(1, -1).replaceAll("''", "'");
    if (peek() === '(') {
      at += 1;
      const args = [];
      while (peek() !== ')') {
        args.push(or());
        if (peek() === ',') at += 1;
      }
      expect(')');
      if (!Object.hasOwn(functions, token)) throw new Error(`知らない関数 ${token}: ${expression}`);
      return functions[token](...args);
    }
    if (/^\d+$/.test(token)) return Number(token);
    return token.split('.').reduce((value, key) => value?.[key], context) ?? '';
  };
  const comparison = () => {
    const left = primary();
    if (peek() !== '==' && peek() !== '!=') return left;
    const equal = tokens[at++] === '==';
    return same(left, primary()) === equal;
  };
  const and = () => {
    let value = comparison();
    while (peek() === '&&') {
      at += 1;
      const right = comparison();
      value = value ? right : value;
    }
    return value;
  };
  const or = () => {
    let value = and();
    while (peek() === '||') {
      at += 1;
      const right = and();
      value = value || right;
    }
    return value;
  };
  const value = or();
  if (at !== tokens.length) throw new Error(`式の残りを読めない (${tokens.slice(at).join(' ')}): ${expression}`);
  return value;
}

/** 文字列の中の `${{ 式 }}` を評価した値に置き換える */
const expandExpressions = (text, context) =>
  text.replace(/\$\{\{\s*(.+?)\s*\}\}/g, (_, expression) => String(evaluateExpression(expression, context)));

describe('deploy.yml publishes each app to the one environment that the ref names, by workflow_dispatch on the tag ref for beta and production', () => {
  const deploy = readWorkflow('deploy.yml');

  it('does not trigger on tag pushes', () => {
    const on = section(deploy.split('\n'), /^on:\s*$/, 0);
    assert.ok(!on.some((line) => /^\s+tags:/.test(line)), on.join('\n'));
  });

  it('can be started by workflow_dispatch', () => {
    assert.doesNotThrow(() => triggerLines(deploy, 'workflow_dispatch'));
  });

  for (const trigger of ['push', 'pull_request']) {
    it(`runs on ${trigger} for main and release/**`, () => {
      const branches = triggerLines(deploy, trigger).find((line) => /^\s+branches:/.test(line)) ?? '';
      assert.match(branches, /\bmain\b/);
      assert.ok(branches.includes("'release/**'"), branches);
    });
  }

  /** publish-app.yml を呼ぶ job の名前・アプリ・環境 */
  const publishJobs = jobNames(deploy)
    .filter((job) =>
      jobLines(deploy, job).some((line) => /^ {4}uses: \.\/\.github\/workflows\/publish-app\.yml\s*$/.test(line))
    )
    .map((job) => ({ job, ...jobWith(deploy, job) }));
  const productionJobs = publishJobs.filter((p) => p.environment === 'production');
  const stagingJobs = publishJobs.filter((p) => p.environment === 'staging');
  const devJobs = publishJobs.filter((p) => p.environment === 'dev');
  const betaJobs = publishJobs.filter((p) => p.environment === 'beta');

  it('publishes each of editor, verify, author and workers to production in its own publish-app.yml job', () => {
    assert.deepEqual(productionJobs.map((p) => [p.job, p.app]).sort(), [
      ['publish-production-author', 'author'],
      ['publish-production-editor', 'editor'],
      ['publish-production-verify', 'verify'],
      ['publish-production-workers', 'workers'],
    ]);
    assert.equal(
      publishJobs.length,
      productionJobs.length + stagingJobs.length + devJobs.length + betaJobs.length,
      JSON.stringify(publishJobs)
    );
  });

  /**
   * そのイベントと ref で、前段 (test・check・e2e・各 gate) がすべて成功し、すべてのアプリを選んだときに走る公開の job。
   * gate が走らなかったときの needs は skipped になるが、それは `needs` の見張りの役目なので、ここでは `if:` だけを見る
   * (= gate が無くても ref だけで止まることを確かめる)。
   */
  const publishedEnvironments = (eventName, ref) => {
    const gates = ['test', 'check', 'e2e', 'nightly-gate', 'release-gate', ...publishJobs.map((p) => p.job)];
    const context = {
      github: { event_name: eventName, ref, ref_name: ref.replace(/^refs\/(heads|tags)\//, '') },
      needs: {
        ...Object.fromEntries(gates.map((job) => [job, { result: 'success' }])),
        'select-apps': { result: 'success', outputs: { apps: ',editor,verify,author,workers,' } },
      },
    };
    return publishJobs.filter(({ job }) => evaluateExpression(jobIf(deploy, job), context)).map(({ job }) => job);
  };
  const allAppsOf = (environment) =>
    ['author', 'editor', 'verify', 'workers'].map((app) => `publish-${environment}-${app}`);
  /** main の公開先。dev の全アプリと、staging の Pages のアプリ (Worker は 1 つで、dev の job が出す。#1532) */
  const mainJobs = [...allAppsOf('dev'), ...['author', 'editor', 'verify'].map((app) => `publish-staging-${app}`)];

  for (const { eventName, ref, environment } of [
    { eventName: 'workflow_dispatch', ref: 'refs/tags/v2027.2.0-beta.3', environment: 'beta' },
    { eventName: 'workflow_dispatch', ref: 'refs/tags/v2027.2.1-beta.12', environment: 'beta' },
    { eventName: 'workflow_dispatch', ref: 'refs/tags/v2027.2.0', environment: 'production' },
    { eventName: 'workflow_dispatch', ref: 'refs/tags/v2027.2.3', environment: 'production' },
  ]) {
    it(`publishes every app to ${environment} and to no other environment for ${eventName} on ${ref}`, () => {
      assert.deepEqual(publishedEnvironments(eventName, ref).sort(), allAppsOf(environment));
    });
  }

  for (const eventName of ['push', 'workflow_dispatch']) {
    it(`publishes every app to dev, the Pages apps to staging, and nothing else for ${eventName} on main`, () => {
      assert.deepEqual(publishedEnvironments(eventName, 'refs/heads/main').sort(), mainJobs);
    });
  }

  it('publishes to dev and staging from separate jobs that name their own app', () => {
    for (const { job, app, environment } of [...devJobs, ...stagingJobs]) {
      assert.equal(job, `publish-${environment}-${app}`);
    }
  });

  it('opens the dev deployments of the same run in the browser after publishing them', () => {
    const needs = ['publish-dev-editor', 'publish-dev-verify', 'publish-dev-author'];
    assert.deepEqual(jobNeeds(deploy, 'e2e-dev').sort(), [...needs].sort());
    const text = jobLines(deploy, 'e2e-dev').join('\n');
    for (const job of needs) assert.ok(text.includes(`needs.${job}.outputs.pages-deployment-label`), job);
  });

  for (const { eventName, ref } of [
    { eventName: 'push', ref: 'refs/tags/v2027.2.0-beta.3' },
    { eventName: 'push', ref: 'refs/tags/v2027.2.0' },
    { eventName: 'workflow_dispatch', ref: 'refs/tags/v2027.2.0-rc.1' },
    { eventName: 'workflow_dispatch', ref: 'refs/heads/v2027.2.0-beta.3' },
    { eventName: 'workflow_dispatch', ref: 'refs/heads/release/2027.2' },
    { eventName: 'push', ref: 'refs/heads/release/2027.2' },
    { eventName: 'pull_request', ref: 'refs/pull/1/merge' },
  ]) {
    it(`publishes nothing for ${eventName} on ${ref}`, () => {
      assert.deepEqual(publishedEnvironments(eventName, ref), []);
    });
  }

  it('publishes each of editor, verify, author and workers to beta in its own publish-app.yml job', () => {
    assert.deepEqual(betaJobs.map((p) => [p.job, p.app]).sort(), [
      ['publish-beta-author', 'author'],
      ['publish-beta-editor', 'editor'],
      ['publish-beta-verify', 'verify'],
      ['publish-beta-workers', 'workers'],
    ]);
  });

  for (const app of ['workers', 'editor', 'verify', 'author']) {
    it(`makes publish-beta-${app} wait for test, check and e2e to succeed`, () => {
      const job = `publish-beta-${app}`;
      const condition = jobIf(deploy, job);
      for (const gate of ['test', 'check', 'e2e', 'select-apps']) {
        assert.ok(jobNeeds(deploy, job).includes(gate), `${job} の needs に ${gate} が無い`);
      }
      if (condition.includes('!cancelled()')) {
        for (const gate of ['test', 'check', 'e2e']) {
          assert.ok(condition.includes(`needs.${gate}.result == 'success'`), `${job}: ${gate} の成功を要求していない`);
        }
      }
    });
  }

  it('validates the Worker config of every environment with a dry run before any publish', () => {
    const dryRuns = jobSteps(deploy, 'check')
      .map((step) => /npm run (deploy:\w+) -w @typedcode\/workers -- --dry-run/.exec(step.text)?.[1])
      .filter(Boolean);
    assert.deepEqual(dryRuns.sort(), ['deploy:beta', 'deploy:production', 'deploy:staging']);
  });

  for (const job of ['nightly-gate', 'release-gate', ...productionJobs.map((p) => p.job)]) {
    it(`runs ${job} only for workflow_dispatch on v* tags without "-"`, () => {
      const condition = jobIf(deploy, job);
      assert.ok(condition.includes("github.event_name == 'workflow_dispatch'"), condition);
      assert.ok(condition.includes("startsWith(github.ref, 'refs/tags/v')"), condition);
      assert.ok(condition.includes("!contains(github.ref_name, '-')"), condition);
      assert.ok(!condition.includes("'push'"), condition);
      assert.ok(!condition.includes('always()'), condition);
    });
  }

  for (const { job } of productionJobs) {
    it(`makes ${job} wait for test, check, e2e, nightly-gate and release-gate`, () => {
      const needs = jobNeeds(deploy, job);
      for (const gate of ['test', 'check', 'e2e', 'nightly-gate', 'release-gate']) {
        assert.ok(needs.includes(gate), `${job} の needs に ${gate} が無い: ${needs.join(', ')}`);
      }
      // skipped の needs を許すために !cancelled() で書いた条件は、前段の成功を自分で要求する
      const condition = jobIf(deploy, job);
      if (condition.includes('!cancelled()')) {
        for (const gate of ['test', 'check', 'e2e', 'nightly-gate', 'release-gate']) {
          assert.ok(condition.includes(`needs.${gate}.result == 'success'`), `${job}: ${gate} の成功を要求していない`);
        }
      }
    });
  }

  for (const { job } of [...stagingJobs, ...devJobs]) {
    it(`runs ${job} only on the main ref`, () => {
      const condition = jobIf(deploy, job);
      assert.ok(condition.includes("github.ref == 'refs/heads/main'"), condition);
      assert.ok(!condition.includes('refs/tags/'), condition);
    });
  }

  for (const environment of ['dev', 'beta', 'production']) {
    it(`publishes the editor to ${environment} after the workers, also when the workers are not selected`, () => {
      const job = `publish-${environment}-editor`;
      assert.ok(jobNeeds(deploy, job).includes(`publish-${environment}-workers`), job);
      assert.ok(jobIf(deploy, job).includes(`needs.publish-${environment}-workers.result == 'skipped'`), job);
    });
  }

  it('publishes the editor to staging after the dev Worker that it also calls', () => {
    assert.ok(jobNeeds(deploy, 'publish-staging-editor').includes('publish-dev-workers'));
    assert.ok(jobIf(deploy, 'publish-staging-editor').includes("needs.publish-dev-workers.result == 'skipped'"));
  });

  it('deploys PR previews with the token of the dev environment, without recording a dev deployment', () => {
    const job = jobLines(readWorkflow('deploy-preview.yml'), 'deploy-preview').join('\n');
    assert.match(job, /^ {4}environment:\n {6}name: dev\n {6}deployment: false$/m);
  });

  it('verifies the tag placement with release.mjs verify-tag in release-gate, which has no environment to approve', () => {
    const steps = jobSteps(deploy, 'release-gate');
    assert.ok(
      steps.some((step) => step.text.includes('node scripts/release.mjs verify-tag')),
      'release-gate does not call release.mjs verify-tag'
    );
    assert.equal(jobValue(deploy, 'release-gate', 'environment'), null);
  });

  it('runs the publish job of publish-app.yml in the environment that the caller names', () => {
    const publishApp = readWorkflow('publish-app.yml');
    const environment = section(jobLines(publishApp, 'publish'), /^ {4}environment:\s*$/, 4);
    assert.ok(
      environment.some((line) => /^ {6}name: \$\{\{ inputs\.environment \}\}\s*$/.test(line)),
      environment.join('\n')
    );
  });
});

describe('publish-app.yml gives every environment its own values', () => {
  const publishApp = readWorkflow('publish-app.yml');
  const publishSteps = jobSteps(publishApp, 'publish');
  /** 開発版の 2 つの alias (#1532)。同じ Worker を使うので、Worker の検査は両方の editor の origin を見る */
  const developmentPages = (name) => ({
    url: `https://${name}.typedcode.pages.dev`,
    branch: name,
    VERIFY_ORIGIN: `https://${name}.verify-project.pages.dev`,
    AUTHOR_ORIGIN: `https://${name}.author-project.pages.dev`,
    CHECK_ORIGINS: 'https://dev.typedcode.pages.dev,https://staging.typedcode.pages.dev',
    CHECK_DENIED_ORIGINS: '',
    build: 'Build (staging API)',
    retention: '30',
  });
  const EXPECTED = {
    dev: developmentPages('dev'),
    staging: developmentPages('staging'),
    beta: {
      url: 'https://beta.typedcode.dev',
      branch: 'beta',
      VERIFY_ORIGIN: 'https://verify-beta.typedcode.dev',
      AUTHOR_ORIGIN: 'https://author-beta.typedcode.dev',
      CHECK_ORIGINS: 'https://beta.typedcode.dev',
      CHECK_DENIED_ORIGINS:
        'https://dev.typedcode.pages.dev,https://staging.typedcode.pages.dev,https://typedcode.dev,https://typedcode.pages.dev',
      build: 'Build (beta API)',
      retention: '30',
    },
    production: {
      url: 'https://typedcode.dev',
      branch: 'main',
      VERIFY_ORIGIN: 'https://verify.typedcode.dev',
      AUTHOR_ORIGIN: 'https://author.typedcode.dev',
      CHECK_ORIGINS: 'https://typedcode.dev,https://typedcode.pages.dev',
      CHECK_DENIED_ORIGINS: '',
      build: 'Build (production API)',
      retention: '90',
    },
  };
  const contextFor = (environment, app) => ({
    inputs: { app, environment },
    vars: { CLOUDFLARE_VERIFY_PROJECT_NAME: 'verify-project', CLOUDFLARE_AUTHOR_PROJECT_NAME: 'author-project' },
    secrets: { CLOUDFLARE_PROJECT_NAME: 'editor-project' },
  });
  /** `<key>: <値>` の行の値を、その環境とアプリで評価したもの (同じキーの行はすべて) */
  const values = (key, environment, app = 'editor') =>
    publishApp
      .split('\n')
      .map((line) => new RegExp(`^ +${key}: (.*)$`).exec(line)?.[1])
      .filter((value) => value !== undefined)
      .map((value) => expandExpressions(value, contextFor(environment, app)));

  for (const [environment, expected] of Object.entries(EXPECTED)) {
    it(`uses the ${environment} URL, Pages branch, check origins and retention for ${environment}`, () => {
      const pages = values('command', environment).find((command) => command.startsWith('pages deploy'));
      assert.deepEqual(
        {
          url: values('url', environment),
          branch: /--branch=(\S+)/.exec(pages)?.[1],
          VERIFY_ORIGIN: values('VERIFY_ORIGIN', environment),
          AUTHOR_ORIGIN: values('AUTHOR_ORIGIN', environment),
          CHECK_ORIGINS: values('CHECK_ORIGINS', environment, 'workers'),
          CHECK_DENIED_ORIGINS: values('CHECK_DENIED_ORIGINS', environment, 'workers'),
          retention: [...new Set(values('retention-days', environment))],
        },
        {
          url: [expected.url],
          branch: expected.branch,
          VERIFY_ORIGIN: [expected.VERIFY_ORIGIN],
          AUTHOR_ORIGIN: [expected.AUTHOR_ORIGIN],
          CHECK_ORIGINS: [expected.CHECK_ORIGINS],
          CHECK_DENIED_ORIGINS: [expected.CHECK_DENIED_ORIGINS],
          retention: [expected.retention],
        }
      );
    });

    it(`builds for ${environment} in the ${expected.build} step only`, () => {
      const builds = publishSteps
        .filter((step) => /^ {6}- name: Build \(/.test(step.text))
        .filter((step) => evaluateExpression(step.if, contextFor(environment, 'editor')))
        .map((step) => /- name: (.+)/.exec(step.text)[1]);
      assert.deepEqual(builds, [expected.build]);
    });

    it(`accepts ${environment} as an environment`, () => {
      const guard = publishSteps.find((step) => step.text.includes('case "$TARGET_ENV" in'));
      const accepted = /case "\$TARGET_ENV" in\s+([\w|]+)\)/.exec(guard.text)[1].split('|');
      assert.ok(accepted.includes(environment), accepted.join(', '));
    });
  }

  for (const environment of ['dev', 'staging']) {
    it(`points the ${environment} build at the ${environment} origins of the other apps`, () => {
      const { text } = publishSteps.find((step) => step.text.includes('- name: Build (staging API)'));
      const origins = [...text.matchAll(/^ +(VITE_\w+_URL): (https:.*)$/gm)].map(([, key, value]) => [
        key,
        expandExpressions(value, contextFor(environment, 'editor')),
      ]);
      assert.deepEqual(Object.fromEntries(origins), {
        VITE_VERIFY_URL: `https://${environment}.verify-project.pages.dev`,
        VITE_EDITOR_URL: `https://${environment}.typedcode.pages.dev`,
        VITE_AUTHOR_URL: `https://${environment}.author-project.pages.dev`,
      });
    });
  }

  it('deploys the dev Worker from wrangler.staging.toml, and the others from the config of their own name (#1532)', () => {
    const configOf = (environment) =>
      /--config (\S+)/.exec(values('command', environment, 'workers').find((c) => c.startsWith('deploy ')))?.[1];
    assert.deepEqual(['dev', 'beta', 'production'].map(configOf), [
      'wrangler.staging.toml',
      'wrangler.beta.toml',
      'wrangler.production.toml',
    ]);
  });

  it('refuses to publish the workers to staging, which shares the Worker of dev', () => {
    const { text } = publishSteps.find((step) => step.text.includes('case "$TARGET_ENV" in'));
    const script = text
      .split('run: |\n')[1]
      .split('\n')
      .map((line) => line.slice(10))
      .join('\n');
    const statusOf = (APP, TARGET_ENV) =>
      spawnSync('bash', ['-c', script], { env: { ...process.env, APP, TARGET_ENV } }).status;
    assert.equal(statusOf('workers', 'staging'), 1);
    assert.equal(statusOf('workers', 'dev'), 0);
    assert.equal(statusOf('editor', 'staging'), 0);
  });

  it('points the beta build at the beta origins and names the beta tag as its version', () => {
    const { text } = publishSteps.find((step) => step.text.includes('- name: Build (beta API)'));
    for (const line of [
      'VITE_VERIFY_URL: https://verify-beta.typedcode.dev',
      'VITE_EDITOR_URL: https://beta.typedcode.dev',
      'VITE_AUTHOR_URL: https://author-beta.typedcode.dev',
      'TYPEDCODE_VERSION: ${{ github.ref_name }}',
    ]) {
      assert.ok(text.includes(line), `${line} が無い:\n${text}`);
    }
  });
});

describe('release.yml creates beta prereleases, promotes and patches, one run at a time', () => {
  const release = readWorkflow('release.yml');

  it('passes --prerelease and --latest=false to gh release create in the beta job', () => {
    const creates = jobSteps(release, 'beta').filter((step) => step.text.includes('gh release create'));
    assert.ok(creates.length > 0, 'no gh release create in the beta job');
    for (const { text } of creates) {
      assert.ok(text.includes('--prerelease'), text);
      assert.ok(text.includes('--latest=false'), text);
    }
  });

  // #1528: beta は人が起こしたときだけ出し、確認したコミットにだけ打つ
  it('never runs on a schedule', () => {
    assert.doesNotMatch(release, /^\s*schedule:/m);
    assert.ok(jobIf(release, 'beta').includes("inputs.action == 'beta'"));
  });

  for (const { name, commit, dryRun, status, args } of [
    {
      name: 'passes the confirmed commit on',
      commit: 'abc123',
      dryRun: 'false',
      status: 0,
      args: 'beta --commit abc123',
    },
    { name: 'refuses to release without a commit', commit: '', dryRun: 'false', status: 1, args: null },
    { name: 'lets a dry run choose the candidate', commit: '', dryRun: 'true', status: 0, args: 'beta' },
  ]) {
    it(`${name} in the step that decides the beta version`, () => {
      const { text } = jobSteps(release, 'beta').find((step) => step.text.includes('release.mjs beta'));
      const script = text.slice(text.indexOf('run: |') + 'run: |'.length).replace(/^ {10}/gm, '');
      const dir = mkdtempSync(join(tmpdir(), 'release-beta-step-'));
      try {
        // node を、渡された引数を書き残すだけのものに差し替える
        writeFileSync(join(dir, 'node'), '#!/bin/sh\nshift\necho "$*" > "$RUNNER_TEMP/args"\necho tag=t\n', {
          mode: 0o755,
        });
        const result = spawnSync('bash', ['-c', script], {
          encoding: 'utf8',
          env: {
            PATH: `${dir}:${process.env.PATH}`,
            RUNNER_TEMP: dir,
            GITHUB_OUTPUT: join(dir, 'output'),
            COMMIT: commit,
            DRY_RUN: dryRun,
          },
        });
        assert.equal(result.status, status, result.stderr);
        const passed = existsSync(join(dir, 'args')) ? readFileSync(join(dir, 'args'), 'utf8').trim() : null;
        assert.equal(passed, args);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  it('marks the promoted release as Latest and not as a prerelease', () => {
    const creates = jobSteps(release, 'promote').filter((step) => step.text.includes('gh release create'));
    assert.equal(creates.length, 1);
    assert.match(creates[0].text, /--latest(\s|$)/);
    assert.doesNotMatch(creates[0].text, /--prerelease/);
  });

  for (const job of ['beta', 'promote', 'patch']) {
    for (const command of ['gh release create', 'gh workflow run deploy.yml']) {
      it(`skips "${command}" in the ${job} job on a dry run`, () => {
        const steps = jobSteps(release, job).filter((step) => step.text.includes(command));
        assert.ok(steps.length > 0, `no "${command}" in the ${job} job`);
        for (const step of steps) assert.ok(step.if?.includes('!inputs.dry_run'), step.text);
      });
    }
  }

  it('starts the beta deploy on the ref of the tag after creating the prerelease, and only when a tag was created', () => {
    const steps = jobSteps(release, 'beta');
    const create = steps.findIndex((step) => step.text.includes('gh release create'));
    const start = steps.findIndex((step) => step.text.includes('gh workflow run deploy.yml --ref "$TAG"'));

    assert.ok(create >= 0 && start > create, `create=${create} start=${start}`);
    assert.equal(steps[start].if, steps[create].if);
  });

  for (const job of ['beta', 'promote', 'patch']) {
    it(`lets the ${job} job start another workflow with the default token`, () => {
      const permissions = section(jobLines(release, job), /^ {4}permissions:\s*$/, 4);
      assert.ok(
        permissions.some((line) => /^ {6}actions: write\s*$/.test(line)),
        permissions.join('\n')
      );
    });
  }

  // #1103: 正式版と patch のノートに beta 環境の URL を出さない
  for (const [job, expected] of [
    ['beta', true],
    ['promote', false],
    ['patch', false],
  ]) {
    it(`${expected ? 'asks' : 'does not ask'} for the beta URLs in the notes of the ${job} job`, () => {
      const commands = jobLines(release, job).filter((line) => line.includes('release.mjs notes'));
      assert.equal(commands.length, 1, commands.join('\n'));
      assert.equal(commands[0].includes('--channel beta'), expected, commands[0]);
    });
  }

  it('has a top-level concurrency group', () => {
    assert.match(release, /^concurrency:\s*$/m);
  });
});
