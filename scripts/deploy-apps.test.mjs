/**
 * scripts/deploy-apps.mjs (deploy.yml が公開するアプリを決める。#1104) の検証。
 * 実行: `node --test scripts/deploy-apps.test.mjs` (CI は check job が scripts/*.test.mjs を回す)。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { DEPLOYABLE_APPS, selectApps, toOutput } from './deploy-apps.mjs';

describe('selectApps', () => {
  it('publishes every app on a push, which has no apps input', () => {
    assert.deepEqual(selectApps({ event: 'push', input: undefined }), ['editor', 'verify', 'author', 'workers']);
  });

  it('publishes only the apps named in the workflow_dispatch input', () => {
    assert.deepEqual(selectApps({ event: 'workflow_dispatch', input: 'author' }), ['author']);
    assert.deepEqual(selectApps({ event: 'workflow_dispatch', input: 'verify,workers' }), ['verify', 'workers']);
  });

  it('ignores surrounding spaces, empty items, duplicates and the order of the names', () => {
    assert.deepEqual(selectApps({ event: 'workflow_dispatch', input: ' workers , editor,,editor ' }), [
      'editor',
      'workers',
    ]);
  });

  for (const input of ['', ' ', ',', undefined]) {
    it(`rejects a workflow_dispatch whose apps input names no app (${JSON.stringify(input)})`, () => {
      assert.throws(() => selectApps({ event: 'workflow_dispatch', input }), /apps が空/);
    });
  }

  for (const input of ['Editor', 'pages', 'author,verfy', 'editor verify']) {
    it(`rejects a workflow_dispatch that names an unknown app (${JSON.stringify(input)})`, () => {
      assert.throws(() => selectApps({ event: 'workflow_dispatch', input }), /apps に知らない名前がある/);
    });
  }
});

describe('toOutput', () => {
  it('wraps the names in commas so that contains() matches whole names only', () => {
    assert.equal(toOutput(['editor', 'author']), ',editor,author,');
    assert.equal(toOutput(DEPLOYABLE_APPS), ',editor,verify,author,workers,');
  });
});

describe('CLI', () => {
  const run = (env) => {
    const dir = mkdtempSync(join(tmpdir(), 'deploy-apps-'));
    try {
      const output = join(dir, 'output');
      const result = spawnSync(process.execPath, ['scripts/deploy-apps.mjs'], {
        env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, GITHUB_ACTIONS: 'true', ...env },
        encoding: 'utf8',
      });
      return { ...result, written: existsSync(output) ? readFileSync(output, 'utf8') : '' };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('writes the selected apps to GITHUB_OUTPUT', () => {
    const result = run({ GITHUB_EVENT_NAME: 'workflow_dispatch', APPS_INPUT: 'author' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.written, 'apps=,author,\n');
  });

  it('exits 1 with a GitHub Actions error and writes no output for an unknown app', () => {
    const result = run({ GITHUB_EVENT_NAME: 'workflow_dispatch', APPS_INPUT: 'editor,verfy' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^::error::apps に知らない名前がある: verfy/);
    assert.equal(result.written, '');
  });
});
