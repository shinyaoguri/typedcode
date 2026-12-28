// @vitest-environment happy-dom
/**
 * 通知 (`showNotification`) を読み上げソフトに伝える領域 (`#notification-announce`) のテスト (#1232)。
 *
 * 目に見える通知は隠れている間アクセシビリティツリーから外れるので、読み上げは、いつもツリーにある別の領域が担う。
 * index.html の本文と、領域を見えなくしている CSS をそのまま読み、領域の文の移り変わりを仮想時計で見る。
 * 実ブラウザのアクセシビリティツリーでの確認は `packages/e2e/tests/state-contract.spec.ts`。
 */

import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../i18n/index.js', () => ({ t: (key: string) => key }));
vi.mock('../../ui/components/LogViewer.js', () => ({ LogViewer: class {} }));

const { notificationDurationMs } = await import('../notificationDuration.js');
const { showMergedNotification, showNotification } = await import('../AppHelpers.js');

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const body = /<body[^>]*>([\s\S]*)<\/body>/
  .exec(read('../../../index.html'))![1]!
  .replace(/<script[\s\S]*?<\/script>/g, '');
const css = ['../../../../app-ui/styles/utilities/_visually-hidden.css', '../../styles/components/_notifications.css']
  .map(read)
  .join('\n');

const region = (): HTMLElement => document.getElementById('notification-announce')!;
const notification = (): HTMLElement => document.getElementById('block-notification')!;

/** `ms` 進める間に領域に現れた文 (変わるたびに 1 つ。空にしてすぐ入れ直すと、変わったことにならない) */
function announcedWithin(ms: number): string[] {
  const seen: string[] = [];
  let last = region().textContent;
  for (let elapsed = 0; elapsed < ms; elapsed += 10) {
    vi.advanceTimersByTime(10);
    const text = region().textContent;
    if (text !== last && text) seen.push(text);
    last = text;
  }
  return seen;
}

beforeEach(() => {
  vi.useFakeTimers();
  document.head.innerHTML = `<style>${css}</style>`;
  document.body.innerHTML = body;
});

afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

describe('announcing a notification to screen readers (#1232)', () => {
  it('has one empty status region that is never hidden, even while no notification is shown', () => {
    expect(document.querySelectorAll('#notification-announce')).toHaveLength(1);
    expect(region().getAttribute('role')).toBe('status');
    expect(region().getAttribute('aria-live')).toBe('polite');
    expect(region().textContent).toBe('');
    expect(region().closest('.hidden, [hidden], [aria-hidden="true"]')).toBeNull();
    expect(getComputedStyle(region()).display).not.toBe('none');
    expect(getComputedStyle(region()).visibility).not.toBe('hidden');
  });

  it('puts the message in the region once', () => {
    showNotification('保存しました');

    expect(announcedWithin(1000)).toEqual(['保存しました']);
  });

  it('changes the region again when the same message is shown a second time', () => {
    showNotification('保存しました');
    const first = announcedWithin(1000);

    showNotification('保存しました');
    const second = announcedWithin(1000);

    expect([first, second]).toEqual([['保存しました'], ['保存しました']]);
  });

  // #1322: 続けて操作するたびに同じ理由を読み上げない
  it('does not announce a merged notification again while it is shown, but keeps it on screen longer', () => {
    const duration = notificationDurationMs('できません');
    showMergedNotification('できません', 'refused');
    const first = announcedWithin(duration - 100);
    showMergedNotification('できません', 'refused');
    const again = announcedWithin(duration - 100);

    expect([first, again]).toEqual([['できません'], []]);
    expect(notification().classList.contains('hidden')).toBe(false);

    vi.advanceTimersByTime(200);
    expect(notification().classList.contains('hidden')).toBe(true);
    expect(region().textContent).toBe('');
  });

  it('announces a merged notification again after it was hidden or another one replaced it', () => {
    showMergedNotification('できません', 'refused');
    vi.advanceTimersByTime(60_000);
    showMergedNotification('できません', 'refused');
    expect(announcedWithin(1000)).toEqual(['できません']);

    showNotification('保存しました');
    showMergedNotification('できません', 'refused');
    expect(announcedWithin(1000)).toEqual(['できません']);
  });

  it('announces only the later of two notifications shown back to back', () => {
    showNotification('1 つ目');
    // 1 つ目が領域に入る前
    const before = announcedWithin(50);

    showNotification('2 つ目');

    expect([...before, ...announcedWithin(1000)]).toEqual(['2 つ目']);
  });

  it('empties the region when the notification is hidden', () => {
    showNotification('保存しました');
    announcedWithin(1000);
    vi.advanceTimersByTime(10_000);

    expect(notification().classList.contains('hidden')).toBe(true);
    expect(region().textContent).toBe('');
  });

  it('keeps the visible notification out of the accessibility tree, so the message is not read twice', () => {
    showNotification('保存しました');

    expect(notification().textContent).toContain('保存しました');
    expect(notification().getAttribute('aria-hidden')).toBe('true');
  });
});
