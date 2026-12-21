// @vitest-environment happy-dom
/**
 * beta のビルドの印を作問画面の titlebar に出すか (#1103)。ビルドが埋め込む定数 (`__APP_VERSION__`・`__STABLE_APP_URL__`) を
 * 差し替えて、beta・正式版・版の指定なしの 3 通りを見る。実際の画面で出ることは e2e の beta-notice.spec.ts が見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderBetaNotice } from '../betaNotice.js';

function stubBuild(version: string): void {
  vi.stubGlobal('__APP_VERSION__', version);
  vi.stubGlobal('__STABLE_APP_URL__', 'https://stable.example.test/');
}

beforeEach(() => {
  document.body.innerHTML = '<header class="titlebar"><div class="titlebar-left"></div></header>';
});
afterEach(() => vi.unstubAllGlobals());

describe('renderBetaNotice (author)', () => {
  it('puts the notice with a link to the stable author in the titlebar on a beta build', () => {
    stubBuild('2027.2.0-beta.1');
    const notice = renderBetaNotice(document.body);
    expect(document.querySelector('.titlebar-left + [data-release-channel="beta"]')).toBe(notice);
    expect(notice?.querySelector('a')?.getAttribute('href')).toBe('https://stable.example.test/');
  });

  it.each(['2027.2.0', 'dev+abc1234', 'dev'])('puts nothing in the DOM on a %s build', (version) => {
    stubBuild(version);
    const before = document.body.innerHTML;
    expect(renderBetaNotice(document.body)).toBeNull();
    expect(document.body.innerHTML).toBe(before);
  });
});
