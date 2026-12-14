/**
 * scripts/pages-redirects.mjs (editor の origin の `/verify` を verify の origin へ転送する規則。#857) の検証。
 * 実行: `node --test scripts/pages-redirects.test.mjs`
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderVerifyRedirects, verifyRedirectTarget } from './pages-redirects.mjs';

const ORIGIN = 'https://verify.typedcode.dev';

describe('renderVerifyRedirects', () => {
  it('sends /verify to the verify root and /verify/* to the same path there, with 302', () => {
    assert.equal(
      renderVerifyRedirects(ORIGIN),
      '/verify  https://verify.typedcode.dev/ 302\n/verify/*  https://verify.typedcode.dev/:splat 302\n'
    );
  });

  it('refuses a target that is not a bare http(s) origin', () => {
    for (const bad of [
      'https://verify.typedcode.dev/',
      'https://verify.typedcode.dev/x',
      'verify.typedcode.dev',
      'ftp://v.test',
    ]) {
      assert.throws(() => renderVerifyRedirects(bad), /verify origin/, bad);
    }
  });
});

describe('verifyRedirectTarget', () => {
  it('sends /verify and /verify/ to the verify root', () => {
    assert.equal(verifyRedirectTarget('/verify', ORIGIN), `${ORIGIN}/`);
    assert.equal(verifyRedirectTarget('/verify/', ORIGIN), `${ORIGIN}/`);
  });

  it('keeps the rest of the path and the query', () => {
    assert.equal(verifyRedirectTarget('/verify/?mode=fast', ORIGIN), `${ORIGIN}/?mode=fast`);
    assert.equal(verifyRedirectTarget('/verify?x=1&y=2', ORIGIN), `${ORIGIN}/?x=1&y=2`);
    assert.equal(verifyRedirectTarget('/verify/assets/main-1.js', ORIGIN), `${ORIGIN}/assets/main-1.js`);
    assert.equal(verifyRedirectTarget('/verify/index.html?mode=full#top', ORIGIN), `${ORIGIN}/index.html?mode=full`);
  });

  it('leaves other paths alone, including ones that only start with /verify', () => {
    for (const url of ['/', '/casual', '/verifyfoo', '/verify-x/', '/author', '/assets/verify.js', undefined, '']) {
      assert.equal(verifyRedirectTarget(url, ORIGIN), null, String(url));
    }
  });
});
