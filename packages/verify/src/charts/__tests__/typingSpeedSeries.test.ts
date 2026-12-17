/**
 * タイピング速度の系列 (#1077)。
 *
 * 統合グラフとタイムラインは、毎秒すべてのイベントを走査して直前 5 秒の文字数を数えていた (S 点 × N 件)。
 * 共通の `computeTypingSpeedSeries` に置き換えても全点が旧計算と一致すること、イベントの読み取りが
 * O(N + S) に収まること、検証前の時刻の大きさで配列を確保しないことを固定する。
 */

import type { InputType, StoredEvent } from '@typedcode/shared';
import { describe, expect, it } from 'vitest';
import { computeTypingSpeedSeries, type TypingSpeedPoint } from '../typingSpeedSeries.js';

/**
 * 旧計算 (`6c0bf02` の IntegratedChart.calculateTypingSpeed / TimelineChart.prepareTypingSpeedData の本体)。
 * 比較の基準としてそのまま残す。
 */
function referenceTypingSpeed(events: StoredEvent[], totalTime: number): TypingSpeedPoint[] {
  const windowSize = 5000;
  const data: TypingSpeedPoint[] = [];
  for (let time = 0; time <= totalTime; time += 1000) {
    const windowStart = Math.max(0, time - windowSize);
    const windowEnd = time;
    let charCount = 0;
    for (const event of events) {
      if (event.timestamp >= windowStart && event.timestamp <= windowEnd) {
        if (
          event.type === 'contentChange' &&
          event.data &&
          event.inputType !== 'insertFromPaste' &&
          event.inputType !== 'insertFromDrop'
        ) {
          charCount += typeof event.data === 'string' ? event.data.length : 0;
        }
      }
    }
    data.push({ timeMs: time, cps: charCount / (windowSize / 1000) });
  }
  return data;
}

let seq = 0;
function ev(fields: Partial<StoredEvent> & Pick<StoredEvent, 'type' | 'timestamp'>): StoredEvent {
  seq++;
  return {
    sequence: seq,
    inputType: null,
    data: null,
    hash: `h${seq}`,
    previousHash: null,
    ...fields,
  } as StoredEvent;
}

function typed(timestamp: number, data: string, inputType: InputType = 'insertText'): StoredEvent {
  return ev({ type: 'contentChange', timestamp, data, inputType });
}

/** 最後のイベントの時刻 (チャートの `totalTime` と同じ決め方) */
function lastTimestamp(events: StoredEvent[]): number {
  return events[events.length - 1]?.timestamp ?? 0;
}

/** 種を固定した疑似乱数 (mulberry32)。テストを再現可能にする */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TEXTS = ['a', 'ab', '', '😀', 'é', '日本語', '\r\n', 'x'.repeat(40)];
const INPUT_TYPES: InputType[] = [
  'insertText',
  'insertFromPaste',
  'insertFromDrop',
  'insertFromInternalPaste',
  'deleteContentBackward',
];
const OTHER_TYPES = ['keyDown', 'keyUp', 'cursorPositionChange', 'mousePositionChange', 'focusChange'] as const;

/**
 * 混在した入力の履歴。時刻は整数・小数・同時刻・逆行・負・窓の境界ちょうどを混ぜる。data は文字列・空・
 * object・null を混ぜる。
 */
function randomHistory(random: () => number, length: number): StoredEvent[] {
  const events: StoredEvent[] = [];
  let clock = 0;
  for (let i = 0; i < length; i++) {
    // 次の時刻: 秒の境界ちょうど / 逆行 (負にもなる) / 同時刻 / 小数 / 整数
    const r = random();
    if (r < 0.15) clock += 1000 * Math.floor(random() * 4);
    else if (r < 0.25) clock -= Math.floor(random() * 3000);
    else if (r < 0.35) clock += 0;
    else if (r < 0.6) clock += random() * 900;
    else clock += Math.floor(random() * 1500);
    const kind = random();
    if (kind < 0.6) {
      const dataKind = random();
      let data: unknown = null;
      if (dataKind < 0.8) data = TEXTS[Math.floor(random() * TEXTS.length)]!;
      else if (dataKind < 0.9) data = { text: 'not a string' };
      events.push(
        ev({
          type: 'contentChange',
          timestamp: clock,
          data: data as StoredEvent['data'],
          inputType: INPUT_TYPES[Math.floor(random() * INPUT_TYPES.length)]!,
        })
      );
    } else {
      // 速度に数えない種類。paste の inputType を持つものも混ぜる (contentChange 以外は数えない)
      events.push(
        ev({
          type: OTHER_TYPES[Math.floor(random() * OTHER_TYPES.length)]!,
          timestamp: clock,
          data: 'zz',
          inputType: random() < 0.1 ? 'insertText' : null,
        })
      );
    }
  }
  return events;
}

/**
 * 各イベントの読み取り回数を数える (読み取りが O(N + S) に収まるかを見る)。値は変えず、プロパティを
 * getter に置き換えるだけ。
 */
function countingReads(events: StoredEvent[]): { events: StoredEvent[]; reads: () => number } {
  let reads = 0;
  const wrapped = events.map((event) => {
    const copy = {} as StoredEvent;
    for (const [key, value] of Object.entries(event)) {
      Object.defineProperty(copy, key, {
        enumerable: true,
        get: () => {
          reads++;
          return value;
        },
      });
    }
    return copy;
  });
  return { events: wrapped, reads: () => reads };
}

describe('computeTypingSpeedSeries', () => {
  it('divides the count by five from the first second (one char at 0 ms reads 0.2 at 0 s)', () => {
    const series = computeTypingSpeedSeries([typed(0, 'a')], 0);
    expect(series).toEqual([{ timeMs: 0, cps: 0.2 }]);
  });

  it('counts both ends of the window: chars at 0 ms and 5000 ms read 0.4 at 5 s and 0.2 at 6 s', () => {
    const events = [typed(0, 'a'), typed(5000, 'b'), ev({ type: 'keyUp', timestamp: 6000 })];
    const series = computeTypingSpeedSeries(events, lastTimestamp(events));
    expect(series.find((p) => p.timeMs === 5000)?.cps).toBe(0.4);
    expect(series.find((p) => p.timeMs === 6000)?.cps).toBe(0.2);
  });

  it('emits one point per second from 0 up to the last event time, inclusive', () => {
    const events = [typed(0, 'a'), typed(3000, 'b'), ev({ type: 'keyUp', timestamp: 3999.5 })];
    const series = computeTypingSpeedSeries(events, lastTimestamp(events));
    expect(series.map((p) => p.timeMs)).toEqual([0, 1000, 2000, 3000]);
  });

  it('excludes external paste and drop but counts internal paste', () => {
    const events = [
      typed(100, 'PASTED', 'insertFromPaste'),
      typed(200, 'DROPPED', 'insertFromDrop'),
      typed(300, 'abc', 'insertFromInternalPaste'),
    ];
    const series = computeTypingSpeedSeries(events, 1000);
    expect(series.map((p) => p.cps)).toEqual([0, 0.6]);
  });

  it('measures inserted text in UTF-16 code units', () => {
    const series = computeTypingSpeedSeries([typed(0, '😀é')], 0);
    expect(series[0]?.cps).toBe(3 / 5);
  });

  it('matches the per-second reference on every point for fractional, simultaneous and out-of-order histories', () => {
    const random = rng(1077);
    let points = 0;
    for (let round = 0; round < 300; round++) {
      const events = randomHistory(random, 1 + Math.floor(random() * 60));
      const totalTime = lastTimestamp(events);
      const expected = referenceTypingSpeed(events, totalTime);
      expect(computeTypingSpeedSeries(events, totalTime), `round ${round}`).toEqual(expected);
      points += expected.length;
    }
    // 比較が空振りしていない (乱数の履歴が十分な点を作っている)
    expect(points).toBeGreaterThan(1000);
  });

  it('matches the reference when every input sits on or next to a window boundary', () => {
    // 割り算・足し算の丸めで時点の番号がずれる値を含める: 0 秒の直後の最小の正の数 (÷1000 が 0 に潰れる)、
    // 1 秒の直前の最大の数 (+5000 が 6000 に丸まる)
    const offsets = [
      -1000.5,
      -1,
      -0.000001,
      0,
      Number.MIN_VALUE,
      0.000001,
      0.5,
      999.9999999999999,
      1000,
      4999.999,
      5000,
      5000.001,
    ];
    const events: StoredEvent[] = [];
    for (let second = 0; second <= 8; second++) {
      for (const offset of offsets) events.push(typed(second * 1000 + offset, 'q'));
    }
    events.push(ev({ type: 'keyUp', timestamp: 14_000 }));
    const totalTime = lastTimestamp(events);
    expect(computeTypingSpeedSeries(events, totalTime)).toEqual(referenceTypingSpeed(events, totalTime));
  });

  it('returns no points when the last event time is negative, like the reference', () => {
    const events = [typed(500, 'a'), typed(-10, 'b')];
    expect(computeTypingSpeedSeries(events, lastTimestamp(events))).toEqual([]);
  });

  it('does not size buffers by far-future timestamps of unverified events', () => {
    const events = [typed(1000, 'a'), typed(Number.MAX_SAFE_INTEGER, 'b'), typed(9e15, 'c'), typed(3000, 'd')];
    const totalTime = lastTimestamp(events);
    expect(computeTypingSpeedSeries(events, totalTime)).toEqual(referenceTypingSpeed(events, totalTime));
  });

  it('reads the history O(N + S) times, independent of how many seconds are emitted', () => {
    const sizes = [
      { n: 200, seconds: 50 },
      { n: 200, seconds: 2000 },
      { n: 2000, seconds: 50 },
      { n: 2000, seconds: 2000 },
    ];
    for (const { n, seconds } of sizes) {
      const history = Array.from({ length: n }, (_, i) =>
        i % 2 === 0
          ? typed((i * seconds * 1000) / n, 'a')
          : ev({ type: 'keyDown', timestamp: (i * seconds * 1000) / n })
      );
      const { events, reads } = countingReads(history);
      computeTypingSpeedSeries(events, seconds * 1000);
      // 1 件あたり type / inputType / data / timestamp の高々 4 回
      expect(reads(), `n=${n} seconds=${seconds}`).toBeLessThanOrEqual(4 * (n + seconds));
    }
  });
});
