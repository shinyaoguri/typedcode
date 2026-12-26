/**
 * 試験中の「相談」の状態 (#1326 / ADR-1027 の決定 1): 1 分に 3 回で始まり、直ると消え、閉じた理由は出し直さない。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { ExamDeviations, REFUSAL_WINDOW_MS, type ExamDeviation } from '../examDeviations.js';

const START = 1_000_000;

/** 時計を手で進める。`schedule` の約束の時刻を過ぎたら呼ぶ */
function clock() {
  let now = START;
  const tasks = new Map<() => void, number>();
  return {
    now: () => now,
    schedule: (task: () => void, ms: number) => {
      tasks.set(task, now + ms);
      return () => void tasks.delete(task);
    },
    advance(ms: number) {
      now += ms;
      for (const [task, at] of [...tasks]) {
        if (at > now) continue;
        tasks.delete(task);
        task();
      }
    },
  };
}

let time: ReturnType<typeof clock>;
let shown: readonly ExamDeviation[];
let changes: number;
let deviations: ExamDeviations;
const reasons = () => shown.map(({ reason }) => reason);

beforeEach(() => {
  time = clock();
  shown = [];
  changes = 0;
  deviations = new ExamDeviations({
    now: time.now,
    schedule: time.schedule,
    onChange: (next) => {
      shown = next;
      changes += 1;
    },
  });
});

function refuse(times: number, everyMs = 0): void {
  for (let i = 0; i < times; i++) {
    if (i > 0) time.advance(everyMs);
    deviations.refused();
  }
}

describe('refused pastes and drops', () => {
  it('asks to consult on the third refusal within a minute, once', () => {
    refuse(2);
    expect(reasons()).toEqual([]);
    refuse(1);
    expect(shown).toEqual([{ reason: 'external-text-refused', since: START }]);
    refuse(3);
    expect(changes).toBe(1);
  });

  it('does not count refusals older than a minute', () => {
    refuse(3, REFUSAL_WINDOW_MS / 2);
    expect(reasons()).toEqual([]);
    time.advance(REFUSAL_WINDOW_MS / 2 - 1);
    deviations.refused();
    expect(reasons()).toEqual(['external-text-refused']);
  });

  it('goes away after a minute without refusals, counted from the last one', () => {
    refuse(3);
    time.advance(REFUSAL_WINDOW_MS - 1);
    refuse(1);
    time.advance(REFUSAL_WINDOW_MS - 1);
    expect(reasons()).toEqual(['external-text-refused']);
    time.advance(1);
    expect(reasons()).toEqual([]);
  });

  it('is shown again when it happens again after going away', () => {
    refuse(3);
    time.advance(REFUSAL_WINDOW_MS);
    refuse(3);
    expect(reasons()).toEqual(['external-text-refused']);
  });

  it('a recheck keeps the notice while three refusals are still recent, and clears it afterwards', () => {
    refuse(3, 1000);
    expect(deviations.recheck('external-text-refused')).toBe(true);
    expect(reasons()).toEqual(['external-text-refused']);
    time.advance(REFUSAL_WINDOW_MS - 1500);
    expect(deviations.recheck('external-text-refused')).toBe(false);
    expect(reasons()).toEqual([]);
  });
});

describe('text from outside that got into the answer', () => {
  it('stays until every inserted text is gone from the answer', () => {
    const remaining = new Set(['a', 'b']);
    deviations.insertedExternalText(() => remaining.has('a'));
    deviations.insertedExternalText(() => remaining.has('b'));
    remaining.delete('a');
    deviations.answerChanged();
    expect(reasons()).toEqual(['external-text-inserted']);
    remaining.delete('b');
    deviations.answerChanged();
    expect(reasons()).toEqual([]);
  });

  it('is shown again when another text gets in after the first was undone', () => {
    deviations.insertedExternalText(() => false);
    deviations.answerChanged();
    deviations.insertedExternalText(() => true);
    expect(reasons()).toEqual(['external-text-inserted']);
  });
});

describe('closing a notice', () => {
  it('never shows a closed reason again, and leaves the other reasons alone', () => {
    deviations.insertedExternalText(() => true);
    refuse(3);
    deviations.dismiss('external-text-refused');
    expect(reasons()).toEqual(['external-text-inserted']);
    time.advance(REFUSAL_WINDOW_MS);
    refuse(3);
    expect(reasons()).toEqual(['external-text-inserted']);
  });
});

it('being outside Safe Exam Browser stays however often it is rechecked', () => {
  deviations.sebOutside();
  expect(deviations.recheck('seb-outside')).toBe(true);
  time.advance(REFUSAL_WINDOW_MS * 10);
  expect(shown).toEqual([{ reason: 'seb-outside', since: START }]);
});

it('a recheck of something that is not happening changes nothing', () => {
  expect(deviations.recheck('external-text-inserted')).toBe(false);
  expect(changes).toBe(0);
});
