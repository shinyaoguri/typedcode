// @vitest-environment happy-dom
/**
 * SEB で受ける指定の試験を SEB の外で開いたときの常時の警告 (#1054)。締め出さず (閉じるボタンも、移るリンクも無い)、
 * titlebar の直後に 1 つだけ出す。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { showSebOutsideNotice } from '../SebOutsideNotice.js';

const BANNER = '[data-banner="seb-outside"]';

beforeEach(() => {
  document.body.innerHTML = '<div id="app"><header class="titlebar"></header><main></main></div>';
});

describe('showSebOutsideNotice', () => {
  it('puts the warning right after the titlebar as a named region', () => {
    const banner = showSebOutsideNotice();
    expect(document.querySelector(`.titlebar + ${BANNER}`)).toBe(banner);
    expect(banner.getAttribute('aria-labelledby')).toBe('seb-outside-banner-text');
    expect(document.getElementById('seb-outside-banner-text')?.textContent?.trim()).not.toBe('');
  });

  it('offers no way to close the warning or to leave the page', () => {
    const banner = showSebOutsideNotice();
    expect(banner.querySelectorAll('button, a')).toHaveLength(0);
  });

  it('shows the warning only once however often it is asked for', () => {
    const first = showSebOutsideNotice();
    expect(showSebOutsideNotice()).toBe(first);
    expect(document.querySelectorAll(BANNER)).toHaveLength(1);
  });
});
