/**
 * sequence からイベント列での位置を引く表 (#1077)。
 *
 * 打鍵 (TimelineChart) と軌跡 (MouseChart) は点ごとに `currentEvents.findIndex` を呼んでいた
 * (点の数 × 列の長さ)。表に置き換えても `findIndex` と同じ位置を返し (重複は先頭、無ければ -1)、
 * 列を 1 回しか読まないことを固定する。
 */

import { describe, expect, it } from 'vitest';
import { createEventIndexLookup } from '../eventIndexLookup.js';

/** 置き換える前の引き方 (基準) */
function referenceIndexOf(events: readonly { sequence: number }[], sequence: number): number {
  return events.findIndex((e) => e.sequence === sequence);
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

/** sequence の読み取り回数を数えるイベント列 */
function countingReads(sequences: number[]): { events: { sequence: number }[]; reads: () => number } {
  let reads = 0;
  const events = sequences.map((value) => ({
    get sequence() {
      reads++;
      return value;
    },
  }));
  return { events, reads: () => reads };
}

describe('createEventIndexLookup', () => {
  it('returns the same position as findIndex for duplicated, missing and non-integer sequences', () => {
    const random = rng(1077);
    // 検証前の列なので、重複・欠番・逆順・小数・負数・NaN も入りうる
    const pool = [0, 1, 2, 3, 5, 8, -1, 2.5, Number.NaN, Number.MAX_SAFE_INTEGER];
    for (let round = 0; round < 200; round++) {
      const length = Math.floor(random() * 30);
      const events = Array.from({ length }, () => ({ sequence: pool[Math.floor(random() * pool.length)]! }));
      const indexOf = createEventIndexLookup(events);
      for (const sequence of [...pool, 4, 13]) {
        expect(indexOf(sequence), `round ${round} sequence ${sequence}`).toBe(referenceIndexOf(events, sequence));
      }
    }
  });

  it('reads each event once to build the table and never again per lookup', () => {
    const n = 5000;
    const { events, reads } = countingReads(Array.from({ length: n }, (_, i) => i));
    const indexOf = createEventIndexLookup(events);
    for (let i = 0; i < n; i++) indexOf(i);
    expect(reads()).toBe(n);
  });
});
