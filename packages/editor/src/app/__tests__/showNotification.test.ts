// @vitest-environment happy-dom
/**
 * 通知 (`showNotification`) の表示時間のテスト (#1229)。
 *
 * 表示時間は文の長さで決まり (下限 2 秒・上限 8 秒)、次の通知は前の通知のタイマーで消えない。
 * 実物の `#block-notification` の並びに出して、隠れるまでの時間を仮想時計で測る。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../i18n/index.js', () => ({ t: (key: string) => key }));
vi.mock('../../ui/components/LogViewer.js', () => ({ LogViewer: class {} }));

const { showNotification } = await import('../AppHelpers.js');

const STEP_MS = 100;

const isShown = (): boolean => !document.getElementById('block-notification')!.classList.contains('hidden');

/** いま出ている通知が隠れるまでの時間 (ms。`STEP_MS` 刻み) */
function timeUntilHidden(): number {
  let elapsed = 0;
  while (isShown() && elapsed < 60_000) {
    vi.advanceTimersByTime(STEP_MS);
    elapsed += STEP_MS;
  }
  return elapsed;
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="block-notification" class="hidden"><span id="block-message"></span></div>';
});

afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('showNotification display time (#1229)', () => {
  it.each(['あいうえおかきく', 'Copied!'])('hides the short message %j after two seconds', (message) => {
    showNotification(message);

    expect(timeUntilHidden()).toBe(2000);
  });

  // 書き出しに成功したときの通知と同じ長さの文 (翻訳は読まない。文面が変わってもここの長さは変えない)
  it.each([
    ['ja', 'ZIPをダウンロードしました。証明3件の検証はOKです（ソースや画像との照合は行っていません）'],
    ['en', 'ZIP downloaded. Proofs verified: 3, all OK (not compared with the source files or images)'],
  ])('keeps a message as long as the export result (%s) for at least five seconds', (_locale, message) => {
    showNotification(message);

    expect(timeUntilHidden()).toBeGreaterThanOrEqual(5000);
  });

  it('hides a message of any length after eight seconds', () => {
    showNotification('あ'.repeat(1000));

    expect(timeUntilHidden()).toBe(8000);
  });

  it('counts half-width characters as half of a full-width one', () => {
    showNotification('ｱ'.repeat(24) + 'a'.repeat(24));

    expect(timeUntilHidden()).toBe(3000);
  });

  it('keeps a following notification for its own time even if the previous one was about to end', () => {
    showNotification('1 つ目');
    vi.advanceTimersByTime(1500);

    showNotification('2 つ目');

    expect(timeUntilHidden()).toBe(2000);
  });
});
