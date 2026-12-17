/**
 * イベントの sequence から、表示中のイベント列での位置を引く表 (#1077)。
 *
 * 打鍵 (TimelineChart) と軌跡 (MouseChart) は点ごとに `currentEvents.findIndex((e) => e.sequence === s)` を
 * 呼んでいた (点の数 × 列の長さ)。列を 1 回走査して、sequence ごとに最初に現れた位置を覚えておく。
 * 結果は `findIndex` と同じ: 重複した sequence は先頭の位置、無ければ -1。
 */

import type { StoredEvent } from '@typedcode/shared';

/** `sequence` の `currentEvents` での位置 (`findIndex` と同じ規則) を返す関数を作る */
export function createEventIndexLookup(
  currentEvents: readonly Pick<StoredEvent, 'sequence'>[]
): (sequence: number) => number {
  const firstIndex = new Map<number, number>();
  currentEvents.forEach((event, index) => {
    const sequence = event.sequence;
    if (!firstIndex.has(sequence)) firstIndex.set(sequence, index);
  });
  // Map は NaN 同士を同じ鍵とみなすが、findIndex の `===` は NaN に一致しない
  return (sequence) => (Number.isNaN(sequence) ? -1 : (firstIndex.get(sequence) ?? -1));
}
