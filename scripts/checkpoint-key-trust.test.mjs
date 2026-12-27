/**
 * scripts/checkpoint-key-trust.mjs (verify のビルドが staging / beta の鍵を信頼するか。#321 / #845) の検証。
 * 実行: `node --test scripts/checkpoint-key-trust.test.mjs` (CI は check job が scripts/*.test.mjs を回す)。
 *
 * 本番の verify が staging と beta の鍵を信頼せず、staging と beta の verify が互いの鍵を信頼しないことは、次の 3 つが
 * そろって成り立つ:
 * 1. 値の解釈 (未指定は false) — resolveTrustStagingKeys / resolveTrustBetaKeys
 * 2. verify の vite.config.ts が環境変数をこの関数に通して define に焼く
 * 3. ワークフローが production のビルドにはどちらの環境変数も渡さず、staging と PR プレビューのビルドには staging の
 *    環境変数だけ、beta のビルドには beta の環境変数だけを true で渡す (staging・beta・production のビルドは
 *    publish-app.yml、PR プレビューのビルドは deploy.yml の build-preview。#1104)
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveTrustBetaKeys, resolveTrustStagingKeys } from './checkpoint-key-trust.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const SWITCHES = [
  { environment: 'staging', variable: 'TYPEDCODE_TRUST_STAGING_KEYS', resolve: resolveTrustStagingKeys },
  { environment: 'beta', variable: 'TYPEDCODE_TRUST_BETA_KEYS', resolve: resolveTrustBetaKeys },
];

for (const { environment, variable, resolve } of SWITCHES) {
  describe(`${variable}`, () => {
    it(`does not trust ${environment} keys when the variable is not given`, () => {
      assert.equal(resolve(undefined), false);
    });

    it('treats an empty or blank value as not given', () => {
      assert.equal(resolve(''), false);
      assert.equal(resolve('   '), false);
    });

    it(`trusts ${environment} keys only for the exact value true`, () => {
      assert.equal(resolve('true'), true);
    });

    it(`does not trust ${environment} keys for the value false`, () => {
      assert.equal(resolve('false'), false);
    });

    for (const bad of ['1', 'yes', 'TRUE', environment]) {
      it(`throws with the variable name instead of guessing for the value ${bad}`, () => {
        assert.throws(() => resolve(bad), new RegExp(variable));
      });
    }
  });
}

describe('wiring of the staging and beta key trust into the verify build', () => {
  it('bakes each resolved value into the verify bundle through its own Vite define', () => {
    const source = readFileSync(join(REPO_ROOT, 'packages/verify/vite.config.ts'), 'utf8');

    assert.match(
      source,
      /__TYPEDCODE_TRUST_STAGING_KEYS__:\s*JSON\.stringify\(\s*resolveTrustStagingKeys\(process\.env\.TYPEDCODE_TRUST_STAGING_KEYS\)/
    );
    assert.match(
      source,
      /__TYPEDCODE_TRUST_BETA_KEYS__:\s*JSON\.stringify\(\s*resolveTrustBetaKeys\(process\.env\.TYPEDCODE_TRUST_BETA_KEYS\)/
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

  it('does not pass either variable to the production build, which runs only for the production environment', () => {
    const [body, ...rest] = stepBodies(readWorkflow('publish-app.yml'), 'Build (production API)');

    assert.ok(body, 'publish-app.yml に Build (production API) の step が無い');
    assert.equal(rest.length, 0);
    assert.match(body, /^ {8}if: .*inputs\.environment == 'production'/m);
    assert.doesNotMatch(body, /TYPEDCODE_TRUST_STAGING_KEYS|TYPEDCODE_TRUST_BETA_KEYS/);
    assert.doesNotMatch(readWorkflow('deploy.yml'), /- name: Build \(production API\)/);
  });

  it('passes only the staging variable to every build that talks to the staging API (staging publish and PR preview)', () => {
    const publish = stepBodies(readWorkflow('publish-app.yml'), 'Build (staging API)');
    const preview = stepBodies(readWorkflow('deploy.yml'), 'Build (staging API)');

    assert.equal(publish.length, 1, 'staging への公開のビルドは publish-app.yml の 1 つ');
    assert.equal(preview.length, 1, 'PR プレビューのビルドは deploy.yml の build-preview の 1 つ');
    assert.match(
      publish[0],
      /^ {8}if: inputs\.app != 'workers' && \(inputs\.environment == 'dev' \|\| inputs\.environment == 'staging'\)$/m
    );
    for (const body of [...publish, ...preview]) {
      assert.match(body, /TYPEDCODE_TRUST_STAGING_KEYS: 'true'/);
      assert.doesNotMatch(body, /TYPEDCODE_TRUST_BETA_KEYS/);
    }
  });

  it('passes only the beta variable to the beta build, which runs only for the beta environment', () => {
    const [body, ...rest] = stepBodies(readWorkflow('publish-app.yml'), 'Build (beta API)');

    assert.ok(body, 'publish-app.yml に Build (beta API) の step が無い');
    assert.equal(rest.length, 0);
    assert.match(body, /^ {8}if: .*inputs\.environment == 'beta'/m);
    assert.match(body, /TYPEDCODE_TRUST_BETA_KEYS: 'true'/);
    assert.doesNotMatch(body, /TYPEDCODE_TRUST_STAGING_KEYS/);
    assert.doesNotMatch(readWorkflow('deploy.yml'), /- name: Build \(beta API\)/);
  });
});
