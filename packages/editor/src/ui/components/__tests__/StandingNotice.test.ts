// @vitest-environment happy-dom
/**
 * 試験の条件についての常時の帯 (SEB の外 #1054、入力条件を確かめられない #1322)。締め出さず (閉じるボタンも、移るリンクも
 * 無い)、画面の上端に種類ごとに 1 つだけ出す。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { showStandingNotice } from '../StandingNotice.js';

beforeEach(() => {
  document.body.innerHTML = '<div id="app"><header class="beta-notice"></header><main></main></div>';
});

describe.each(['seb-outside', 'input-conditions-unknown'] as const)('showStandingNotice(%s)', (name) => {
  const selector = `[data-banner="${name}"]`;

  it('puts the notice right after the beta notice as a region named by its message', () => {
    const banner = showStandingNotice(name);
    expect(document.querySelector(`.beta-notice + ${selector}`)).toBe(banner);
    const message = document.getElementById(banner.getAttribute('aria-labelledby')!);
    expect(banner.contains(message)).toBe(true);
    expect(message?.textContent?.trim()).not.toBe('');
  });

  it('offers no way to close the notice or to leave the page', () => {
    expect(showStandingNotice(name).querySelectorAll('button, a')).toHaveLength(0);
  });

  it('shows the notice only once however often it is asked for', () => {
    const first = showStandingNotice(name);
    expect(showStandingNotice(name)).toBe(first);
    expect(document.querySelectorAll(selector)).toHaveLength(1);
  });
});

it('keeps two different notices side by side with their own messages', () => {
  const messages = [showStandingNotice('seb-outside'), showStandingNotice('input-conditions-unknown')].map((banner) =>
    banner.textContent?.trim()
  );
  expect(document.querySelectorAll('[data-banner]')).toHaveLength(2);
  expect(new Set(messages).size).toBe(2);
});
