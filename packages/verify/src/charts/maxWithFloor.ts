/**
 * 下限付きの最大値 (グラフの軸の最大値。#1099)。
 *
 * 統合グラフとタイムラインは `Math.max(...配列, 下限)` で軸の最大値を求めていた。引数に展開できる数には
 * 上限があり (Node 24 では 200,000 件で `RangeError`。ブラウザも同じ仕組みでスタックの大きさで決まる)、
 * 速度の系列 (記録の 1 秒に 1 点) や打鍵の dwell・flight の件数は答案の長さで増える。
 * 配列を引数に展開せず、`Math.max` を 1 件ずつ畳む。`Math.max` の値は引数の順に依らないので、結果は
 * 展開した式と同じ (空なら下限、NaN を含めば NaN、+0 と -0 は +0)。
 */

/** `Math.max(...values, floor)` と同じ値を、`values` を引数に展開せずに返す */
export function maxWithFloor(values: readonly number[], floor: number): number {
  let max = floor;
  for (const value of values) {
    max = Math.max(max, value);
  }
  return max;
}
