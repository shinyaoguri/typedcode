// @vitest-environment happy-dom
/**
 * beta のビルドの印を titlebar に出すか (#1103)。ビルドが埋め込む定数 (`__APP_VERSION__`・`__STABLE_APP_URL__`) を差し替えて、
 * beta・正式版・版の指定なしの 3 通りを見る。全部のモードと作業スペースの画面で出ることは e2e の beta-notice.spec.ts が見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderBetaNotice } from '../BetaNotice.js';

const NOTICE = '[data-release-channel]';

function stubBuild(version: string): void {
  vi.stubGlobal('__APP_VERSION__', version);
  vi.stubGlobal('__STABLE_APP_URL__', 'https://stable.example.test/');
}

beforeEach(() => {
  document.body.innerHTML =
    '<header class="titlebar"><div class="titlebar-left"></div><div class="titlebar-clock"></div></header>';
});
afterEach(() => vi.unstubAllGlobals());

describe('renderBetaNotice (editor)', () => {
  it('puts the notice in the titlebar right after the left end on a beta build', () => {
    stubBuild('2027.2.0-beta.1');
    const notice = renderBetaNotice(true);
    expect(notice?.dataset.releaseChannel).toBe('beta');
    expect(document.querySelector('.titlebar-left + [data-release-channel="beta"]')).toBe(notice);
  });

  it('links to the stable editor that the build names', () => {
    stubBuild('2027.2.0-beta.1');
    renderBetaNotice(true);
    expect(document.querySelector(`${NOTICE} a`)?.getAttribute('href')).toBe('https://stable.example.test/');
  });

  it('shows the notice without the link where page exits are hidden, as in Safe Exam Browser, which has no way back', () => {
    stubBuild('2027.2.0-beta.1');
    const notice = renderBetaNotice(false);
    expect(notice?.isConnected).toBe(true);
    expect(document.querySelector(`${NOTICE} a`)).toBeNull();
  });

  it.each(['2027.2.0', 'dev+abc1234', 'dev'])('puts nothing in the DOM on a %s build', (version) => {
    stubBuild(version);
    const before = document.body.innerHTML;
    expect(renderBetaNotice(true)).toBeNull();
    expect(document.body.innerHTML).toBe(before);
  });
});
