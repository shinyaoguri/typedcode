/**
 * 下限付きの最大値 (#1099)。
 *
 * グラフの軸の最大値を `Math.max(...配列, 下限)` から置き換えた `maxWithFloor` が、引数に収まる長さの配列で
 * 展開した式と同じ値を返すこと、展開すると `RangeError` になる長さでも値を返すことを固定する。
 */

import { describe, expect, it } from 'vitest';
import { maxWithFloor } from '../maxWithFloor.js';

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

/** 端の値 (空・下限未満のみ・NaN・±0・無限大) と、種を固定した乱数の配列 */
function smallLists(): number[][] {
  const lists: number[][] = [
    [],
    [0.2, 0.4],
    [1500, 299.5],
    [Number.NaN],
    [3, Number.NaN, 7],
    [-0],
    [0, -0],
    [Number.NEGATIVE_INFINITY],
    [Number.POSITIVE_INFINITY, 2],
  ];
  const random = rng(1099);
  for (let n = 0; n < 50; n++) {
    const length = Math.floor(random() * 40);
    lists.push(Array.from({ length }, () => Math.round((random() - 0.3) * 2000) / 10));
  }
  return lists;
}

const FLOORS = [1, 300, 0, -0, -5, Number.NEGATIVE_INFINITY];

describe('maxWithFloor', () => {
  it('returns the same value as Math.max with the values spread before the floor', () => {
    for (const values of smallLists()) {
      for (const floor of FLOORS) {
        expect(Object.is(maxWithFloor(values, floor), Math.max(...values, floor)), `${values} / ${floor}`).toBe(true);
      }
    }
  });

  it('returns the maximum of 250,000 values, more than Math.max accepts as spread arguments', () => {
    const values = Array.from({ length: 250_000 }, (_, i) => i % 1000);
    values[249_999] = 4321;

    expect(maxWithFloor(values, 300)).toBe(4321);
  });
});
