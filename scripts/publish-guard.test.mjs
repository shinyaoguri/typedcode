/**
 * scripts/publish-guard.mjs (保存済みの成果物へ戻す前の検査。#1105) の検証。
 * 実行: `node --test scripts/publish-guard.test.mjs` (CI は check job が scripts/*.test.mjs を回す)。
 *
 * 鍵の信頼情報と形式の下限の判定は偽の git で確かめ、git の読み方 (tree・祖先) は使い捨てのリポジトリで確かめる。
 * 成果物の一覧は publish-app.yml の sha256sum のパイプラインが作ったものと同じ文字列になることを固定する。
 * 末尾で restore.yml の形 (直列化のグループ・送る前の検査の順序) も固定する。
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildManifest,
  checkArtifact,
  checkRestore,
  checkSourceRun,
  digestOf,
  FORMAT_FLOOR,
  gitIn,
  main,
  pickDeployment,
  TRUST_PATHS,
  UsageError,
} from './publish-guard.mjs';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'publish-guard.mjs');
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const sha = (char) => char.repeat(40);
const TARGET = sha('a');
const CURRENT = sha('c');
const OLD = sha('0');
/** 前の形式の下限 (#949)。これだけを含む版は typing-proof@2 を読めないことがある */
const PREVIOUS_FLOOR = '756711a7f1a06312015404dd481a6c10a90b39c6';

/**
 * 偽の git。`commits` は履歴にあるコミット、`ancestors` は「キーのコミットが含む (祖先か同じ) コミット」、
 * `trees` はコミットごとの path → tree ID。
 */
function fakeGit({ commits, ancestors = {}, trees = {} }) {
  return {
    hasCommit: (commit) => commits.includes(commit),
    isAncestor: (ancestor, descendant) => ancestor === descendant || (ancestors[descendant] ?? []).includes(ancestor),
    treeId: (commit, path) => trees[commit]?.[path] ?? null,
  };
}

/** 既定は「戻してよい」: target・current とも下限を含み、信頼情報の tree が同じ */
function scenario({ trees, ancestors } = {}) {
  const sameTrees = Object.fromEntries(TRUST_PATHS.map((path, i) => [path, `tree-${i}`]));
  return fakeGit({
    commits: [TARGET, CURRENT, OLD, FORMAT_FLOOR.commit],
    ancestors: ancestors ?? { [TARGET]: [FORMAT_FLOOR.commit], [CURRENT]: [FORMAT_FLOOR.commit, TARGET] },
    trees: trees ?? { [TARGET]: sameTrees, [CURRENT]: { ...sameTrees }, [OLD]: { ...sameTrees } },
  });
}

describe('checkRestore', () => {
  it('passes a target that contains the format floor and has the same key trust information as the active commit', () => {
    assert.deepEqual(checkRestore({ target: TARGET, current: CURRENT, git: scenario() }), []);
  });

  for (const path of TRUST_PATHS) {
    it(`refuses a target whose ${path.split('/').at(-1)} differs from the active commit`, () => {
      const git = scenario();
      const trees = { [TARGET]: {}, [CURRENT]: {} };
      for (const p of TRUST_PATHS) {
        trees[TARGET][p] = git.treeId(TARGET, p);
        trees[CURRENT][p] = git.treeId(CURRENT, p);
      }
      trees[TARGET][path] = 'tree-before-revocation';
      const problems = checkRestore({ target: TARGET, current: CURRENT, git: scenario({ trees }) });
      assert.equal(problems.length, 1, problems.join('\n'));
      assert.match(problems[0], new RegExp(`鍵の信頼情報 ${path}/ が現役`));
      assert.match(problems[0], /fix を main に入れて前へ進む/);
    });
  }

  it('refuses a target that lacks a key trust directory the active commit has', () => {
    const trees = {
      [TARGET]: { [TRUST_PATHS[0]]: 'tree-0' },
      [CURRENT]: { [TRUST_PATHS[0]]: 'tree-0', [TRUST_PATHS[1]]: 'tree-1' },
    };
    const problems = checkRestore({ target: TARGET, current: CURRENT, git: scenario({ trees }) });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], new RegExp(`${TRUST_PATHS[1]}/`));
  });

  it('refuses a target that does not contain the format floor (#949 / #1387)', () => {
    const git = scenario({ ancestors: { [CURRENT]: [FORMAT_FLOOR.commit] } });
    const problems = checkRestore({ target: TARGET, current: CURRENT, git });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /形式の下限 fb4cb95 \(#1388/);
    assert.match(problems[0], /ADR-0053 §5/);
  });

  it('refuses a target that contains only the previous floor (typing-proof@1, #949) (#1387)', () => {
    const git = scenario({
      ancestors: { [TARGET]: [PREVIOUS_FLOOR], [CURRENT]: [FORMAT_FLOOR.commit, PREVIOUS_FLOOR] },
    });
    const problems = checkRestore({ target: TARGET, current: CURRENT, git });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /typing-proof@2 への切り替え/);
  });

  it('refuses when the format floor commit is not in the history (a shallow checkout)', () => {
    const git = scenario();
    const problems = checkRestore({
      target: TARGET,
      current: CURRENT,
      git: { ...git, hasCommit: (commit) => commit !== FORMAT_FLOOR.commit && git.hasCommit(commit) },
    });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /形式の下限のコミット .* が履歴に無い/);
  });

  for (const [label, missing] of [
    ['target', TARGET],
    ['active', CURRENT],
  ]) {
    it(`refuses without comparing when the ${label} commit is not in the history`, () => {
      const git = scenario();
      const problems = checkRestore({
        target: TARGET,
        current: CURRENT,
        git: { ...git, hasCommit: (commit) => commit !== missing && git.hasCommit(commit) },
      });
      assert.deepEqual(problems.length, 1, problems.join('\n'));
      assert.match(problems[0], new RegExp(`${missing} が履歴に無い`));
    });
  }

  for (const value of ['', 'HEAD', 'abc1234', `${TARGET}0`, '--upload-pack=evil', sha('A')]) {
    it(`throws a usage error for a commit that is not a full lowercase SHA (${JSON.stringify(value)})`, () => {
      assert.throws(() => checkRestore({ target: value, current: CURRENT, git: scenario() }), UsageError);
      assert.throws(() => checkRestore({ target: TARGET, current: value, git: scenario() }), UsageError);
    });
  }
});

/** 使い捨ての git リポジトリの足場 */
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
  git('config', 'user.name', 'Publish Guard Test');
  git('config', 'user.email', 'publish-guard-test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  return { repo, git, commit };
}

describe('checkRestore with gitIn (a throwaway repository)', () => {
  let repo;
  const commits = {};
  const check = (target, current) => checkRestore({ target, current, git: gitIn(repo), floor: commits.floor });

  before(() => {
    const scaffold = throwawayRepo('publish-guard-git-');
    repo = scaffold.repo;
    const { commit } = scaffold;
    commits.old = commit('before the floor', {
      'packages/shared/src/checkpointKeys/registry.ts': 'export const keys = ["k1"];\n',
      'packages/shared/src/examAuthorityKeys/registry.ts': 'export const keys = ["e1"];\n',
      'README.md': 'old\n',
    });
    commits.floor = commit('switch the writers (the floor)', { 'README.md': 'floor\n' });
    commits.target = commit('a release after the floor', { 'README.md': 'target\n' });
    commits.same = commit('a later release with the same keys', { 'packages/editor/src/app.ts': 'x\n' });
    commits.revoked = commit('revoke k1', {
      'packages/shared/src/checkpointKeys/registry.ts': 'export const keys = [{ id: "k1", revoked: true }];\n',
    });
  });

  after(() => rmSync(repo, { recursive: true, force: true }));

  it('passes a target whose key trust trees match the active commit even when other files differ', () => {
    assert.deepEqual(check(commits.target, commits.same), []);
  });

  it('treats the format floor commit itself as containing the floor', () => {
    assert.deepEqual(check(commits.floor, commits.same), []);
  });

  it('refuses a target from before a key revocation that the active commit has', () => {
    const problems = check(commits.same, commits.revoked);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /packages\/shared\/src\/checkpointKeys\/ が現役/);
  });

  it('refuses a target that the format floor commit is not an ancestor of', () => {
    const problems = check(commits.old, commits.same);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /を含まない/);
  });

  it('refuses a commit that the repository does not have', () => {
    const problems = check(sha('f'), commits.same);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /が履歴に無い/);
  });

  it('throws instead of answering "not an ancestor" when git itself fails', () => {
    assert.throws(() => gitIn(repo).isAncestor(sha('f'), commits.same), /git merge-base --is-ancestor .* が失敗した/);
  });
});

// ---------------------------------------------------------------------------
// 成果物の一覧と digest
// ---------------------------------------------------------------------------

/** 一覧の照合に使う dist の中身。C ロケールの順 (大文字 < `_` < 小文字、UTF-8 のバイト順) を試す名前を含む */
const FIXTURE_FILES = {
  'index.html': '<!doctype html>\n',
  _headers: '/*\n  X-Test: 1\n',
  'assets/App-B.js': 'b',
  'assets/app-a.js': 'a',
  'assets/app_c.js': 'c',
  'Zeta.txt': '',
  'assets/sub/deep.css': 'x{}',
  'ｚ.txt': 'z',
  '😀.txt': 'e',
};

/**
 * FIXTURE_FILES を dist に置き、publish-app.yml の
 * `(cd dist && find . -type f -printf '%P\0' | LC_ALL=C sort -z | xargs -0 -r sha256sum --) > manifest.sha256`
 * を GNU coreutils で実際に走らせた出力 (と、その `sha256sum` の digest)。JS 側がこれと同じ文字列を作ることを固定する。
 */
const FIXTURE_MANIFEST = [
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  Zeta.txt',
  'aa825c550bc6064aa87dba065612f06aa8c0d5204d71935ce060199c0fa7cea1  _headers',
  '3e23e8160039594a33894f6564e1b1348bbd7a0088d42c4acb73eeaed59c009d  assets/App-B.js',
  'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb  assets/app-a.js',
  '2e7d2c03a9507ae265ecf5b5356885a53393a2029d241394997265a1a25aefc6  assets/app_c.js',
  'aa21a031effa07d04c54b6038eca211f975e810c31c362937b18d9ced6528816  assets/sub/deep.css',
  '335fca8574f060eea24ebcdae6b78f32414f5de03da1084fd0e73d710768e3a9  index.html',
  '594e519ae499312b29433b7dd8a97ff068defcba9755b6d5d00e84c524d67b06  ｚ.txt',
  '3f79bb7b435b05321651daefd374cdc681dc06faa65e374e38337b88ca046dea  😀.txt',
  '',
].join('\n');
const FIXTURE_DIGEST = 'sha256:248b6fcb90672c6af3f49c2816005c0d5bd4d84a875cde351b4cb49c57335a1f';

const fixtureEntries = () =>
  Object.entries(FIXTURE_FILES).map(([path, body]) => ({
    path,
    sha256: createHash('sha256').update(body).digest('hex'),
  }));

describe('buildManifest and digestOf', () => {
  it('builds the same manifest as the sha256sum pipeline of publish-app.yml, in C-locale byte order', () => {
    assert.equal(buildManifest(fixtureEntries()), FIXTURE_MANIFEST);
  });

  it('computes the digest as the sha256 of the manifest bytes, as publish-app.yml records it', () => {
    assert.equal(digestOf(Buffer.from(FIXTURE_MANIFEST, 'utf8')), FIXTURE_DIGEST);
  });

  for (const path of ['a\nb.js', 'a\rb.js', 'a\\b.js', '']) {
    it(`refuses a file name that sha256sum would escape or cannot list (${JSON.stringify(path)})`, () => {
      assert.throws(() => buildManifest([{ path, sha256: 'f'.repeat(64) }]), UsageError);
    });
  }
});

describe('checkArtifact', () => {
  const COMMIT = sha('b');
  const record = (overrides = {}) => ({
    app: 'author',
    environment: 'staging',
    commit: COMMIT,
    digest: FIXTURE_DIGEST,
    ...overrides,
  });
  const verify = (overrides = {}) =>
    checkArtifact({
      record: record(),
      manifest: Buffer.from(FIXTURE_MANIFEST, 'utf8'),
      rebuilt: FIXTURE_MANIFEST,
      app: 'author',
      environment: 'staging',
      commit: COMMIT,
      ...overrides,
    });

  it('accepts a build whose files match its manifest and whose manifest matches the recorded digest', () => {
    assert.deepEqual(verify(), []);
  });

  it('refuses a build whose dist files differ from its saved manifest', () => {
    const rebuilt = FIXTURE_MANIFEST.replace(
      /^ca978112\S+ {2}assets\/app-a\.js$/m,
      `${'0'.repeat(64)}  assets/app-a.js`
    );
    const problems = verify({ rebuilt });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /dist が manifest\.sha256 と一致しない \(中身が違う: assets\/app-a\.js\)/);
  });

  it('refuses a build whose saved manifest does not hash to the recorded digest', () => {
    const problems = verify({ record: record({ digest: `sha256:${'0'.repeat(64)}` }) });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /digest .* が、公開の記録の digest .* と違う/);
  });

  it('refuses a record without a digest', () => {
    const problems = verify({ record: record({ digest: null }) });
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], /digest が無い/);
  });

  for (const [key, value] of [
    ['app', 'editor'],
    ['environment', 'production'],
    ['commit', sha('d')],
  ]) {
    it(`refuses a record whose ${key} is not the one being restored`, () => {
      const problems = verify({ record: record({ [key]: value }) });
      assert.equal(problems.length, 1, problems.join('\n'));
      assert.match(problems[0], new RegExp(`公開の記録の ${key} が`));
    });
  }

  it('refuses a build whose dist has no files', () => {
    const problems = verify({ rebuilt: '' });
    assert.ok(
      problems.some((problem) => /dist にファイルが無い/.test(problem)),
      problems.join('\n')
    );
  });
});

// ---------------------------------------------------------------------------
// staging の戻す先の run
// ---------------------------------------------------------------------------

describe('checkSourceRun', () => {
  const REPO = 'owner/typedcode';
  const run = (overrides = {}) => ({
    id: 123,
    path: '.github/workflows/deploy.yml',
    event: 'push',
    head_branch: 'main',
    head_sha: sha('b'),
    repository: { full_name: REPO },
    head_repository: { full_name: REPO },
    ...overrides,
  });

  for (const event of ['push', 'workflow_dispatch']) {
    it(`accepts a ${event} run of deploy.yml on main of this repository and returns its head commit`, () => {
      assert.deepEqual(checkSourceRun(run({ event }), REPO), { problems: [], commit: sha('b') });
    });
  }

  it('refuses a pull_request run from a fork even when its branch is named main', () => {
    const result = checkSourceRun(
      run({ event: 'pull_request', head_repository: { full_name: 'someone/typedcode' } }),
      REPO
    );
    assert.equal(result.commit, null);
    assert.ok(
      result.problems.some((problem) => /fork の run/.test(problem)),
      result.problems.join('\n')
    );
  });

  it('refuses a pull_request run of this repository', () => {
    const result = checkSourceRun(run({ event: 'pull_request' }), REPO);
    assert.equal(result.problems.length, 1, result.problems.join('\n'));
    assert.match(result.problems[0], /push \/ workflow_dispatch ではない/);
  });

  it('refuses a run of another workflow', () => {
    const result = checkSourceRun(run({ path: '.github/workflows/deploy-preview.yml' }), REPO);
    assert.equal(result.problems.length, 1, result.problems.join('\n'));
    assert.match(result.problems[0], /deploy\.yml の run ではない/);
  });

  it('refuses a run of a branch other than main', () => {
    const result = checkSourceRun(run({ head_branch: 'release/1.5' }), REPO);
    assert.equal(result.problems.length, 1, result.problems.join('\n'));
    assert.match(result.problems[0], /main の run ではない/);
  });
});

// ---------------------------------------------------------------------------
// Cloudflare の Pages API の応答
// ---------------------------------------------------------------------------

/** Pages API の deployment の形 (Cloudflare の公式 SDK の型にある項目だけ) */
const deployment = ({ id, branch = 'staging', environment = 'preview', status = 'success', created, commit }) => ({
  id,
  environment,
  created_on: created,
  url: `https://${id.slice(0, 8)}.example-project.pages.dev`,
  latest_stage: { name: 'deploy', status },
  deployment_trigger: { type: 'ad_hoc', metadata: { branch, commit_hash: commit } },
});

describe('pickDeployment', () => {
  it('picks the newest successful deployment of the staging branch as the active staging deployment', () => {
    const response = {
      success: true,
      result: [
        deployment({ id: 'pr-newest', branch: 'pr-42', created: '2026-12-17T03:00:00Z', commit: sha('1') }),
        deployment({ id: 'failed-newer', status: 'failure', created: '2026-12-17T02:00:00Z', commit: sha('2') }),
        deployment({ id: 'staging-older', created: '2026-12-16T00:00:00Z', commit: sha('3') }),
        deployment({ id: 'staging-active', created: '2026-12-17T01:00:00Z', commit: sha('4') }),
      ],
    };
    const { problems, deployment: picked } = pickDeployment({ role: 'active', environment: 'staging', response });
    assert.deepEqual(problems, []);
    assert.equal(picked.id, 'staging-active');
    assert.equal(picked.commit, sha('4'));
  });

  it('tells the dev deployments from the staging ones of the same project (#1532)', () => {
    const response = {
      success: true,
      result: [
        deployment({ id: 'staging-newer', created: '2026-12-17T02:00:00Z', commit: sha('1') }),
        deployment({ id: 'dev-active', branch: 'dev', created: '2026-12-17T01:00:00Z', commit: sha('2') }),
      ],
    };
    const picked = (environment) => pickDeployment({ role: 'active', environment, response }).deployment?.id;
    assert.equal(picked('dev'), 'dev-active');
    assert.equal(picked('staging'), 'staging-newer');
  });

  it('refuses when no successful staging deployment is listed', () => {
    const response = {
      success: true,
      result: [deployment({ id: 'pr-only', branch: 'pr-1', created: '2026-12-17T00:00:00Z', commit: sha('1') })],
    };
    const { problems } = pickDeployment({ role: 'active', environment: 'staging', response });
    assert.match(problems.join('\n'), /現役の staging の deployment が一覧に無い/);
  });

  it('takes the canonical deployment of the project as the active production deployment', () => {
    const canonical = deployment({
      id: 'prod-active',
      branch: 'main',
      environment: 'production',
      created: '2026-12-17T00:00:00Z',
      commit: sha('5'),
    });
    const response = { success: true, result: { name: 'project', canonical_deployment: canonical } };
    const { problems, deployment: picked } = pickDeployment({ role: 'active', environment: 'production', response });
    assert.deepEqual(problems, []);
    assert.deepEqual(picked, { id: 'prod-active', commit: sha('5'), url: canonical.url });
  });

  it('accepts a successful production deployment as the production target', () => {
    const target = deployment({
      id: 'prod-1',
      branch: 'main',
      environment: 'production',
      created: 'x',
      commit: sha('6'),
    });
    const { problems, deployment: picked } = pickDeployment({
      role: 'target',
      environment: 'production',
      id: 'prod-1',
      response: { success: true, result: target },
    });
    assert.deepEqual(problems, []);
    assert.equal(picked.commit, sha('6'));
  });

  for (const [what, overrides, pattern] of [
    ['a preview deployment', { environment: 'preview' }, /production の deployment ではない/],
    ['a failed deployment', { status: 'failure' }, /成功した deployment ではない/],
    ['a deployment without a commit', { commit: undefined }, /コミットが記録されていない/],
    ['a deployment other than the requested one', { id: 'prod-2' }, /の ID が応答 \(prod-2\) と違う/],
  ]) {
    it(`refuses ${what} as the production target`, () => {
      const target = deployment({
        id: 'prod-1',
        branch: 'main',
        environment: 'production',
        created: 'x',
        commit: sha('6'),
        ...overrides,
      });
      const { problems, deployment: picked } = pickDeployment({
        role: 'target',
        environment: 'production',
        id: 'prod-1',
        response: { success: true, result: target },
      });
      assert.equal(picked, null);
      assert.match(problems.join('\n'), pattern);
    });
  }

  it('refuses an API response that is not a success and shows its errors', () => {
    const response = { success: false, errors: [{ code: 8000007, message: 'Project not found' }], result: null };
    const { problems } = pickDeployment({ role: 'active', environment: 'staging', response });
    assert.match(problems.join('\n'), /Project not found/);
  });

  it('throws a usage error for a staging target, which comes from a deploy.yml run instead', () => {
    assert.throws(
      () => pickDeployment({ role: 'target', environment: 'staging', response: { success: true } }),
      UsageError
    );
  });
});

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

describe('CLI', () => {
  let dir;
  before(() => {
    dir = mkdtempSync(join(tmpdir(), 'publish-guard-cli-'));
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  const run = (args, { cwd = ROOT, env = {} } = {}) => {
    const output = join(dir, `output-${Math.random().toString(36).slice(2)}`);
    const result = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd,
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_ACTIONS: 'true', ...env },
      encoding: 'utf8',
    });
    return { ...result, written: existsSync(output) ? readFileSync(output, 'utf8') : '' };
  };

  /** 保存した成果物の形 (`<dir>/dist/...` と `<dir>/manifest.sha256`) と記録を置く */
  const savedBuild = (name, { tamper } = {}) => {
    const build = join(dir, name);
    for (const [path, body] of Object.entries(FIXTURE_FILES)) {
      mkdirSync(dirname(join(build, 'dist', path)), { recursive: true });
      writeFileSync(join(build, 'dist', path), body);
    }
    // find -type f と同じく、シンボリックリンクは一覧に載らない
    symlinkSync('index.html', join(build, 'dist', 'link.html'));
    if (tamper) writeFileSync(join(build, 'dist', tamper), 'tampered');
    writeFileSync(join(build, 'manifest.sha256'), FIXTURE_MANIFEST);
    const record = join(build, 'publish-record.json');
    writeFileSync(
      record,
      JSON.stringify({ app: 'verify', environment: 'staging', commit: sha('b'), digest: FIXTURE_DIGEST })
    );
    return ['verify-artifact', '--dir', build, '--record', record, '--app', 'verify', '--environment', 'staging'];
  };

  it('verify-artifact writes the digest to GITHUB_OUTPUT for a build that matches its record', () => {
    const result = run([...savedBuild('good'), '--commit', sha('b')]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.written, `digest=${FIXTURE_DIGEST}\n`);
  });

  it('verify-artifact exits 1 and writes no output for a build with a changed file', () => {
    const result = run([...savedBuild('tampered', { tamper: 'assets/app-a.js' }), '--commit', sha('b')]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^::error::成果物の dist が manifest\.sha256 と一致しない/m);
    assert.equal(result.written, '');
  });

  it('check exits 1 with a GitHub Actions error in a history without the format floor', () => {
    const { repo, commit } = throwawayRepo('publish-guard-cli-git-');
    try {
      const head = commit('only commit', { 'README.md': 'x\n' });
      const result = run(['check', '--target', head, '--current', head], { cwd: repo });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /^::error::形式の下限のコミット fb4cb95bc7d8aae031a67e5c9256e705973f3dbb/m);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('check exits 2 for an argument that is not a commit SHA', () => {
    const result = run(['check', '--target', 'HEAD~1', '--current', sha('c')]);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^::error::戻す先のコミット/m);
  });

  it('exits 2 with the usage for an unknown subcommand', () => {
    const result = run(['rollback']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /使い方/);
  });

  it('source-run writes the head commit of an accepted run to GITHUB_OUTPUT', () => {
    const file = join(dir, 'run.json');
    writeFileSync(
      file,
      JSON.stringify({
        id: 1,
        path: '.github/workflows/deploy.yml',
        event: 'workflow_dispatch',
        head_branch: 'main',
        head_sha: sha('b'),
        repository: { full_name: 'owner/repo' },
        head_repository: { full_name: 'owner/repo' },
      })
    );
    const result = run(['source-run', '--run', file, '--repository', 'owner/repo']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.written, `commit=${sha('b')}\n`);
  });

  it('deployment writes the ID, commit and URL under the role prefix', () => {
    const file = join(dir, 'project.json');
    const canonical = deployment({
      id: 'prod-a',
      branch: 'main',
      environment: 'production',
      created: 'x',
      commit: sha('7'),
    });
    writeFileSync(file, JSON.stringify({ success: true, result: { canonical_deployment: canonical } }));
    const result = run(['deployment', '--role', 'active', '--environment', 'production', '--response', file]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.written, `active-id=prod-a\nactive-commit=${sha('7')}\nactive-url=${canonical.url}\n`);
  });

  it('main passes check with an injected git and reports both commits', () => {
    const lines = [];
    const code = main(['check', '--target', TARGET, '--current', CURRENT], {
      env: {},
      git: scenario(),
      out: (line) => lines.push(line),
      err: (line) => lines.push(line),
    });
    assert.equal(code, 0, lines.join('\n'));
    assert.match(lines.join('\n'), /戻してよい: aaaaaaa/);
  });
});

// ---------------------------------------------------------------------------
// restore.yml の形
// ---------------------------------------------------------------------------

const readWorkflow = (name) => readFileSync(join(ROOT, '.github', 'workflows', name), 'utf8');

/** job の直下の concurrency の group と cancel-in-progress */
function jobConcurrency(text) {
  const match = /^ {4}concurrency:\n {6}group: (.+)\n {6}cancel-in-progress: (.+)$/m.exec(text);
  return match ? { group: match[1].trim(), cancelInProgress: match[2].trim() } : null;
}

/** restore job の step (`      - ` で始まる塊) ごとの本文 */
function steps(text) {
  const body = text.slice(text.indexOf('\n    steps:\n'));
  return body
    .split(/\n(?= {6}- )/)
    .slice(1)
    .map((step) => step.replace(/^\s*#.*$/gm, ''));
}

describe('restore.yml', () => {
  const restore = readWorkflow('restore.yml');
  const restoreSteps = steps(restore);
  const indexOf = (pattern) => restoreSteps.findIndex((step) => pattern.test(step));

  it('joins the concurrency group of publish-app.yml so that a restore waits for a publish of the same app and environment', () => {
    const publish = jobConcurrency(readWorkflow('publish-app.yml'));
    assert.ok(publish, 'publish-app.yml の job に concurrency が無い');
    assert.deepEqual(jobConcurrency(restore), publish);
    assert.equal(publish.group, 'publish-${{ inputs.app }}-${{ inputs.environment }}');
    assert.equal(publish.cancelInProgress, 'false');
  });

  it('refuses a ref other than main before checking out, so that the guard and the format floor are the ones on main', () => {
    const ref = indexOf(/if \[ "\$GITHUB_REF" != refs\/heads\/main \]; then\n(?:.*\n)*? +exit 1\n/);
    assert.ok(ref >= 0, 'main 以外の ref を拒否する step が無い');
    for (const later of [/uses: actions\/checkout@/, /pages deploy .*restore-build\/dist/, /\/rollback"/]) {
      assert.ok(ref < indexOf(later), `${later} の step が main の ref の検査より前にある`);
    }
    assert.doesNotMatch(restoreSteps[ref], /continue-on-error|^ {8}if:/m);
  });

  it('checks out the full history, without which the guard cannot find the format floor', () => {
    const checkout = restoreSteps.find((step) => /uses: actions\/checkout@/.test(step));
    assert.match(checkout ?? '', /fetch-depth: 0/);
  });

  for (const [what, sender] of [
    ['re-sending the saved build', /pages deploy .*restore-build\/dist/],
    ['rolling back the production deployment', /\/rollback"/],
  ]) {
    it(`runs the source, artifact and guard checks before ${what}, and does not run it after one of them fails`, () => {
      const send = indexOf(sender);
      assert.ok(send >= 0, `${sender} の step が無い`);
      for (const check of [
        /publish-guard\.mjs source-run/,
        /publish-guard\.mjs verify-artifact/,
        /publish-guard\.mjs check /,
      ]) {
        const at = indexOf(check);
        assert.ok(at >= 0 && at < send, `${check} の step が ${sender} の step より前に無い`);
        assert.doesNotMatch(restoreSteps[at], /continue-on-error/);
      }
      // status の関数を含まない if は success() と組み合わされる (前の step が落ちたら走らない)
      assert.doesNotMatch(restoreSteps[send], /always\(\)|failure\(\)|cancelled\(\)|continue-on-error/);
    });
  }

  it('takes the saved build of the chosen environment and sends it back to the branch of the same environment (#1532)', () => {
    const inEveryStep = restoreSteps.join('\n');
    assert.match(inEveryStep, /name: \$\{\{ inputs\.app \}\}-\$\{\{ inputs\.environment \}\}\n/);
    assert.match(inEveryStep, /name: publish-record-\$\{\{ inputs\.app \}\}-\$\{\{ inputs\.environment \}\}\n/);
    assert.match(inEveryStep, /--app "\$APP" --environment "\$TARGET_ENV"/);
    assert.match(inEveryStep, /restore-build\/dist .*--branch=\$\{\{ inputs\.environment \}\} /);
    assert.doesNotMatch(inEveryStep, /inputs\.environment == '(dev|staging)'/);
  });

  it('restores only the Pages apps (Workers keep their wrangler rollback procedure)', () => {
    const options = /^ {6}app:\n(?: {8}.*\n)*? {8}options:\n((?: {10}- .*\n)+)/m.exec(restore);
    assert.ok(options, 'app の options が無い');
    assert.deepEqual(
      options[1]
        .trim()
        .split('\n')
        .map((line) => line.replace(/^\s*- /, '')),
      ['editor', 'verify', 'author']
    );
  });
});
