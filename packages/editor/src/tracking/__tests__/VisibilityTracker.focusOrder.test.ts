// @vitest-environment happy-dom
/**
 * VisibilityTracker の復帰の通知の順序 (#724)。
 *
 * 復帰のイベントの記録 (PoSW の計算) を待ってから撮影側へ知らせると、その間に来た次の離脱を「復帰」が追い越して
 * 取り消す。撮影側へは復帰と同時に、記録済みのイベントを見る側へは記録の後に知らせることを確かめる。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../i18n/index.js', () => ({ t: (key: string) => key }));

import { VisibilityTracker } from '../VisibilityTracker.js';

let tracker: VisibilityTracker;
let finishRecording: () => void;
let calls: string[];

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  calls = [];
  tracker = new VisibilityTracker();
  tracker.setCallback(() => new Promise<void>((resolve) => (finishRecording = resolve)));
  tracker.setFocusLostCallback(() => calls.push('lost'));
  tracker.setFocusRegainedCallback(() => calls.push('regained'));
  tracker.setFocusRecordedCallback(() => calls.push('recorded'));
  tracker.attach();
});

afterEach(() => {
  tracker.dispose();
  vi.restoreAllMocks();
});

describe('VisibilityTracker focus notifications', () => {
  it('reports the return before a leave that follows it while the return is still being recorded', () => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('blur'));

    expect(calls).toEqual(['regained', 'lost']);
  });

  it('reports the recorded return only after the recording finishes', async () => {
    window.dispatchEvent(new Event('focus'));
    await Promise.resolve();
    expect(calls).toEqual(['regained']);

    finishRecording();
    await vi.waitFor(() => expect(calls).toEqual(['regained', 'recorded']));
  });
});
