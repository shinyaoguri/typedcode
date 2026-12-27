/**
 * scripts/status-page.mjs (状況ページをビルドに含めるか) と、publish-app.yml の配線 (#1506) の検証。
 * 実行: `node --test scripts/status-page.test.mjs` (CI は check job が scripts/*.test.mjs を回す)。
 *
 * 状況ページが開発版の配信にだけ含まれることは、次の 3 つがそろって成り立つ:
 * 1. 値の解釈 (未指定は false) — resolveStatusPage
 * 2. verify の vite.config.ts が環境変数をこの関数に通す (含めないビルドの dist に無いことは e2e の production-build.spec.ts)
 * 3. ワークフローが開発版 (dev と staging) への公開のビルドにだけ環境変数を渡す
 */

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveStatusPage } from './status-page.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const readWorkflow = (name) => readFileSync(join(REPO_ROOT, '.github/workflows', name), 'utf8');

/** `- name: <name>` の step の本文 (次の step の手前まで) */
function stepBody(workflow, name) {
  const [, body] = workflow.split(`- name: ${name}\n`);
  assert.ok(body, `${name} の step が無い`);
  return body.split(/\n {6}(?:- |# )/)[0];
}

describe('resolveStatusPage', () => {
  it('leaves the page out unless the variable is exactly true', () => {
    for (const value of [undefined, null, '', '  ', 'false']) assert.equal(resolveStatusPage(value), false);
    assert.equal(resolveStatusPage('true'), true);
  });

  for (const bad of ['1', 'yes', 'TRUE', 'staging']) {
    it(`stops the build for the value ${bad} instead of guessing`, () => {
      assert.throws(() => resolveStatusPage(bad), /TYPEDCODE_STATUS_PAGE/);
    });
  }
});

describe('wiring of the status page into the builds', () => {
  it('decides in the verify build from the environment variable', () => {
    const source = readFileSync(join(REPO_ROOT, 'packages/verify/vite.config.ts'), 'utf8');
    assert.match(source, /resolveStatusPage\(process\.env\.TYPEDCODE_STATUS_PAGE\)/);
  });

  it('passes the variable only to the publish build of dev and staging, not to beta, production or PR previews', () => {
    const publish = readWorkflow('publish-app.yml');
    assert.match(stepBody(publish, 'Build (staging API)'), /TYPEDCODE_STATUS_PAGE: 'true'/);
    for (const name of ['Build (beta API)', 'Build (production API)']) {
      assert.doesNotMatch(stepBody(publish, name), /TYPEDCODE_STATUS_PAGE/);
    }
    assert.equal(publish.match(/TYPEDCODE_STATUS_PAGE:/g)?.length, 1);
    assert.doesNotMatch(readWorkflow('deploy.yml'), /TYPEDCODE_STATUS_PAGE/);
  });
});

describe('the version that the Worker deploy passes to /health', () => {
  const publish = readWorkflow('publish-app.yml');
  const step = stepBody(publish, 'Resolve the Worker version');
  const script = step
    .split('run: |\n')[1]
    .split('\n')
    .map((line) => line.replace(/^ {10}/, ''))
    .join('\n');
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();

  /** step の script をそのまま動かし、終了コードと step output を返す */
  function run(version) {
    const dir = mkdtempSync(join(tmpdir(), 'workers-version-'));
    const output = join(dir, 'output');
    writeFileSync(output, '');
    try {
      const { status } = spawnSync('bash', ['-c', script], {
        cwd: REPO_ROOT,
        env: { ...process.env, TYPEDCODE_VERSION: version, GITHUB_OUTPUT: output },
      });
      return { status, output: readFileSync(output, 'utf8') };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('is dev+<commit> without a tag name, and the tag name without its v otherwise', () => {
    assert.deepEqual(run(''), { status: 0, output: `version=dev+${commit}\ncommit=${commit}\n` });
    assert.deepEqual(run('v2027.2.0-beta.24'), {
      status: 0,
      output: `version=2027.2.0-beta.24\ncommit=${commit}\n`,
    });
  });

  it('stops the deploy without any output for a ref name that is not a version', () => {
    for (const bad of ['main', 'v1.5.1 --var ALLOWED_ORIGINS:*']) {
      const { status, output } = run(bad);
      assert.notEqual(status, 0, bad);
      assert.equal(output, '', bad);
    }
  });

  it('gives the tag name to beta and production only, and reaches wrangler only through the checked outputs', () => {
    assert.match(step, /TYPEDCODE_VERSION: \$\{\{ inputs\.environment != 'dev' && github\.ref_name \|\| '' \}\}/);
    assert.doesNotMatch(script, /\$\{\{/);
    const command = /command: (deploy --config .*)/.exec(stepBody(publish, 'Deploy Workers'))?.[1] ?? '';
    assert.match(command, /--var APP_VERSION:\$\{\{ steps\.workers-version\.outputs\.version \}\}/);
    assert.match(command, /--var GIT_COMMIT:\$\{\{ steps\.workers-version\.outputs\.commit \}\}/);
  });
});
