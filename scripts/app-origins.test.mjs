/**
 * scripts/app-origins.mjs (相手のアプリの origin をビルドのときに決める。#857 / #858) の検証。
 * 実行: `node --test scripts/app-origins.test.mjs`
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { applyAppOrigin, resolveAppOrigin, revisionOrigin, stableAppUrl } from './app-origins.mjs';

describe('resolveAppOrigin', () => {
  it('uses the given URL normalized to its origin, dropping the path and the trailing slash', () => {
    const env = { VITE_VERIFY_URL: 'https://pr-12.typedcode-verify.pages.dev/some/path/' };
    assert.equal(resolveAppOrigin('verify', { env, dev: false }), 'https://pr-12.typedcode-verify.pages.dev');
    assert.equal(resolveAppOrigin('verify', { env, dev: true }), 'https://pr-12.typedcode-verify.pages.dev');
    assert.equal(
      resolveAppOrigin('editor', { env: { VITE_EDITOR_URL: ' http://localhost:4173 ' }, dev: false }),
      'http://localhost:4173'
    );
  });

  it('stops the build on a value that is not an http(s) URL', () => {
    assert.throws(
      () => resolveAppOrigin('verify', { env: { VITE_VERIFY_URL: 'verify.typedcode.dev' }, dev: false }),
      /VITE_VERIFY_URL is not a valid URL/
    );
    assert.throws(
      () => resolveAppOrigin('editor', { env: { VITE_EDITOR_URL: 'ftp://typedcode.dev' }, dev: true }),
      /VITE_EDITOR_URL must be http\(s\)/
    );
  });

  it('points the dev server at the local dev server of the other app, following the assigned port', () => {
    assert.equal(resolveAppOrigin('verify', { env: {}, dev: true }), 'http://localhost:5174');
    assert.equal(resolveAppOrigin('editor', { env: {}, dev: true }), 'http://localhost:5173');
    assert.equal(resolveAppOrigin('verify', { env: { VERIFY_PORT: '5184' }, dev: true }), 'http://localhost:5184');
    assert.equal(
      resolveAppOrigin('editor', { env: { EDITOR_PORT: '5183', VITE_EDITOR_URL: '' }, dev: true }),
      'http://localhost:5183'
    );
  });

  it('points a build without a value at the production origin, never at localhost', () => {
    assert.equal(
      resolveAppOrigin('verify', { env: { VERIFY_PORT: '5184' }, dev: false }),
      'https://verify.typedcode.dev'
    );
    assert.equal(resolveAppOrigin('editor', { env: { EDITOR_PORT: '5183' }, dev: false }), 'https://typedcode.dev');
  });

  // #858: author も別の origin。editor は旧入口 `/author` の転送先に使う
  it('resolves the author origin like the others: the given URL, the local author dev server, or author.typedcode.dev', () => {
    assert.equal(
      resolveAppOrigin('author', { env: { VITE_AUTHOR_URL: 'https://pr-7.typedcode-author.pages.dev/x' }, dev: false }),
      'https://pr-7.typedcode-author.pages.dev'
    );
    assert.equal(resolveAppOrigin('author', { env: {}, dev: true }), 'http://localhost:5175');
    assert.equal(resolveAppOrigin('author', { env: { AUTHOR_PORT: '5185' }, dev: true }), 'http://localhost:5185');
    assert.equal(
      resolveAppOrigin('author', { env: { AUTHOR_PORT: '5185' }, dev: false }),
      'https://author.typedcode.dev'
    );
    assert.throws(
      () => resolveAppOrigin('author', { env: { VITE_AUTHOR_URL: 'author.typedcode.dev' }, dev: false }),
      /VITE_AUTHOR_URL is not a valid URL/
    );
  });
});

describe('applyAppOrigin', () => {
  it('writes the resolved origin back to the env variable that Vite reads', () => {
    const env = { VITE_VERIFY_URL: 'https://verify.example.test/' };
    assert.equal(applyAppOrigin('verify', { env, dev: false }), 'https://verify.example.test');
    assert.equal(env.VITE_VERIFY_URL, 'https://verify.example.test');
    const empty = {};
    applyAppOrigin('editor', { env: empty, dev: false });
    assert.deepEqual(empty, { VITE_EDITOR_URL: 'https://typedcode.dev' });
  });
});

describe('revisionOrigin', () => {
  it('names the alias that publish-app.yml deploys for the commit (#1585)', () => {
    const commit = '4b17120f0123456789abcdef0123456789abcdef';
    assert.equal(revisionOrigin('editor', commit), 'https://rev-4b17120f0123.typedcode.pages.dev');
    assert.equal(revisionOrigin('verify', commit), 'https://rev-4b17120f0123.typedcode-verify.pages.dev');
    assert.equal(revisionOrigin('author', commit), 'https://rev-4b17120f0123.typedcode-author.pages.dev');
    const workflow = readFileSync(new URL('../.github/workflows/publish-app.yml', import.meta.url), 'utf8');
    assert.match(workflow, /run: echo "branch=rev-\$\{GITHUB_SHA:0:12\}" >> "\$GITHUB_OUTPUT"/);
  });
});

describe('stableAppUrl', () => {
  // beta のビルドは VITE_*_URL に beta 自身の URL を受け取る (publish-app.yml)。それを安定版として出さない (#1103)
  it('names the production entry of each app, whatever the build passes as VITE_*_URL', () => {
    const before = process.env.VITE_EDITOR_URL;
    process.env.VITE_EDITOR_URL = 'https://beta.typedcode.dev';
    try {
      assert.equal(stableAppUrl('editor'), 'https://typedcode.dev/');
      assert.equal(stableAppUrl('verify'), 'https://verify.typedcode.dev/');
      assert.equal(stableAppUrl('author'), 'https://author.typedcode.dev/');
    } finally {
      if (before === undefined) delete process.env.VITE_EDITOR_URL;
      else process.env.VITE_EDITOR_URL = before;
    }
  });
});
