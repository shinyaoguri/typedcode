// @vitest-environment happy-dom
/**
 * 試験中の「相談」の帯 (#1326 / ADR-1027): 保存の失敗をいちばん上に出し、日本語入力の途中では足さず、「監督者に見せる内容」に
 * 時刻・最後に保存できた時刻・試験の名前だけを出す。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExamNotices, type ExamNoticesOptions } from '../ExamNotices.js';
import type { ExamDeviation } from '../../../app/examDeviations.js';

const SEB: ExamDeviation = { reason: 'seb-outside', since: Date.UTC(2026, 11, 26, 1, 2, 3) };
const REFUSED: ExamDeviation = { reason: 'external-text-refused', since: Date.UTC(2026, 11, 26, 4, 5, 6) };
const INSERTED: ExamDeviation = { reason: 'external-text-inserted', since: Date.UTC(2026, 11, 26, 7, 8, 9) };
const NOW = new Date(Date.UTC(2026, 11, 26, 8, 0, 0));

const banners = () => [...document.querySelectorAll<HTMLElement>('[data-banner]')].map((el) => el.dataset.banner);
const inBanner = (name: string, selector: string) =>
  document.querySelector<HTMLElement>(`[data-banner="${name}"] ${selector}`);
const press = (name: string, action: string) => inBanner(name, `[data-action="${action}"]`)!.click();

function notices(options: Partial<ExamNoticesOptions> = {}): ExamNotices {
  return new ExamNotices({
    examName: 'midterm',
    onRecheck: () => true,
    onDismiss: () => {},
    onRescue: () => {},
    announce: () => {},
    now: () => NOW,
    ...options,
  });
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"><div class="main-layout"></div><main></main></div>';
});
afterEach(() => vi.unstubAllGlobals());

describe('which notices are shown', () => {
  it('puts a failed save above every other notice, whatever happened first', () => {
    const shown = notices();
    shown.setDeviations([REFUSED, INSERTED, SEB]);
    shown.setSaved('failed');
    expect(banners()).toEqual(['save-failed', 'seb-outside', 'external-text-inserted', 'external-text-refused']);
    expect(document.getElementById('notice-bar')!.dataset.top).toBe('save-failed');
  });

  it('removes a notice once its reason is gone', () => {
    const shown = notices();
    shown.setDeviations([REFUSED]);
    shown.setSaved('failed');
    shown.setSaved('saved');
    expect(banners()).toEqual(['external-text-refused']);
    shown.setDeviations([]);
    expect(banners()).toEqual([]);
  });

  it('waits for the composition to end before adding a notice', () => {
    const announce = vi.fn();
    const shown = notices({ announce });
    shown.setComposing(true);
    shown.setDeviations([REFUSED]);
    shown.setSaved('failed');
    expect(banners()).toEqual([]);
    expect(announce).not.toHaveBeenCalled();
    shown.setComposing(false);
    expect(banners()).toEqual(['save-failed', 'external-text-refused']);
  });

  it('announces each notice once with its message', () => {
    const announce = vi.fn();
    const shown = notices({ announce });
    shown.setDeviations([REFUSED]);
    shown.setDeviations([REFUSED, SEB]);
    expect(announce.mock.calls).toEqual(
      ['external-text-refused', 'seb-outside'].map((name) => [
        document.getElementById(`${name}-banner-text`)!.textContent,
      ])
    );
  });

  it('does not say the answer is saved while saving fails', () => {
    const shown = notices();
    shown.setDeviations([SEB]);
    expect(inBanner('seb-outside', '[data-saved-note]')!.hidden).toBe(false);
    shown.setSaved('failed');
    expect(inBanner('seb-outside', '[data-saved-note]')!.hidden).toBe(true);
    shown.setSaved('saved');
    expect(inBanner('seb-outside', '[data-saved-note]')!.hidden).toBe(false);
  });
});

describe('what a notice offers', () => {
  it('lets the student close everything except being outside Safe Exam Browser', () => {
    const onDismiss = vi.fn();
    notices({ onDismiss }).setDeviations([SEB, INSERTED, REFUSED]);
    expect(inBanner('seb-outside', '[data-action="dismiss"]')).toBeNull();
    press('external-text-inserted', 'dismiss');
    press('external-text-refused', 'dismiss');
    expect(onDismiss.mock.calls).toEqual([['external-text-inserted'], ['external-text-refused']]);
  });

  it('offers the rescue only when saving fails', () => {
    const onRescue = vi.fn();
    const shown = notices({ onRescue });
    shown.setDeviations([REFUSED]);
    expect(document.querySelector('[data-action="rescue"]')).toBeNull();
    shown.setSaved('failed');
    press('save-failed', 'rescue');
    expect(onRescue).toHaveBeenCalledOnce();
    // 一覧を開かなくても、帯から始められる
    document.getElementById('notice-bar-action')!.click();
    expect(onRescue).toHaveBeenCalledTimes(2);
  });

  it('says that it is still going on after a recheck, and nothing when it is not', () => {
    const onRecheck = vi.fn(() => false);
    notices({ onRecheck }).setDeviations([REFUSED]);
    const result = inBanner('external-text-refused', '.notice-result')!;
    press('external-text-refused', 'recheck');
    expect(onRecheck).toHaveBeenCalledWith('external-text-refused');
    expect(result.textContent).toBe('');
    onRecheck.mockReturnValue(true);
    press('external-text-refused', 'recheck');
    expect(result.textContent).toContain(NOW.toLocaleTimeString());
  });
});

describe('details for the proctor', () => {
  const lines = () => inBanner('external-text-refused', '[data-exam-notice-details] pre')!.textContent!.split('\n');

  it('lists what happened, when, the last save and the exam name', () => {
    const shown = notices();
    shown.setSaved('saved');
    shown.setDeviations([REFUSED]);
    const button = inBanner('external-text-refused', '[data-action="details"]')!;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    button.click();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(button.getAttribute('aria-controls')!)!.hidden).toBe(false);
    const [what, when, saved, exam, ...rest] = lines();
    expect(what).toMatch(/: \S/);
    expect(when).toContain(new Date(REFUSED.since).toLocaleString());
    expect(saved).toContain(NOW.toLocaleString());
    expect(exam).toMatch(/: midterm$/);
    expect(rest).toEqual([]);
    button.click();
    expect(document.getElementById(button.getAttribute('aria-controls')!)!.hidden).toBe(true);
  });

  it('keeps the last successful save after a failure, and leaves out an unknown exam name', () => {
    const times = [NOW, new Date(NOW.getTime() + 60_000)];
    const shown = notices({ examName: null, now: () => times.shift()! });
    shown.setSaved('saved');
    shown.setSaved('failed');
    shown.setDeviations([REFUSED]);
    press('external-text-refused', 'details');
    expect(lines()).toHaveLength(3);
    expect(lines()[2]).toContain(NOW.toLocaleString());
  });

  it.each([
    ['resolves', () => Promise.resolve()],
    ['rejects', () => Promise.reject(new Error('denied'))],
  ])('reports the result when copying %s', async (_, writeText) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const write = vi.fn((_text: string) => writeText());
    vi.stubGlobal('navigator', { clipboard: { writeText: write } });
    notices().setDeviations([REFUSED]);
    press('external-text-refused', 'details');
    press('external-text-refused', 'copy');
    expect(write).toHaveBeenCalledWith(lines().join('\n'));
    const status = inBanner('external-text-refused', '[data-exam-notice-details] [role="status"]')!;
    await vi.waitFor(() => expect(status.textContent).not.toBe(''));
  });
});
