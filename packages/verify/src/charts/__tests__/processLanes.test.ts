/**
 * 「書いた字と消した字」の帯の図に出す値 (#1442)。数え方はプロセス要約と同じで、時刻は検証前の値なので壊れていても形を保つ。
 */

import { describe, expect, it } from 'vitest';
import { summarizeProcess, type StoredEvent } from '@typedcode/shared';
import { buildProcessLanes, LANE_BINS, laneTicks, overlayTextLanes } from '../processLanes.js';

const event = (timestamp: number, type: string, rest: object = {}) =>
  ({ timestamp, type, data: null, ...rest }) as unknown as StoredEvent;
const insert = (timestamp: number, data: string) => event(timestamp, 'contentChange', { data, rangeLength: 0 });
const end = (timestamp: number) => event(timestamp, 'cursorPositionChange');
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

describe('buildProcessLanes', () => {
  it('puts the written and the deleted characters in the column of their time', () => {
    const lanes = buildProcessLanes([
      insert(0, 'abc'),
      event(500, 'contentChange', { data: '', rangeLength: 2 }),
      insert(1000, 'd'),
    ]);

    expect([lanes.inserted[0], lanes.inserted.at(-1), sum(lanes.inserted)]).toEqual([3, 1, 4]);
    expect([lanes.deleted[LANE_BINS / 2], sum(lanes.deleted)]).toEqual([2, 2]);
  });

  it('counts the characters and the runs the same way as the process summary', () => {
    const events = [
      insert(0, 'hello'),
      event(10, 'contentChange', { inputType: 'insertFromInternalPaste', data: 'hello', rangeLength: 0 }),
      event(20, 'contentChange', { data: 'x', rangeLength: 4 }),
      event(100, 'codeExecution', { data: { phase: 'start' } }),
      event(110, 'codeExecution', { data: { phase: 'result', success: true } }),
    ];
    const lanes = buildProcessLanes(events);
    const summary = summarizeProcess(events);

    expect(sum(lanes.inserted)).toBe(summary.insertedChars);
    expect(sum(lanes.deleted)).toBe(summary.deletedChars);
    expect(lanes.runs.reduce((total, { count }) => total + count, 0)).toBe(summary.executionCount);
  });

  it('merges operations that fall into one column into one mark with their number', () => {
    const copy = (timestamp: number) => event(timestamp, 'copyOperation');
    const { copies } = buildProcessLanes([copy(0), copy(1), copy(2), copy(5_000), end(10_000)]);

    expect(copies).toEqual([
      { timeMs: 0, count: 3 },
      { timeMs: 5_000, count: 1 },
    ]);
  });

  it('is away from losing the focus or the tab until both are back', () => {
    const { away } = buildProcessLanes([
      event(1_000, 'visibilityChange', { data: { visible: false } }),
      event(1_100, 'focusChange', { data: { focused: false } }),
      event(3_000, 'visibilityChange', { data: { visible: true } }),
      event(3_200, 'focusChange', { data: { focused: true } }),
      end(10_000),
    ]);

    expect(away).toEqual([{ fromMs: 1_000, toMs: 3_200 }]);
  });

  it('stays away until the end of the record when no return is recorded', () => {
    const { away } = buildProcessLanes([event(4_000, 'focusChange', { data: { focused: false } }), end(9_000)]);

    expect(away).toEqual([{ fromMs: 4_000, toMs: 9_000 }]);
  });

  it('ignores times that are not numbers and keeps negative ones at the start', () => {
    const lanes = buildProcessLanes([
      insert(-5, 'a'),
      insert(Number.NaN, 'bb'),
      insert('1' as unknown as number, 'cc'),
      end(100),
    ]);

    expect(lanes.durationMs).toBe(100);
    expect([lanes.inserted[0], sum(lanes.inserted)]).toEqual([1, 1]);
  });

  it('puts everything in the first column when the whole record has one time', () => {
    const lanes = buildProcessLanes([insert(0, 'ab')]);

    expect([lanes.durationMs, lanes.inserted[0]]).toEqual([0, 2]);
  });
});

describe('laneTicks', () => {
  it('uses a round step and never more than seven ticks', () => {
    expect(laneTicks(60_000)).toEqual([0, 10_000, 20_000, 30_000, 40_000, 50_000, 60_000]);
    expect(laneTicks(45 * 60_000)).toEqual([0, 600_000, 1_200_000, 1_800_000, 2_400_000]);
    for (const durationMs of [1, 999, 61_000, 7_777_000, 1e9, 1e15]) {
      expect(laneTicks(durationMs).length).toBeLessThanOrEqual(7);
    }
  });

  it('has only the start for a record without a length', () => {
    expect(laneTicks(0)).toEqual([0]);
  });
});

describe('overlayTextLanes', () => {
  it('starts every recording at the left and keeps the characters at their own time', () => {
    const long = buildProcessLanes([insert(0, 'ab'), insert(10_000, 'c')]);
    const short = buildProcessLanes([insert(3_000, 'de'), insert(8_000, 'f')]);
    const { durationMs, inserted } = overlayTextLanes([short, long]);

    expect(durationMs).toBe(10_000);
    expect([inserted[0], inserted[LANE_BINS * 0.8 - 1], inserted.at(-1), sum(inserted)]).toEqual([2, 1, 1, 6]);
  });
});
