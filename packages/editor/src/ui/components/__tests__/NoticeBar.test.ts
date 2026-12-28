// @vitest-environment happy-dom
/**
 * 続いている間ずっと出しておく知らせの帯 (#1559): 帯は 1 本で、いちばん大事な知らせだけを短い文で出す。残りは件数にまとめ、
 * 全文と操作は一覧で開く。締め出さず、移るリンクも無い (SEB の外 #1054、入力条件を確かめられない #1322)。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hideNotice, markPrimary, noticeActions, noticeButton, showNotice, type NoticeName } from '../NoticeBar.js';

const byId = (id: string) => document.getElementById(id)!;
const bar = () => byId('notice-bar');
const action = () => byId('notice-bar-action');
const toggle = () => byId('notice-list-toggle');
const list = () => byId('notice-list');
const listed = () => [...list().children].map((el) => (el as HTMLElement).dataset.banner);
/** 帯にも出すボタンを 1 つ持つ知らせを出す */
const withButton = (name: NoticeName, onClick: () => void = () => {}) =>
  showNotice(name, (notice) =>
    notice.append(noticeActions(markPrimary(noticeButton('go', 'exam.enterFullscreen', onClick))))
  );

beforeEach(() => {
  document.body.innerHTML =
    '<div id="app"><header class="beta-notice"></header><div class="main-layout"></div></div><button id="outside"></button>';
});

describe('the bar', () => {
  it('is one region right above the workbench, named by its message, however many notices there are', () => {
    showNotice('input-conditions-unknown');
    showNotice('seb-outside');
    showNotice('seb-outside');
    expect(document.querySelector('#app > #notice-bar + .main-layout')).not.toBeNull();
    expect(document.querySelectorAll('#app > *')).toHaveLength(3);
    expect(byId(bar().getAttribute('aria-labelledby')!).textContent).toMatch(/\S/);
    expect(document.querySelectorAll('[data-banner="seb-outside"]')).toHaveLength(1);
    expect(document.querySelectorAll('#notice-bar a')).toHaveLength(0);
  });

  it('shows the most important notice, whatever was added first, and moves on to the next when it ends', () => {
    for (const name of ['screen-share-opt-out', 'seb-outside', 'fullscreen-warning', 'save-failed'] as const) {
      showNotice(name);
    }
    expect(listed()).toEqual(['save-failed', 'seb-outside', 'fullscreen-warning', 'screen-share-opt-out']);
    const texts = new Set<string>();
    for (const name of listed()) {
      expect(bar().dataset.top).toBe(name);
      texts.add(byId('notice-bar-text').textContent!);
      hideNotice(name as NoticeName);
    }
    expect(texts.size).toBe(4);
    expect(bar().hidden).toBe(true);
    expect(bar().dataset.top).toBeUndefined();
    showNotice('seb-outside');
    expect(bar().hidden).toBe(false);
  });

  it('offers the main button of the notice on top without opening the list', () => {
    const share = vi.fn();
    const fullscreen = vi.fn();
    withButton('screen-share-opt-out', share);
    withButton('fullscreen-warning', fullscreen);
    expect(action().hidden).toBe(false);
    action().click();
    expect(fullscreen).toHaveBeenCalledOnce();
    expect(share).not.toHaveBeenCalled();
    showNotice('seb-outside');
    expect(action().hidden).toBe(true);
  });

  it('does nothing while the main button is busy', () => {
    const share = vi.fn();
    withButton('screen-share-opt-out', share);
    list().querySelector('button')!.disabled = true;
    action().click();
    expect(share).not.toHaveBeenCalled();
  });
});

describe('the list', () => {
  it('is offered only when the bar does not say everything, with the number of the other notices', () => {
    showNotice('screen-share-opt-out');
    expect(toggle().hidden).toBe(true);
    showNotice('fullscreen-warning');
    expect(toggle().hidden).toBe(false);
    expect(toggle().textContent).toContain('1');
    hideNotice('fullscreen-warning');
    showNotice('seb-outside');
    hideNotice('screen-share-opt-out');
    expect(toggle().hidden).toBe(false);
    expect(toggle().textContent).not.toMatch(/\d/);
  });

  it.each([
    ['the button', () => toggle().click()],
    ['a click elsewhere', () => byId('outside').click()],
    ['Escape', () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))],
    ['the end of the last notice', () => hideNotice('seb-outside')],
  ])('closes with %s', (_, close) => {
    showNotice('seb-outside');
    expect(list().hidden).toBe(true);
    toggle().click();
    expect(list().hidden).toBe(false);
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    close();
    expect(list().hidden).toBe(true);
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
  });

  it('stays open, and keeps the focus in the bar, when a button closes its own notice', () => {
    showNotice('seb-outside');
    withButton('external-text-refused', () => hideNotice('external-text-refused'));
    showNotice('fullscreen-warning');
    toggle().click();
    const button = list().querySelector('button')!;
    button.focus();
    button.click();
    expect(listed()).toEqual(['seb-outside', 'fullscreen-warning']);
    expect(list().hidden).toBe(false);
    expect(document.activeElement).toBe(toggle());
  });

  it('returns the focus to its button on Escape, and leaves a focus outside the bar alone', () => {
    showNotice('seb-outside');
    withButton('fullscreen-warning');
    toggle().click();
    list().querySelector('button')!.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.activeElement).toBe(toggle());
    toggle().click();
    byId('outside').focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(document.activeElement).toBe(byId('outside'));
  });
});

describe.each(['seb-outside', 'input-conditions-unknown'] as const)('%s', (name) => {
  it('offers no way to close the notice or to leave the page', () => {
    expect(showNotice(name).querySelectorAll('button, a')).toHaveLength(0);
    expect(action().hidden).toBe(true);
  });
});
