// @vitest-environment happy-dom
/**
 * About の骨組み (#1339)。渡した文言と項目がそのまま出ることと、アプリごとの開閉のクラス・外部リンクの印を見る。
 * 項目の中身と、閉じる経路の網羅は editor と検証 Web の `AboutDialog.test.ts` が見る。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatAboutDate, openAboutDialog, type AboutDialogContent } from '../aboutDialog.js';

const CONTENT: AboutDialogContent = {
  appName: 'Some App',
  version: 'v1.0.0 <beta>',
  author: { name: '@someone', url: 'https://example.test/someone' },
  rows: [
    { label: 'Version', value: '<b>1.0.0</b>' },
    { label: 'Formats', value: ['one', 'two'] },
    { label: 'Commit', value: { text: 'abc1234', href: 'https://example.test/commit/abc1234' } },
  ],
  repository: { label: 'Source', url: 'https://example.test/repo' },
  closeLabel: 'Close it',
};

const overlay = (): HTMLElement | null => document.querySelector('.modal-overlay');
const dialog = (): HTMLElement => document.querySelector<HTMLElement>('.modal-overlay > .modal-dialog.modal-about')!;
const closeBtn = (): HTMLElement => dialog().querySelector<HTMLElement>('.modal-close-btn')!;
const pressEscape = (): void => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  pressEscape();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('openAboutDialog', () => {
  it('shows the given texts as plain text, never as HTML', () => {
    openAboutDialog(CONTENT);
    expect(dialog().querySelector('.about-app-name')?.textContent).toBe('Some App');
    expect(dialog().querySelector('.about-version')?.textContent).toBe('v1.0.0 <beta>');
    expect(dialog().querySelector('.about-info-value')?.textContent).toBe('<b>1.0.0</b>');
    expect(closeBtn().getAttribute('aria-label')).toBe('Close it');
  });

  it('puts each entry of a list value on its own line', () => {
    openAboutDialog(CONTENT);
    expect(dialog().querySelectorAll('.about-info-value')[1]?.innerHTML).toBe('one<br>two');
  });

  it('opens every link in a new tab without handing over the opener', () => {
    openAboutDialog(CONTENT);
    const links = [...dialog().querySelectorAll('a')];
    expect(links.map((a) => [a.getAttribute('href'), a.textContent])).toEqual([
      ['https://example.test/someone', ' @someone'],
      ['https://example.test/commit/abc1234', 'abc1234'],
      ['https://example.test/repo', ' Source'],
    ]);
    expect(links.every((a) => a.target === '_blank' && a.rel === 'noopener noreferrer')).toBe(true);
  });

  it('marks only the author and the repository as page exits, and only when asked', () => {
    openAboutDialog(CONTENT);
    expect(dialog().querySelectorAll('[data-page-exit]')).toHaveLength(0);
    pressEscape();
    vi.advanceTimersByTime(200);
    openAboutDialog(CONTENT, { markPageExits: true });
    expect([...dialog().querySelectorAll('[data-page-exit]')].map((el) => el.className)).toEqual([
      'about-author',
      'about-links',
    ]);
  });

  it('is a dialog named by the app name that holds the focus, unless focus management is turned off', () => {
    openAboutDialog(CONTENT);
    expect(dialog().getAttribute('role')).toBe('dialog');
    expect(document.getElementById(dialog().getAttribute('aria-labelledby')!)?.textContent).toBe('Some App');
    expect(document.activeElement).toBe(closeBtn());
    pressEscape();
    vi.advanceTimersByTime(200);
    openAboutDialog(CONTENT, { manageFocus: false });
    expect(dialog().hasAttribute('role')).toBe(false);
    expect(dialog().contains(document.activeElement)).toBe(false);
  });

  it('fades out by adding hidden, or by dropping the open class when the app gives one, and then leaves the DOM', () => {
    openAboutDialog(CONTENT);
    const byHidden = overlay()!;
    closeBtn().click();
    expect(byHidden.className).toBe('modal-overlay hidden');
    vi.advanceTimersByTime(200);
    expect(overlay()).toBeNull();

    openAboutDialog(CONTENT, { openClassName: 'visible' });
    const byOpenClass = overlay()!;
    expect(byOpenClass.className).toBe('modal-overlay visible');
    byOpenClass.click();
    expect(byOpenClass.className).toBe('modal-overlay');
    vi.advanceTimersByTime(200);
    expect(overlay()).toBeNull();
  });

  it('stays open when the click lands inside the dialog', () => {
    openAboutDialog(CONTENT);
    dialog().click();
    vi.advanceTimersByTime(200);
    expect(overlay()).not.toBeNull();
  });
});

describe('formatAboutDate', () => {
  it('formats an ISO date for the locale and shows a dash when there is none', () => {
    expect(formatAboutDate('2027-02-03T04:05:06Z', 'en')).toContain('2027');
    expect(formatAboutDate('', 'en')).toBe('-');
  });
});
