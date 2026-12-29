/** SEB の記録の nonce を URL に出し入れする関数 (#1052) */
import { describe, expect, it } from 'vitest';
import { withSebNonce, withoutSebNonce } from '../sebNonceUrl.js';

const NONCE = 'eyJhIjoxfQ.c2ln_-';

describe('withSebNonce / withoutSebNonce', () => {
  it.each([
    'https://a.test/seb/w/exam/e1',
    'https://a.test/seb/w/exam/e1#top?x=1',
    // URLSearchParams で書き直すと変わる書き方
    'https://a.test/p?q=a+b%20c&empty&x=%7E#frag',
  ])('adds one nonce to %s and gives back the exact original when it is removed', (url) => {
    const added = withSebNonce(url, NONCE);

    expect(new URL(added).searchParams.getAll('sebNonce')).toEqual([NONCE]);
    expect(new URL(added).hash).toBe(new URL(url).hash);
    expect(withoutSebNonce(added)).toBe(url);
  });

  it('replaces a nonce left in the URL instead of adding a second one', () => {
    expect(withSebNonce('https://a.test/p?sebNonce=old&q=1', NONCE)).toBe(`https://a.test/p?q=1&sebNonce=${NONCE}`);
  });

  it('removes every spelling of the parameter that the server reads as the nonce', () => {
    expect(withoutSebNonce('https://a.test/p?sebNonce=a&q=1&seb%4Eonce=b&sebNonce')).toBe('https://a.test/p?q=1');
  });

  it('leaves a URL without the nonce untouched, including a similar parameter name', () => {
    for (const url of ['https://a.test/p?', 'https://a.test/p?xsebNonce=1&nonce=2', 'https://a.test/p#?sebNonce=1']) {
      expect(withoutSebNonce(url)).toBe(url);
    }
  });
});
