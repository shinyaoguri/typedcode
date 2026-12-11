/**
 * 離脱・復帰を起点とする撮影の上限 (#724)。
 *
 * 短い往復を連打しても撮影 (JPEG への変換と IndexedDB への保存) が際限なく増えないように、最小間隔と 1 分あたりの
 * 枚数で抑える。時刻は呼び出し側が渡す (このクラスは時計もタイマーも持たない)。
 *
 * 数えるのは離脱の直後と復帰時の撮影だけ。定期撮影・共有開始時の撮影・離脱中の 5 秒ごとの撮影は数えない
 * (間隔が決まっていて自分では増えない。離脱中の撮影まで数えると、往復の連打で枠を使い切った後の長い離脱が撮れなくなる)。
 */

export interface FocusCaptureLimits {
  /** 撮影どうしの最小間隔 (ミリ秒) */
  minIntervalMs: number;
  /** 1 分 (直近の 60 秒) あたりの最大枚数 */
  maxPerMinute: number;
}

/**
 * 既定の上限。値は #724 の実測から決めた (docs/pitfalls/storage-and-lifecycle.md)。
 */
export const DEFAULT_FOCUS_CAPTURE_LIMITS: FocusCaptureLimits = {
  minIntervalMs: 2_000,
  maxPerMinute: 12,
};

const WINDOW_MS = 60_000;

export class FocusCaptureLimiter {
  /** 直近 1 分の撮影の時刻 (古い順) */
  private recent: number[] = [];

  constructor(private readonly limits: FocusCaptureLimits = DEFAULT_FOCUS_CAPTURE_LIMITS) {}

  /** 次に撮ってよくなるまでの時間 (ミリ秒)。0 なら今撮ってよい */
  delayUntilAllowed(now: number): number {
    this.dropExpired(now);
    const last = this.recent[this.recent.length - 1];
    const byInterval = last === undefined ? 0 : last + this.limits.minIntervalMs - now;
    // 枠が埋まっていれば、いちばん古い 1 枚が窓を出るまで待つ
    const oldestBlocking = this.recent[this.recent.length - this.limits.maxPerMinute];
    const byCount = oldestBlocking === undefined ? 0 : oldestBlocking + WINDOW_MS - now;
    return Math.max(0, byInterval, byCount);
  }

  /** 撮影を始めた時刻を数える (撮れたかどうかは問わない) */
  record(now: number): void {
    this.dropExpired(now);
    this.recent.push(now);
  }

  private dropExpired(now: number): void {
    this.recent = this.recent.filter((t) => now - t < WINDOW_MS);
  }
}
