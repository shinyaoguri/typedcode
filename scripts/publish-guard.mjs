#!/usr/bin/env node
/**
 * 保存済みの成果物へ戻す前の検査 (#1105 / #859 / ADR-0052 §2)。`.github/workflows/restore.yml` が、送る前に呼ぶ。
 * 拒否されたら戻さず、fix を出して前へ進む (CONTRIBUTING.md「本番を戻す」)。
 *
 * サブコマンド:
 * - `check --target <sha> --current <sha>`: 戻す先のコミットと現役のコミットを比べ、次のどちらかに当たれば拒否する
 *   - 鍵の信頼情報 (`TRUST_PATHS` の git の tree) が違う。戻すと鍵の失効・追加まで巻き戻る (ADR-0052 §2)
 *   - 戻す先が形式の下限 (`FORMAT_FLOOR`) を含まない。新形式の出力後は、読み手が新形式を読めない版へ戻さない (ADR-0053 §5)
 * - `verify-artifact --dir <dir> --record <file> --app <app> --environment <env> --commit <sha>`: 保存した成果物
 *   (`publish-app.yml` の `<app>-<environment>`。`<dir>/dist/` と `<dir>/manifest.sha256`) が、公開の記録
 *   (`publish-record-<app>-<environment>`) の digest と一致するかを確かめる。dist から一覧を作り直して保存された一覧と比べ、
 *   その sha256 を記録の digest と比べる。記録の app・environment・commit も照合する。`GITHUB_OUTPUT` に `digest=` を書く
 * - `source-run --run <file> --repository <owner/repo>`: staging の戻す先の run (`gh api repos/<repo>/actions/runs/<id>` の応答)
 *   が、このリポジトリの main の deploy.yml の push / workflow_dispatch の run かを確かめる。fork の PR の run は、同じ名前の
 *   成果物を上げられるので送らない。`GITHUB_OUTPUT` に `commit=` (その run の head_sha) を書く
 * - `deployment --role target|active --environment <env> --response <file> [--id <deployment id>]`: Cloudflare の Pages API の
 *   応答から、戻す先 (`target`。production の deployment の取得の応答) か現役 (`active`。staging は preview の deployment の
 *   一覧、production はプロジェクトの取得の応答) の deployment を取り出す。`GITHUB_OUTPUT` に `<role>-id=`・`<role>-commit=`・
 *   `<role>-url=` を書く
 *
 * 終了コード: 0 = 通す、1 = 拒否 (判定の結果)、2 = 判定できない (引数の誤り・ファイルや git の読み取りの失敗)。
 * restore.yml はどちらでも止める。git は `gitIn` が包み、テストでは偽物を渡せる。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

/**
 * 形式の下限 (#1387)。editor の新しいタブを `typing-proof@2` に切り替えたコミット (PR #1388 の squash merge。#1386 を
 * 閉じた)。戻す先はこのコミットを含まなければならない。
 *
 * 書き手を切り替えた後は、すでに学生・教員の手元に新形式の proof と記録中のタブがある。それより前へ Pages を戻すと、
 * 戻した editor・検証 Web が読めない (ADR-0053 §5「新形式の出力後は準備版より前へ戻さない」、ADR-0069 の決定 8)。
 * 読み手の対応は main で切り替えより前に入っているので、このコミットを含めば読み手も含む。verify (読み手だけ) にも
 * 同じ下限を掛けて、線を 1 本にする。前の下限は #949 (`typing-proof@1` / `exam-package@1` への切り替え、
 * `756711a`) で、このコミットはそれも含む。
 * 形式をもう一度切り替えたら、その切り替えのコミットに上げる (下げない)。
 */
export const FORMAT_FLOOR = Object.freeze({
  commit: 'fb4cb95bc7d8aae031a67e5c9256e705973f3dbb',
  reason: '#1388 (typing-proof@2 への切り替え)',
});

/** 鍵の信頼情報 (署名チェックポイントの鍵と出題者の鍵の registry・有効期間の判定)。`localKeys.ts` は gitignore なので比べない */
export const TRUST_PATHS = Object.freeze([
  'packages/shared/src/checkpointKeys',
  'packages/shared/src/examAuthorityKeys',
]);

/** 戻せるアプリ (Pages のアプリ。Workers は `wrangler rollback` の手順のまま) と環境 */
export const RESTORABLE_APPS = Object.freeze(['editor', 'verify', 'author']);
export const ENVIRONMENTS = Object.freeze(['dev', 'staging', 'production']);

/** 拒否したときに添える案内 */
export const FORWARD_FIX =
  '戻さずに、fix を main に入れて前へ進む (dev と staging は main の push、production は次の版の昇格か patch。CONTRIBUTING.md「本番を戻す」)';

const FULL_SHA = /^[0-9a-f]{40}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const short = (sha) => sha.slice(0, 7);

/** 引数や入力の形の誤り (判定できない = exit 2) */
export class UsageError extends Error {}

function requireSha(name, value) {
  if (!FULL_SHA.test(value ?? ''))
    throw new UsageError(`${name} は 40 桁の小文字の 16 進のコミット SHA (受け取った値: ${value})`);
}

// ---------------------------------------------------------------------------
// check: 鍵の信頼情報と形式の下限
// ---------------------------------------------------------------------------

/**
 * @typedef {object} Git
 * @property {(sha: string) => boolean} hasCommit そのコミットが履歴にあるか
 * @property {(ancestor: string, descendant: string) => boolean} isAncestor ancestor が descendant の祖先か同じコミットか
 * @property {(commit: string, path: string) => string | null} treeId commit の path の tree ID (無ければ null)
 */

/**
 * 戻す先 (target) と現役 (current) を比べ、拒否の理由を返す (空なら通す)。
 * @param {{ target: string, current: string, git: Git, floor?: string, trustPaths?: readonly string[] }} options
 * @returns {string[]}
 */
export function checkRestore({ target, current, git, floor = FORMAT_FLOOR.commit, trustPaths = TRUST_PATHS }) {
  requireSha('戻す先のコミット (--target)', target);
  requireSha('現役のコミット (--current)', current);
  const missing = [
    [target, '戻す先'],
    [current, '現役'],
  ].filter(([sha]) => !git.hasCommit(sha));
  if (missing.length > 0) {
    return missing.map(
      ([sha, label]) =>
        `${label}のコミット ${sha} が履歴に無いので比べられない (全履歴を取って checkout する。fetch-depth: 0)`
    );
  }

  const problems = [];
  if (!git.hasCommit(floor)) {
    problems.push(
      `形式の下限のコミット ${floor} (${FORMAT_FLOOR.reason}) が履歴に無いので、戻す先が下限を含むかを確かめられない (全履歴を取って checkout する。fetch-depth: 0)`
    );
  } else if (!git.isAncestor(floor, target)) {
    problems.push(
      `戻す先 ${short(target)} は形式の下限 ${short(floor)} (${FORMAT_FLOOR.reason}) を含まない。新形式の proof・問題パッケージを読めない版へは戻さない (ADR-0053 §5)。${FORWARD_FIX}`
    );
  }
  for (const path of trustPaths) {
    if (git.treeId(target, path) !== git.treeId(current, path)) {
      problems.push(
        `鍵の信頼情報 ${path}/ が現役 ${short(current)} と戻す先 ${short(target)} で違う。戻すと鍵の失効・追加まで巻き戻る (差分: git diff ${short(target)} ${short(current)} -- ${path})。${FORWARD_FIX}`
      );
    }
  }
  return problems;
}

/**
 * cwd のリポジトリの git を包む。
 * @param {string} cwd
 * @returns {Git}
 */
export function gitIn(cwd, run = execFileSync) {
  // git の終了コードで答えを返すコマンドは、1 を「いいえ」として受け、それ以外の失敗 (git が無い・壊れた参照) は投げる
  const answer = (args) => {
    try {
      return { ok: true, stdout: run('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) };
    } catch (error) {
      if (error?.status === 1) return { ok: false, stdout: '' };
      throw new Error(`git ${args.join(' ')} が失敗した: ${String(error?.stderr || error?.message || error).trim()}`);
    }
  };
  return {
    // 無いオブジェクトに cat-file -e は 128 を返すことがあるので、ここだけ終了コードを問わずに「無い」とする (git が無いときは投げる)
    hasCommit(sha) {
      try {
        run('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd, stdio: 'ignore' });
        return true;
      } catch (error) {
        if (error?.code === 'ENOENT') throw new Error('git が見つからない');
        return false;
      }
    },
    isAncestor: (ancestor, descendant) => answer(['merge-base', '--is-ancestor', ancestor, descendant]).ok,
    treeId(commit, path) {
      const result = answer(['rev-parse', '--verify', '--quiet', `${commit}:${path}`]);
      return result.ok ? result.stdout.trim() : null;
    },
  };
}

// ---------------------------------------------------------------------------
// verify-artifact: 保存した成果物と記録の digest
// ---------------------------------------------------------------------------

/**
 * dist のファイルの一覧 (`manifest.sha256`) を、publish-app.yml の
 * `find . -type f -printf '%P\0' | LC_ALL=C sort -z | xargs -0 -r sha256sum --` と同じ形で作る。
 * 行は `<sha256>  <path>` で、path の UTF-8 のバイト順 (C ロケール) に並べる。改行・CR・バックスラッシュを含む名前は
 * sha256sum が行頭に `\` を付けてエスケープするので、同じ形を作れず、扱わない (throw)。
 * @param {{ path: string, sha256: string }[]} entries
 */
export function buildManifest(entries) {
  for (const { path } of entries) {
    if (!path || /[\n\r\\]/.test(path)) throw new UsageError(`一覧に載せられないファイル名: ${JSON.stringify(path)}`);
  }
  return [...entries]
    .sort((a, b) => Buffer.compare(Buffer.from(a.path, 'utf8'), Buffer.from(b.path, 'utf8')))
    .map(({ path, sha256 }) => `${sha256}  ${path}\n`)
    .join('');
}

/** 一覧の digest (`sha256:<一覧の sha256>`)。publish-app.yml の `sha256sum manifest.sha256` と同じ */
export const digestOf = (manifest) => `sha256:${createHash('sha256').update(manifest).digest('hex')}`;

/** dir の中のファイル (`find -type f` と同じく、シンボリックリンクとディレクトリは含めない) の相対パスと sha256 */
export function readDistEntries(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const file = join(entry.parentPath, entry.name);
      return {
        path: relative(dir, file).split(sep).join('/'),
        sha256: createHash('sha256').update(readFileSync(file)).digest('hex'),
      };
    });
}

/** 一覧の行を path → sha256 に */
function parseManifest(text) {
  const files = new Map();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    if (match) files.set(match[2], match[1]);
  }
  return files;
}

/** 2 つの一覧の違いを短く (見せるのは種類ごとに 5 件まで) */
function describeManifestDiff(saved, rebuilt) {
  const before = parseManifest(saved);
  const after = parseManifest(rebuilt);
  const list = (names) => names.slice(0, 5).join(', ') + (names.length > 5 ? ` ほか ${names.length - 5} 件` : '');
  const missing = [...before.keys()].filter((path) => !after.has(path));
  const extra = [...after.keys()].filter((path) => !before.has(path));
  const changed = [...before.keys()].filter((path) => after.has(path) && after.get(path) !== before.get(path));
  const parts = [];
  if (missing.length) parts.push(`一覧にあって dist に無い: ${list(missing)}`);
  if (extra.length) parts.push(`dist にあって一覧に無い: ${list(extra)}`);
  if (changed.length) parts.push(`中身が違う: ${list(changed)}`);
  return parts.length ? parts.join('。') : '並びか書式が違う';
}

/**
 * 保存した成果物を送ってよいかを判定し、拒否の理由を返す (空なら送ってよい)。
 * @param {{ record: unknown, manifest: Buffer, rebuilt: string, app: string, environment: string, commit: string }} options
 *   record は公開の記録 (publish-record.json)、manifest は保存された manifest.sha256 のバイト列、rebuilt は dist から作り直した一覧
 * @returns {string[]}
 */
export function checkArtifact({ record, manifest, rebuilt, app, environment, commit }) {
  if (!RESTORABLE_APPS.includes(app))
    throw new UsageError(`app は ${RESTORABLE_APPS.join(' / ')} のどれか (受け取った値: ${app})`);
  if (!ENVIRONMENTS.includes(environment)) {
    throw new UsageError(`environment は ${ENVIRONMENTS.join(' / ')} のどれか (受け取った値: ${environment})`);
  }
  requireSha('戻す先のコミット (--commit)', commit);
  if (record === null || typeof record !== 'object')
    return ['公開の記録 (publish-record.json) が JSON のオブジェクトでない'];

  const problems = [];
  for (const [key, expected] of [
    ['app', app],
    ['environment', environment],
    ['commit', commit],
  ]) {
    if (record[key] !== expected) {
      problems.push(`公開の記録の ${key} が ${JSON.stringify(record[key])} で、戻すもの (${expected}) と違う`);
    }
  }
  if (!DIGEST.test(record.digest ?? '')) {
    problems.push(`公開の記録に digest が無いか、形が違う (${JSON.stringify(record.digest)})`);
  } else if (digestOf(manifest) !== record.digest) {
    problems.push(
      `保存された manifest.sha256 の digest ${digestOf(manifest)} が、公開の記録の digest ${record.digest} と違う`
    );
  }
  if (rebuilt === '') {
    problems.push('成果物の dist にファイルが無い');
  } else if (!manifest.equals(Buffer.from(rebuilt, 'utf8'))) {
    problems.push(
      `成果物の dist が manifest.sha256 と一致しない (${describeManifestDiff(manifest.toString('utf8'), rebuilt)})`
    );
  }
  return problems;
}

// ---------------------------------------------------------------------------
// source-run: dev・staging の戻す先の run
// ---------------------------------------------------------------------------

/** 成果物 `<app>-dev`・`<app>-staging` を上げる workflow (publish-app.yml を呼ぶ側) */
export const SOURCE_WORKFLOW = '.github/workflows/deploy.yml';

/**
 * dev・staging の戻す先の run (Actions の API の run の応答) を確かめる。
 * @returns {{ problems: string[], commit: string | null }}
 */
export function checkSourceRun(run, repository) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? '')) {
    throw new UsageError(`repository は owner/repo の形 (受け取った値: ${repository})`);
  }
  if (run === null || typeof run !== 'object')
    return { problems: ['run の応答が JSON のオブジェクトでない'], commit: null };
  const problems = [];
  const path = String(run.path ?? '');
  if (path !== SOURCE_WORKFLOW && !path.startsWith(`${SOURCE_WORKFLOW}@`)) {
    problems.push(
      `run ${run.id} は ${SOURCE_WORKFLOW} の run ではない (${path || '不明'})。戻す先には deploy.yml の run を指定する`
    );
  }
  if (run.repository?.full_name !== repository || run.head_repository?.full_name !== repository) {
    problems.push(`run ${run.id} は ${repository} のコードの run ではない (fork の run の成果物は送らない)`);
  }
  if (!['push', 'workflow_dispatch'].includes(run.event)) {
    problems.push(`run ${run.id} は main の push / workflow_dispatch ではない (event: ${run.event})`);
  }
  if (run.head_branch !== 'main') {
    problems.push(
      `run ${run.id} は main の run ではない (branch: ${run.head_branch})。dev と staging へ出すのは main だけ`
    );
  }
  const commit = FULL_SHA.test(run.head_sha ?? '') ? run.head_sha : null;
  if (!commit) problems.push(`run ${run.id} の head_sha が読めない (${JSON.stringify(run.head_sha)})`);
  return { problems, commit: problems.length ? null : commit };
}

// ---------------------------------------------------------------------------
// deployment: Cloudflare の Pages API の応答から、戻す先と現役の deployment を取り出す
// ---------------------------------------------------------------------------

const succeeded = (deployment) =>
  deployment?.latest_stage?.name === 'deploy' && deployment?.latest_stage?.status === 'success';

/**
 * Pages API の応答 (`{ success, result }`) から deployment を 1 つ選び、配信 ID・コミット・URL を返す。
 * - target (production の戻す先。`GET .../deployments/<id>` の応答): production で成功したもの (rollback できるのは成功した
 *   production の deployment だけ)。`id` を渡すと、応答の ID と照らす
 * - active の dev・staging (`GET .../deployments?env=preview` の応答): branch が環境と同じ名前で成功した deployment のうち、
 *   作られたのが最新のもの (`<環境>.<project>.pages.dev` が指すもの。wrangler の `pages deployment tail` が最新を選ぶのと同じ選び方)
 * - active の production (`GET .../projects/<project>` の応答): プロジェクトの `canonical_deployment`
 * @returns {{ problems: string[], deployment: { id: string, commit: string, url: string } | null }}
 */
export function pickDeployment({ role, environment, response, id }) {
  if (!['target', 'active'].includes(role))
    throw new UsageError(`role は target / active のどちらか (受け取った値: ${role})`);
  if (!ENVIRONMENTS.includes(environment)) {
    throw new UsageError(`environment は ${ENVIRONMENTS.join(' / ')} のどれか (受け取った値: ${environment})`);
  }
  if (role === 'target' && environment !== 'production') {
    throw new UsageError(
      `target を Cloudflare から引くのは production だけ (${environment} の戻す先は deploy.yml の run)`
    );
  }
  if (response?.success !== true) {
    const errors = JSON.stringify(response?.errors ?? null);
    return { problems: [`Cloudflare の Pages API が成功を返していない (errors: ${errors})`], deployment: null };
  }

  let deployment;
  let label;
  if (role === 'target') {
    deployment = response.result;
    label = `戻す先の deployment ${id ?? deployment?.id}`;
  } else if (environment !== 'production') {
    const list = Array.isArray(response.result) ? response.result : [];
    deployment = list
      .filter((d) => d?.deployment_trigger?.metadata?.branch === environment && succeeded(d))
      .sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on))[0];
    label = `現役の ${environment} の deployment`;
    if (!deployment) {
      return { problems: [`${label} が一覧に無い (branch が ${environment} で成功したものが無い)`], deployment: null };
    }
  } else {
    deployment = response.result?.canonical_deployment;
    label = '現役の production の deployment (canonical_deployment)';
    if (!deployment) return { problems: [`${label} が無い`], deployment: null };
  }

  const problems = [];
  if (deployment === null || typeof deployment !== 'object') {
    return { problems: [`${label} が応答に無い`], deployment: null };
  }
  if (id !== undefined && deployment.id !== id) problems.push(`${label} の ID が応答 (${deployment.id}) と違う`);
  const expectedEnvironment = environment === 'production' ? 'production' : 'preview';
  if (deployment.environment !== expectedEnvironment) {
    problems.push(`${label} は ${expectedEnvironment} の deployment ではない (environment: ${deployment.environment})`);
  }
  if (!succeeded(deployment)) {
    const stage = deployment.latest_stage ?? {};
    problems.push(`${label} は成功した deployment ではない (stage: ${stage.name} / ${stage.status})`);
  }
  if (!/^[0-9A-Za-z-]+$/.test(deployment.id ?? ''))
    problems.push(`${label} の ID が読めない (${JSON.stringify(deployment.id)})`);
  const commit = deployment.deployment_trigger?.metadata?.commit_hash;
  if (!FULL_SHA.test(commit ?? ''))
    problems.push(`${label} にコミットが記録されていない (commit_hash: ${JSON.stringify(commit)})`);
  let url = '';
  try {
    url = new URL(deployment.url).protocol === 'https:' ? deployment.url : '';
  } catch {}
  if (!url) problems.push(`${label} の URL が読めない`);
  return { problems, deployment: problems.length ? null : { id: deployment.id, commit, url } };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USAGE = [
  '使い方: node scripts/publish-guard.mjs <サブコマンド>',
  '  check --target <sha> --current <sha>',
  '  verify-artifact --dir <dir> --record <file> --app <app> --environment <env> --commit <sha>',
  '  source-run --run <file> --repository <owner/repo>',
  '  deployment --role target|active --environment <env> --response <file> [--id <deployment id>]',
].join('\n');

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new UsageError(`${file} を JSON として読めない: ${error.message}`);
  }
};

/** 必須のオプションをそろえて返す */
function options(args, names, optional = []) {
  const { values } = parseArgs({
    args,
    options: Object.fromEntries([...names, ...optional].map((name) => [name, { type: 'string' }])),
  });
  const absent = names.filter((name) => values[name] === undefined);
  if (absent.length) throw new UsageError(`${absent.map((name) => `--${name}`).join(', ')} が要る\n${USAGE}`);
  return values;
}

/**
 * @param {string[]} argv サブコマンドと引数
 * @param {{ env?: NodeJS.ProcessEnv, git?: Git, out?: (line: string) => void, err?: (line: string) => void }} [io]
 * @returns {number} 終了コード
 */
export function main(argv, { env = process.env, git, out = console.log, err = console.error } = {}) {
  const [command, ...args] = argv;
  const actions = env.GITHUB_ACTIONS === 'true';
  const output = (pairs) => {
    if (env.GITHUB_OUTPUT) {
      appendFileSync(
        env.GITHUB_OUTPUT,
        Object.entries(pairs)
          .map(([key, value]) => `${key}=${value}\n`)
          .join('')
      );
    }
  };
  const refuse = (problems) => {
    for (const problem of problems) err(actions ? `::error::${problem}` : `拒否: ${problem}`);
    return 1;
  };

  try {
    if (command === 'check') {
      const { target, current } = options(args, ['target', 'current']);
      const problems = checkRestore({ target, current, git: git ?? gitIn(process.cwd()) });
      if (problems.length) return refuse(problems);
      out(`戻してよい: ${short(target)} は形式の下限を含み、鍵の信頼情報が現役 ${short(current)} と同じ`);
      return 0;
    }
    if (command === 'verify-artifact') {
      const values = options(args, ['dir', 'record', 'app', 'environment', 'commit']);
      let manifest;
      let rebuilt;
      try {
        manifest = readFileSync(join(values.dir, 'manifest.sha256'));
        rebuilt = buildManifest(readDistEntries(join(values.dir, 'dist')));
      } catch (error) {
        if (error instanceof UsageError) throw error;
        throw new UsageError(`成果物を読めない (${values.dir} に dist/ と manifest.sha256 があるか): ${error.message}`);
      }
      const problems = checkArtifact({ ...values, record: readJson(values.record), manifest, rebuilt });
      if (problems.length) return refuse(problems);
      const digest = digestOf(manifest);
      output({ digest });
      out(`成果物は公開の記録と一致する: ${values.app} (${values.environment}) ${short(values.commit)} ${digest}`);
      return 0;
    }
    if (command === 'source-run') {
      const values = options(args, ['run', 'repository']);
      const { problems, commit } = checkSourceRun(readJson(values.run), values.repository);
      if (problems.length) return refuse(problems);
      output({ commit });
      out(`戻す先の run は main の deploy.yml の run: ${commit}`);
      return 0;
    }
    if (command === 'deployment') {
      const values = options(args, ['role', 'environment', 'response'], ['id']);
      const { problems, deployment } = pickDeployment({ ...values, response: readJson(values.response) });
      if (problems.length) return refuse(problems);
      const { role } = values;
      output({ [`${role}-id`]: deployment.id, [`${role}-commit`]: deployment.commit, [`${role}-url`]: deployment.url });
      out(`${role === 'target' ? '戻す先' : '現役'}の deployment: ${deployment.id} (${short(deployment.commit)})`);
      return 0;
    }
    err(USAGE);
    return 2;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    err(actions ? `::error::${message.split('\n')[0]}` : message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
