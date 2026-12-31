// @vitest-environment happy-dom
/**
 * beta のビルドの印をタイトルバーの上の帯に出すか (#1103)。ビルドが埋め込む定数 (`__APP_VERSION__`・`__STABLE_APP_URL__`) を
 * 差し替えて、beta・正式版・版の指定なしの 3 通りを、実際の index.html の上で見る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderBetaNotice } from '../BetaNotice.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

function stubBuild(version: string): void {
  vi.stubGlobal('__APP_VERSION__', version);
  vi.stubGlobal('__STABLE_APP_URL__', 'https://stable.example.test/');
}

beforeEach(mountVerifyIndexHtml);
afterEach(() => vi.unstubAllGlobals());

describe('renderBetaNotice (verify)', () => {
  it('puts the notice above the title bar on a beta build', () => {
    stubBuild('2027.2.0-beta.1');
    const notice = renderBetaNotice();
    expect(notice?.dataset.releaseChannel).toBe('beta');
    expect(document.querySelector('.titlebar')!.previousElementSibling).toBe(notice);
  });

  it('shows the badge and the message before the link', () => {
    stubBuild('2027.2.0-beta.1');
    const texts = [...renderBetaNotice()!.children].map((el) => el.textContent?.trim());
    expect(texts).toHaveLength(3);
    expect(texts[0]).toBe('BETA');
    expect(texts.every(Boolean)).toBe(true);
  });

  it('opens the stable verify in a new tab so that the loaded files are not left', () => {
    stubBuild('2027.2.0-beta.1');
    const link = renderBetaNotice()!.querySelector<HTMLAnchorElement>('a[data-action="open-stable"]')!;
    expect(link.getAttribute('href')).toBe('https://stable.example.test/');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
  });

  it.each(['2027.2.0', 'dev+abc1234', 'dev'])('puts nothing in the DOM on a %s build', (version) => {
    stubBuild(version);
    const before = document.body.innerHTML;
    expect(renderBetaNotice()).toBeNull();
    expect(document.body.innerHTML).toBe(before);
  });
});
