/**
 * scripts/dev-redirect.mjs (editor の dev サーバの `/verify` と `/author` のリダイレクト先。#829 / #807) の検証。
 * 実行: `node --test scripts/dev-redirect.test.mjs` (CI は deploy.yml の check job が scripts/*.test.mjs を回す)。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { appRedirectLocation, authorRedirectLocation, verifyRedirectLocation } from './dev-redirect.mjs';

describe('verifyRedirectLocation', () => {
  it('sends /verify/ to the root of the verify dev server', () => {
    assert.equal(verifyRedirectLocation('/verify/', 'localhost:5173', 5174), 'http://localhost:5174/');
  });

  it('sends /verify without a trailing slash to the root of the verify dev server', () => {
    assert.equal(verifyRedirectLocation('/verify', 'localhost:5173', 5174), 'http://localhost:5174/');
  });

  it('keeps the rest of the path after /verify', () => {
    assert.equal(
      verifyRedirectLocation('/verify/src/main.ts', 'localhost:5173', 5174),
      'http://localhost:5174/src/main.ts'
    );
  });

  it('keeps the query string', () => {
    assert.equal(
      verifyRedirectLocation('/verify/?mode=fast&x=1', 'localhost:5173', 5174),
      'http://localhost:5174/?mode=fast&x=1'
    );
    assert.equal(
      verifyRedirectLocation('/verify?mode=fast', 'localhost:5173', 5174),
      'http://localhost:5174/?mode=fast'
    );
  });

  it('follows the host name the request was made to', () => {
    assert.equal(verifyRedirectLocation('/verify/', '127.0.0.1:5183', 5184), 'http://127.0.0.1:5184/');
    assert.equal(verifyRedirectLocation('/verify/', 'devbox.local:5173', 5174), 'http://devbox.local:5174/');
    assert.equal(verifyRedirectLocation('/verify/', '[::1]:5173', 5174), 'http://[::1]:5174/');
    assert.equal(verifyRedirectLocation('/verify/', 'devbox.local', 5174), 'http://devbox.local:5174/');
  });

  it('falls back to localhost when the Host header is missing or malformed', () => {
    assert.equal(verifyRedirectLocation('/verify/', undefined, 5174), 'http://localhost:5174/');
    assert.equal(verifyRedirectLocation('/verify/', '', 5174), 'http://localhost:5174/');
    assert.equal(verifyRedirectLocation('/verify/', 'evil.example/path:1', 5174), 'http://localhost:5174/');
  });

  it('leaves paths that only start with /verify, and other paths, alone', () => {
    for (const url of ['/verifyfoo', '/verify-old/', '/', '/author', '/src/verify/x.ts', undefined]) {
      assert.equal(verifyRedirectLocation(url, 'localhost:5173', 5174), null, String(url));
    }
  });
});

describe('authorRedirectLocation', () => {
  it('sends /author to the root of the author dev server', () => {
    assert.equal(authorRedirectLocation('/author', 'localhost:5173', 5175), 'http://localhost:5175/');
    assert.equal(authorRedirectLocation('/author/', 'localhost:5173', 5175), 'http://localhost:5175/');
  });

  it('keeps the rest of the path and the query string after /author', () => {
    assert.equal(
      authorRedirectLocation('/author/src/main.ts', 'localhost:5173', 5175),
      'http://localhost:5175/src/main.ts'
    );
    assert.equal(authorRedirectLocation('/author?lang=en', '127.0.0.1:5183', 5185), 'http://127.0.0.1:5185/?lang=en');
  });

  it('leaves paths that only start with /author, and the verify paths, alone', () => {
    for (const url of ['/authorize', '/author.html', '/author-assets/x.js', '/verify/', '/', undefined]) {
      assert.equal(authorRedirectLocation(url, 'localhost:5173', 5175), null, String(url));
    }
  });
});

describe('appRedirectLocation', () => {
  const ports = { verify: 5174, author: 5175 };

  it('routes /verify and /author to their own dev servers', () => {
    assert.equal(appRedirectLocation('/verify/', 'localhost:5173', ports), 'http://localhost:5174/');
    assert.equal(appRedirectLocation('/author', 'localhost:5173', ports), 'http://localhost:5175/');
  });

  it('returns null for the editor own paths', () => {
    for (const url of ['/', '/casual', '/class', '/exam', '/src/main.ts', '/verifyfoo', '/authorize']) {
      assert.equal(appRedirectLocation(url, 'localhost:5173', ports), null, url);
    }
  });
});
