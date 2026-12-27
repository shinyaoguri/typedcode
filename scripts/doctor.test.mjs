/**
 * scripts/doctor.mjs の --maintainer が環境ごと (dev / beta / production) の設定漏れを報告することの検証 (#1168)。
 *
 * 実行: `node --test scripts/doctor.test.mjs`
 * (`npm run check:fast` と check job の `node --test 'scripts/*.test.mjs'` に自動で乗る)。
 *
 * doctor は自分の置き場所からルートを決めるので、使い捨てのルートへスクリプトと wrangler の設定を写して
 * 子プロセスで起こす。`gh`・`npx` (wrangler)・`git`・`npm` は PATH の先頭に置いた偽物が答え、表に無い
 * 呼び出しは失敗させて記録する (本物の GitHub・Cloudflare には問い合わせない)。
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENVIRONMENTS = ['dev', 'beta', 'production'];
const ENV_SECRETS = ['CLOUDFLARE_API_TOKEN', 'VITE_API_URL', 'VITE_TURNSTILE_SITE_KEY'];
const WORKER_SECRETS = ['TURNSTILE_SECRET_KEY', 'CHECKPOINT_SIGNING_KEY_ID', 'CHECKPOINT_SIGNING_KEY_JWK'];

const roots = [];
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** 開発版 (dev) の Worker の設定ファイルは、内部の名前が staging のまま (#1532) */
const configFile = (env) => `wrangler.${env === 'dev' ? 'staging' : env}.toml`;
const configPath = (env) => `packages/workers/${configFile(env)}`;

/** リポジトリの設定ファイルに書いてある Worker の名前 (doctor の表がこれとずれたら、偽物が答えず赤くなる)。 */
function workerNameOf(env) {
  return readFileSync(join(REPO_ROOT, configPath(env)), 'utf-8').match(/^name = "(.+)"$/m)[1];
}

/** すべてそろっているときの、外部コマンドの答え。キーは引用符を除いたコマンド行。 */
function completeAnswers() {
  const answers = {
    'npm --version': '11.0.0',
    'git --version': 'git version 2.50.0',
    'git config --get remote.origin.url': 'https://github.com/example/typedcode.git',
    'npx --no-install wrangler --version': '4.0.0',
    'npx --no-install wrangler whoami': 'You are logged in',
    'npx --no-install wrangler kv namespace list': '[]',
    'npx --no-install wrangler pages project list': '│ typedcode │',
    'gh auth status': '',
    'gh api repos/example/typedcode --jq .delete_branch_on_merge': 'true',
    'gh secret list --json name --jq [.[] | .name]': '["CLOUDFLARE_ACCOUNT_ID","CLOUDFLARE_PROJECT_NAME"]',
    'gh api repos/example/typedcode/environments --jq [.environments[].name]': JSON.stringify(ENVIRONMENTS),
    'gh api repos/example/typedcode/environments/production --jq .protection_rules':
      '[{"type":"required_reviewers","reviewers":[{"reviewer":{"login":"example"}}]}]',
  };
  for (const env of ENVIRONMENTS) {
    answers[`gh secret list --env ${env} --json name --jq [.[] | .name]`] = JSON.stringify(ENV_SECRETS);
    answers[`npx --no-install wrangler deployments list --name ${workerNameOf(env)}`] =
      'Created:     2026-12-01T00:00:00.000Z';
    answers[`npx --no-install wrangler secret list --config ${configFile(env)}`] = workerSecretList(WORKER_SECRETS);
  }
  return answers;
}

function workerSecretList(names) {
  return JSON.stringify(names.map((name) => ({ name, type: 'secret_text' })));
}

const shellQuote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * doctor を使い捨てのルートで起こす。
 * @param {{
 *   args?: string[], answers?: Record<string, string>, betaConfig?: (toml: string) => string, devConfig?: string
 * }} [options]
 *   answers: そろっているときの答えへの上書き / betaConfig: 写した wrangler.beta.toml の書き換え /
 *   devConfig: 手元の wrangler.toml の本文 (省略するとファイルを置かない)
 */
function runDoctor({ args = ['--maintainer'], answers = {}, betaConfig = (toml) => toml, devConfig } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'typedcode-doctor-'));
  roots.push(root);
  mkdirSync(join(root, 'node_modules'));
  for (const script of ['doctor.mjs', 'dev-checkpoint-store.mjs', 'ensure-local-keys.mjs', 'signing-key-id.mjs']) {
    cpSync(join(REPO_ROOT, 'scripts', script), join(root, 'scripts', script));
  }
  for (const env of ENVIRONMENTS) cpSync(join(REPO_ROOT, configPath(env)), join(root, configPath(env)));
  const beta = join(root, configPath('beta'));
  writeFileSync(beta, betaConfig(readFileSync(beta, 'utf-8')));
  if (devConfig !== undefined) writeFileSync(join(root, 'packages/workers/wrangler.toml'), devConfig);

  const bin = join(root, 'bin');
  const unanswered = join(root, 'unanswered.log');
  mkdirSync(bin);
  const cases = Object.entries({ ...completeAnswers(), ...answers }).map(
    ([command, output]) => `${shellQuote(command)}) printf '%s\\n' ${shellQuote(output)} ;;`
  );
  for (const command of ['gh', 'npx', 'git', 'npm']) {
    const fake = join(bin, command);
    writeFileSync(
      fake,
      [
        '#!/bin/sh',
        `case "${command} $*" in`,
        ...cases,
        `*) echo "${command} $*" >> ${shellQuote(unanswered)}; exit 1 ;;`,
        'esac',
        '',
      ].join('\n')
    );
    chmodSync(fake, 0o755);
  }

  const result = spawnSync(process.execPath, [join(root, 'scripts/doctor.mjs'), ...args], {
    cwd: root,
    encoding: 'utf-8',
    env: { PATH: `${bin}:/usr/bin:/bin` },
  });
  assert.equal(result.stderr, '');
  // biome-ignore lint/suspicious/noControlCharactersInRegex: 端末の色を外す
  const lines = result.stdout.replace(/\x1b\[\d+m/g, '').split('\n');
  const labelled = (icon) => lines.filter((l) => l.startsWith(`  ${icon} `)).map((l) => l.slice(4));
  return {
    lines,
    ok: labelled('✓'),
    warn: labelled('⚠'),
    fail: labelled('✗'),
    unanswered: existsSync(unanswered) ? readFileSync(unanswered, 'utf-8').trim().split('\n') : [],
  };
}

let complete;
/** すべてそろったルートでの結果 (どのテストからも同じなので 1 回だけ起こす)。 */
function completeRun() {
  complete ??= runDoctor();
  return complete;
}

/** そろっているときには出ず、run でだけ出た fail と warn (ローカル設定の無いルートなので、beta と無関係の fail は常にある)。 */
function newProblems(run) {
  const { fail, warn } = completeRun();
  return [...run.fail, ...run.warn].filter((l) => !fail.includes(l) && !warn.includes(l));
}

describe('doctor --maintainer', () => {
  it('reports every beta setting as ok when the Environment, KV ID and Worker secrets are all set', () => {
    const run = completeRun();
    assert.deepEqual(
      [...run.fail, ...run.warn].filter((l) => /beta/.test(l)),
      []
    );
    for (const expected of [
      'Environment "beta" 存在',
      ...ENV_SECRETS.map((key) => `env "beta" secret: ${key}`),
      ...WORKER_SECRETS.map((key) => `typedcode-api-beta secret: ${key}`),
    ]) {
      assert.ok(run.ok.includes(expected), `missing: ${expected}`);
    }
    assert.ok(run.ok.some((l) => l.startsWith('wrangler.beta.toml: KV ID 設定済')));
    assert.ok(run.ok.some((l) => l.startsWith('typedcode-api-beta デプロイ済')));
  });

  it('asks gh and wrangler only the questions this test answers', () => {
    assert.deepEqual(completeRun().unanswered, []);
  });

  it('reports the beta Environment as missing when GitHub does not list it', () => {
    const run = runDoctor({
      answers: {
        'gh api repos/example/typedcode/environments --jq [.environments[].name]': '["dev","production"]',
      },
    });
    assert.deepEqual(newProblems(run), ['Environment "beta" が存在しない']);
  });

  it('reports each secret missing from the beta Environment', () => {
    const run = runDoctor({ answers: { 'gh secret list --env beta --json name --jq [.[] | .name]': '[]' } });
    assert.deepEqual(
      newProblems(run),
      ENV_SECRETS.map((key) => `env "beta" secret 未設定: ${key}`)
    );
  });

  it('reports the beta KV ID as unset when wrangler.beta.toml still holds the placeholder', () => {
    const run = runDoctor({
      betaConfig: (toml) => toml.replace(/^id = ".*"$/m, 'id = "REPLACE_WITH_BETA_ID"'),
    });
    assert.deepEqual(newProblems(run), ['wrangler.beta.toml の KV ID が placeholder']);
  });

  it('reports each secret missing from the beta Worker', () => {
    const run = runDoctor({
      answers: { 'npx --no-install wrangler secret list --config wrangler.beta.toml': workerSecretList([]) },
    });
    assert.deepEqual(
      newProblems(run),
      WORKER_SECRETS.map((key) => `typedcode-api-beta secret 未設定: ${key}`)
    );
  });

  it('explains that an undeployed beta Worker is delivered from a beta tag without approval', () => {
    const run = runDoctor({
      answers: { [`npx --no-install wrangler deployments list --name ${workerNameOf('beta')}`]: '' },
    });
    const label = 'typedcode-api-beta がまだデプロイされていない';
    assert.deepEqual(newProblems(run), [label]);
    assert.match(run.lines[run.lines.indexOf(`  ⚠ ${label}`) + 1], /beta 形のタグの ref .*承認なし/);
  });
});

describe('doctor without --maintainer', () => {
  it('does not add a beta section to the ordinary output', () => {
    const headings = runDoctor({ args: [] }).lines.filter((l) => /^━━ \d/.test(l));
    assert.deepEqual(headings.slice(6), [
      '━━ 7. GitHub repo settings (--maintainer)',
      '━━ 8. dev Worker (--maintainer)',
      '━━ 9. production Worker (--maintainer)',
      '━━ 10. Cloudflare Pages project (--maintainer)',
    ]);
  });

  it('warns, without failing, when the local wrangler.toml predates the Durable Object settings', () => {
    const { warn, fail } = runDoctor({ args: [], devConfig: '[vars]\nENVIRONMENT = "development"\n' });
    const about = (labels) => labels.filter((l) => l.startsWith('packages/workers/wrangler.toml: 署名の記録の保存先'));
    assert.equal(about(warn).length, 1);
    assert.deepEqual(about(fail), []);
  });
});
