/**
 * scripts/pages-redirects.mjs (editor の origin の旧入口 `/verify`・`/author` を、別の origin のアプリへ転送する規則。#857 / #858) の検証。
 * 実行: `node --test scripts/pages-redirects.test.mjs`
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { legacyRedirectTarget, renderPagesRedirects } from './pages-redirects.mjs';

const VERIFY = 'https://verify.typedcode.dev';
const AUTHOR = 'https://author.typedcode.dev';
const ORIGINS = { verify: VERIFY, author: AUTHOR };

describe('renderPagesRedirects', () => {
  it('sends /verify and /author (and /author.html) to their app roots and the subpaths to the same path there, with 302', () => {
    assert.equal(
      renderPagesRedirects(ORIGINS),
      [
        '/verify  https://verify.typedcode.dev/ 302',
        '/verify/*  https://verify.typedcode.dev/:splat 302',
        '/author  https://author.typedcode.dev/ 302',
        '/author.html  https://author.typedcode.dev/ 302',
        '/author/*  https://author.typedcode.dev/:splat 302',
        '',
      ].join('\n')
    );
  });

  it('refuses a target that is not a bare http(s) origin, naming the app', () => {
    for (const bad of [
      'https://verify.typedcode.dev/',
      'https://verify.typedcode.dev/x',
      'verify.typedcode.dev',
      'ftp://v.test',
    ]) {
      assert.throws(() => renderPagesRedirects({ ...ORIGINS, verify: bad }), /verify origin/, bad);
      assert.throws(() => renderPagesRedirects({ ...ORIGINS, author: bad }), /author origin/, bad);
    }
    assert.throws(() => renderPagesRedirects({ verify: VERIFY }), /author origin/);
  });
});

describe('legacyRedirectTarget', () => {
  it('sends /verify and /verify/ to the verify root', () => {
    assert.equal(legacyRedirectTarget('/verify', ORIGINS), `${VERIFY}/`);
    assert.equal(legacyRedirectTarget('/verify/', ORIGINS), `${VERIFY}/`);
  });

  it('sends /author, /author/ and the old /author.html to the author root (#858)', () => {
    assert.equal(legacyRedirectTarget('/author', ORIGINS), `${AUTHOR}/`);
    assert.equal(legacyRedirectTarget('/author/', ORIGINS), `${AUTHOR}/`);
    assert.equal(legacyRedirectTarget('/author.html', ORIGINS), `${AUTHOR}/`);
  });

  it('keeps the rest of the path and the query', () => {
    assert.equal(legacyRedirectTarget('/verify/?mode=fast', ORIGINS), `${VERIFY}/?mode=fast`);
    assert.equal(legacyRedirectTarget('/verify?x=1&y=2', ORIGINS), `${VERIFY}/?x=1&y=2`);
    assert.equal(legacyRedirectTarget('/verify/assets/main-1.js', ORIGINS), `${VERIFY}/assets/main-1.js`);
    assert.equal(legacyRedirectTarget('/verify/index.html?mode=full#top', ORIGINS), `${VERIFY}/index.html?mode=full`);
    assert.equal(legacyRedirectTarget('/author?lang=en', ORIGINS), `${AUTHOR}/?lang=en`);
    assert.equal(legacyRedirectTarget('/author.html?lang=en#x', ORIGINS), `${AUTHOR}/?lang=en`);
    assert.equal(legacyRedirectTarget('/author/x?q=1', ORIGINS), `${AUTHOR}/x?q=1`);
  });

  it('leaves other paths alone, including ones that only start with /verify or /author', () => {
    for (const url of [
      '/',
      '/casual',
      '/verifyfoo',
      '/verify-x/',
      '/authorfoo',
      '/authorize',
      '/author-assets/x.js',
      '/author.htmlx',
      '/assets/verify.js',
      '/assets/author.js',
      undefined,
      '',
    ]) {
      assert.equal(legacyRedirectTarget(url, ORIGINS), null, String(url));
    }
  });
});
