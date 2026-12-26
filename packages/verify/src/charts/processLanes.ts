/**
 * 「書いた字と消した字」の帯の図に出す値 (#1442)。イベントから、時刻の順の量と印を作る純関数。
 *
 * 時刻は検証前の proof の値なので、数でないもの・負のものを混ぜても形が崩れないようにし、印の数は `LANE_BINS` で抑える
 * (イベントの件数だけ要素を作らない)。
 */

import { insertedCharCount, isInternalPasteAuditEvent, type StoredEvent } from '@typedcode/shared';

/** 横を区切る数。1 区切りが、棒 1 本と印 1 つの幅になる */
export const LANE_BINS = 240;

/** 目盛りの間隔の候補 (秒) */
const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 14400, 43200, 86400];
/** 目盛りの数の上限 (0 の目盛りを除く) */
const MAX_TICKS = 6;

/** 同じ区切りに入った操作をまとめた印 1 つ */
export interface LaneMark {
  /** まとめた操作のうち最初のものの時刻 (ms) */
  timeMs: number;
  count: number;
}

/** 画面の外にいた間 */
export interface AwaySpan {
  fromMs: number;
  toMs: number;
}

export interface ProcessLanes {
  /** 図の右端の時刻 (最後のイベントの時刻) */
  durationMs: number;
  /** 区切りごとの、書いた字と消した字の数 */
  inserted: number[];
  deleted: number[];
  runs: LaneMark[];
  copies: LaneMark[];
  away: AwaySpan[];
}

const timeOf = (event: StoredEvent): number | null =>
  Number.isFinite(event.timestamp) ? Math.max(0, event.timestamp) : null;

export function buildProcessLanes(events: readonly StoredEvent[]): ProcessLanes {
  const durationMs = events.reduce((last, event) => Math.max(last, timeOf(event) ?? 0), 0);
  const binOf = (timeMs: number): number =>
    durationMs === 0 ? 0 : Math.min(LANE_BINS - 1, Math.floor((timeMs / durationMs) * LANE_BINS));

  const inserted = new Array<number>(LANE_BINS).fill(0);
  const deleted = new Array<number>(LANE_BINS).fill(0);
  const runs = new Map<number, LaneMark>();
  const copies = new Map<number, LaneMark>();
  const addMark = (marks: Map<number, LaneMark>, timeMs: number): void => {
    const mark = marks.get(binOf(timeMs));
    if (mark) mark.count++;
    else marks.set(binOf(timeMs), { timeMs, count: 1 });
  };

  for (const event of events) {
    const timeMs = timeOf(event);
    if (timeMs === null) continue;
    // 数え方は、プロセス要約の挿入・削除・実行の数と同じ (内部ペーストの監査イベントは文書を変えない)
    if (event.type === 'contentChange' && !isInternalPasteAuditEvent(event)) {
      inserted[binOf(timeMs)]! += insertedCharCount(event);
      const { rangeLength } = event;
      if (typeof rangeLength === 'number' && rangeLength > 0) deleted[binOf(timeMs)]! += rangeLength;
    } else if (event.type === 'codeExecution' && !isRunResult(event)) {
      addMark(runs, timeMs);
    } else if (event.type === 'copyOperation') {
      addMark(copies, timeMs);
    }
  }

  return {
    durationMs,
    inserted,
    deleted,
    runs: [...runs.values()],
    copies: [...copies.values()],
    away: awaySpans(events, durationMs),
  };
}

function isRunResult(event: StoredEvent): boolean {
  return (event.data as { phase?: unknown } | null)?.phase === 'result';
}

/**
 * 画面の外にいた間: フォーカスを失ったか、タブが隠れてから、両方が戻るまで。戻った記録が無ければ記録の終わりまで。
 * 再開 (`sessionResumed`) は新しく開いた画面なので、そこで戻ったとみなす。1 区切りに満たない隙間は続きとしてつなぐ
 */
function awaySpans(events: readonly StoredEvent[], durationMs: number): AwaySpan[] {
  const spans: AwaySpan[] = [];
  let focused = true;
  let visible = true;
  let since: number | null = null;
  const close = (toMs: number): void => {
    if (since === null || toMs < since) return;
    const previous = spans.at(-1);
    if (previous && since - previous.toMs < durationMs / LANE_BINS) previous.toMs = Math.max(previous.toMs, toMs);
    else spans.push({ fromMs: since, toMs });
    since = null;
  };

  for (const event of events) {
    const timeMs = timeOf(event);
    if (timeMs === null) continue;
    const data = event.data as { focused?: unknown; visible?: unknown } | null;
    if (event.type === 'focusChange' && typeof data?.focused === 'boolean') focused = data.focused;
    else if (event.type === 'visibilityChange' && typeof data?.visible === 'boolean') visible = data.visible;
    else if (event.type === 'sessionResumed') focused = visible = true;
    else continue;

    if (focused && visible) close(timeMs);
    else since ??= timeMs;
  }
  close(durationMs);
  return spans;
}

/** 0 から `durationMs` までの目盛りの時刻 (ms)。きりのよい間隔で、多くても 7 つ */
export function laneTicks(durationMs: number): number[] {
  const seconds = durationMs / 1000;
  const step = TICK_STEPS.find((candidate) => seconds / candidate <= MAX_TICKS) ?? Math.ceil(seconds / MAX_TICKS);
  return Array.from({ length: Math.floor(seconds / step) + 1 }, (_, i) => i * step * 1000);
}
