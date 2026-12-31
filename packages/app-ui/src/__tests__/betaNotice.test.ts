// @vitest-environment happy-dom
/**
 * beta のビルドの印 (#1103) の中身。beta のビルドかの判定と 置き方は、editor・`/author`・検証 Web の側のテストが見る。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { addBetaNotice, type BetaNoticeContent } from '../betaNotice.js';

const CONTENT = {
  badge: 'BETA',
  message: 'Trial version.',
  stableLink: { href: 'https://stable.example.test/', label: 'Open the stable version' },
};

const createBetaNotice = (content: BetaNoticeContent) => addBetaNotice(document.body, content);

beforeEach(() => {
  document.body.innerHTML = '<header class="titlebar"></header><main></main>';
});

describe('addBetaNotice', () => {
  it('shows the badge, the message and the link in this order, and names the channel in data-release-channel', () => {
    const notice = createBetaNotice(CONTENT);
    expect([...notice.children].map((el) => el.textContent)).toEqual([
      'BETA',
      'Trial version.',
      'Open the stable version',
    ]);
    expect(notice.dataset.releaseChannel).toBe('beta');
  });

  it('opens the stable version in a new tab so that the current page is not left', () => {
    const link = createBetaNotice(CONTENT).querySelector<HTMLAnchorElement>('a[data-action="open-stable"]')!;
    expect(link.getAttribute('href')).toBe('https://stable.example.test/');
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
  });

  it('keeps the badge and the message without any link when there is no stable link', () => {
    const notice = createBetaNotice({ ...CONTENT, stableLink: null });
    expect([...notice.children].map((el) => el.textContent)).toEqual(['BETA', 'Trial version.']);
    expect(notice.querySelector('a')).toBeNull();
  });

  it('is a named strip right above the title bar (#1636)', () => {
    const notice = createBetaNotice(CONTENT);
    expect(document.querySelector('.titlebar')!.previousElementSibling).toBe(notice);
    expect([notice.tagName, notice.getAttribute('aria-label')]).toEqual(['SECTION', 'BETA']);
  });

  it('has no control to dismiss it', () => {
    expect(createBetaNotice(CONTENT).querySelector('button, [role="button"]')).toBeNull();
  });
});
