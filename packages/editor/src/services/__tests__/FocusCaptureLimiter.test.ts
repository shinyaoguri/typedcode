/**
 * 離脱・復帰を起点とする撮影の上限 (#724)。時刻を渡すだけの純粋な数え方なので、時計を使わずに境界を見る。
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_FOCUS_CAPTURE_LIMITS, FocusCaptureLimiter } from '../FocusCaptureLimiter.js';

describe('FocusCaptureLimiter', () => {
  it('allows the first capture immediately', () => {
    expect(new FocusCaptureLimiter().delayUntilAllowed(123)).toBe(0);
  });

  it('reports the remaining time until the minimum interval has passed', () => {
    const limiter = new FocusCaptureLimiter({ minIntervalMs: 2000, maxPerMinute: 12 });
    limiter.record(0);

    expect(limiter.delayUntilAllowed(1999)).toBe(1);
    expect(limiter.delayUntilAllowed(2000)).toBe(0);
  });

  it('blocks the capture over the per-minute count until the oldest one leaves the 60-second window', () => {
    const limiter = new FocusCaptureLimiter({ minIntervalMs: 0, maxPerMinute: 3 });
    for (const t of [0, 10, 20]) limiter.record(t);

    expect(limiter.delayUntilAllowed(30)).toBe(59_970);
    expect(limiter.delayUntilAllowed(59_999)).toBe(1);
    expect(limiter.delayUntilAllowed(60_000)).toBe(0);
  });

  it('never records more than the per-minute count in any 60 seconds when the caller honors the delay', () => {
    const limiter = new FocusCaptureLimiter();
    const taken: number[] = [];
    for (let now = 0; now < 300_000; now += 100) {
      if (limiter.delayUntilAllowed(now) > 0) continue;
      limiter.record(now);
      taken.push(now);
    }

    const busiest = Math.max(...taken.map((from) => taken.filter((t) => t >= from && t < from + 60_000).length));
    expect(busiest).toBe(DEFAULT_FOCUS_CAPTURE_LIMITS.maxPerMinute);
  });
});
