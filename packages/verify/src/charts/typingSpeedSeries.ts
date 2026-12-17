/**
 * タイピング速度の系列 (統合グラフとタイムラインが共通で使う。#1077)。
 *
 * 0 ms から `totalTime` までの毎秒の時点 t について、`max(0, t - 5000) ≤ timestamp ≤ t` (両端を含む) にある
 * contentChange の文字数 (`data` の UTF-16 長。外部からの貼り付け・ドロップは除く) を 5 で割った値を返す。
 * 冒頭の 5 秒も 5 で割る。
 *
 * 旧実装は毎秒すべてのイベントを見ていた (S 点 × N 件)。ここでは入力 1 件ごとに「その入力が数えられる時点の
 * 範囲」を求め、範囲の両端の増減だけを積んで、時点の順に足し合わせる (O(N + S))。範囲の両端は旧実装と同じ
 * 比較 (整数 ms の時点との大小) で決めるので、小数・同時刻・非単調な時刻でも全点が旧実装と一致する。
 */

import type { StoredEvent } from '@typedcode/shared';

/** 速度を数える窓の幅 (ms)。窓は時点の 5 秒前から時点まで */
export const TYPING_SPEED_WINDOW_MS = 5000;
/** 系列の時点の間隔 (ms) */
export const TYPING_SPEED_STEP_MS = 1000;

/** 系列の 1 点。時刻は記録開始からの ms、速度は文字/秒 */
export interface TypingSpeedPoint {
  timeMs: number;
  cps: number;
}

/**
 * 速度の系列を作る。各時点 (0, 1000, 2000, … ≤ `totalTime` ms) に 1 点。
 *
 * 時点の増減の表は入力の件数で抑える (時刻から秒ごとの配列を確保しない。時刻は検証前の proof の値で、
 * 遠い未来の値でも配列の大きさに効かない)。
 */
export function computeTypingSpeedSeries(events: readonly StoredEvent[], totalTime: number): TypingSpeedPoint[] {
  // 時点の番号 (時刻 = 番号 × STEP) → その時点から足す文字数の増減
  const deltas = new Map<number, number>();
  const addDelta = (step: number, chars: number): void => {
    deltas.set(step, (deltas.get(step) ?? 0) + chars);
  };

  for (const event of events) {
    const chars = countedChars(event);
    if (chars === 0) continue;
    const timestamp = event.timestamp;
    // 窓の始まりは 0 未満にならないので、負の時刻はどの時点にも入らない。有限でない時刻はどの時点の窓にも入らない
    if (!(timestamp >= 0) || !Number.isFinite(timestamp)) continue;
    addDelta(firstStepCounting(timestamp), chars);
    addDelta(lastStepCounting(timestamp) + 1, -chars);
  }

  const points: TypingSpeedPoint[] = [];
  let charCount = 0;
  for (let time = 0, step = 0; time <= totalTime; time += TYPING_SPEED_STEP_MS, step++) {
    charCount += deltas.get(step) ?? 0;
    points.push({ timeMs: time, cps: charCount / (TYPING_SPEED_WINDOW_MS / 1000) });
  }
  return points;
}

/** 速度に数える文字数。contentChange の文字列 `data` の長さ (UTF-16)。外部の貼り付け・ドロップと文字列でない data は 0 */
function countedChars(event: StoredEvent): number {
  if (event.type !== 'contentChange') return 0;
  const inputType = event.inputType;
  if (inputType === 'insertFromPaste' || inputType === 'insertFromDrop') return 0;
  const data = event.data;
  return typeof data === 'string' ? data.length : 0;
}

/** `timestamp` を数える最初の時点の番号 (時点 ≥ timestamp となる最小の番号。timestamp は 0 以上の有限値) */
function firstStepCounting(timestamp: number): number {
  let step = Math.ceil(timestamp / TYPING_SPEED_STEP_MS);
  // 割り算の丸めを、旧実装と同じ「時点と timestamp の比較」で補正する
  while (step > 0 && (step - 1) * TYPING_SPEED_STEP_MS >= timestamp) step--;
  while (step * TYPING_SPEED_STEP_MS < timestamp) step++;
  return step;
}

/** `timestamp` を数える最後の時点の番号 (時点 − 窓 ≤ timestamp となる最大の番号) */
function lastStepCounting(timestamp: number): number {
  let step = Math.floor((timestamp + TYPING_SPEED_WINDOW_MS) / TYPING_SPEED_STEP_MS);
  while (step * TYPING_SPEED_STEP_MS - TYPING_SPEED_WINDOW_MS > timestamp) step--;
  while ((step + 1) * TYPING_SPEED_STEP_MS - TYPING_SPEED_WINDOW_MS <= timestamp) step++;
  return step;
}
