/**
 * scripts/checkpoint-key-trust.mjs (verify のビルドが staging の鍵を信頼するか。#321) の検証。
 * 実行: `node --test scripts/checkpoint-key-trust.test.mjs` (CI は check job が scripts/*.test.mjs を回す)。
 *
 * 本番の verify が staging の鍵を信頼しないことは、次の 3 つがそろって成り立つ:
 * 1. 値の解釈 (未指定は false) — resolveTrustStagingKeys
 * 2. verify の vite.config.ts が環境変数をこの関数に通して define に焼く
 * 3. ワークフローが production のビルドに環境変数を渡さず、staging と PR プレビューのビルドにだけ true を渡す
 *    (staging と production のビルドは publish-app.yml、PR プレビューのビルドは deploy.yml の build-preview。#1104)
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveTrustStagingKeys } from './checkpoint-key-trust.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('resolveTrustStagingKeys', () => {
  it('does not trust staging keys when the variable is not given', () => {
    assert.equal(resolveTrustStagingKeys(undefined), false);
  });

  it('treats an empty or blank value as not given', () => {
    assert.equal(resolveTrustStagingKeys(''), false);
    assert.equal(resolveTrustStagingKeys('   '), false);
  });

  it('trusts staging keys only for the exact value true', () => {
    assert.equal(resolveTrustStagingKeys('true'), true);
  });

  it('does not trust staging keys for the value false', () => {
    assert.equal(resolveTrustStagingKeys('false'), false);
  });

  for (const bad of ['1', 'yes', 'TRUE', 'staging']) {
    it(`throws instead of guessing for the value ${bad}`, () => {
      assert.throws(() => resolveTrustStagingKeys(bad), /TYPEDCODE_TRUST_STAGING_KEYS/);
    });
  }
});

describe('wiring of the staging key trust into the verify build', () => {
  it('bakes the resolved value into the verify bundle through a Vite define', () => {
    const source = readFileSync(join(REPO_ROOT, 'packages/verify/vite.config.ts'), 'utf8');

    assert.match(
      source,
      /__TYPEDCODE_TRUST_STAGING_KEYS__:\s*JSON\.stringify\(\s*resolveTrustStagingKeys\(process\.env\.TYPEDCODE_TRUST_STAGING_KEYS\)/
    );
  });

  const readWorkflow = (name) => readFileSync(join(REPO_ROOT, '.github/workflows', name), 'utf8');

  /** ワークフローの `- name: <name>` の step の本文 (次の step の手前まで)。同じ名前の step はすべて返す */
  function stepBodies(workflow, name) {
    return workflow
      .split(`- name: ${name}\n`)
      .slice(1)
      .map((step) => {
        const next = step.indexOf('\n      - ');
        return next === -1 ? step : step.slice(0, next);
      });
  }

  it('does not pass the variable to the production build, which runs only for the production environment', () => {
    const [body, ...rest] = stepBodies(readWorkflow('publish-app.yml'), 'Build (production API)');

    assert.ok(body, 'publish-app.yml に Build (production API) の step が無い');
    assert.equal(rest.length, 0);
    assert.match(body, /^ {8}if: .*inputs\.environment == 'production'/m);
    assert.doesNotMatch(body, /TYPEDCODE_TRUST_STAGING_KEYS/);
    assert.doesNotMatch(readWorkflow('deploy.yml'), /- name: Build \(production API\)/);
  });

  it('passes true to every build that talks to the staging API (staging publish and PR preview)', () => {
    const publish = stepBodies(readWorkflow('publish-app.yml'), 'Build (staging API)');
    const preview = stepBodies(readWorkflow('deploy.yml'), 'Build (staging API)');

    assert.equal(publish.length, 1, 'staging への公開のビルドは publish-app.yml の 1 つ');
    assert.equal(preview.length, 1, 'PR プレビューのビルドは deploy.yml の build-preview の 1 つ');
    assert.match(publish[0], /^ {8}if: .*inputs\.environment == 'staging'/m);
    for (const body of [...publish, ...preview]) {
      assert.match(body, /TYPEDCODE_TRUST_STAGING_KEYS: 'true'/);
    }
  });
});
