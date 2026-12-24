/**
 * `summarizeProcess` を集計ごとの部品に分けた前後で、結果が 1 つも変わらないことを固定する (#1348)。
 *
 * 期待値は分ける前の実装が返した `ProcessSummary` から作った。個々の集計の意味は `processSummary.test.ts` が確かめるので、
 * ここでは集計どうしの組み合わせ (同じイベントが複数の集計に効く場合と、その順序) を、凍結 proof と、種を固定した
 * ランダムなイベント列で確かめる。値を小さく保つため、代表の件数と、要約の全体の SHA-256 で持つ。
 */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type ProcessMomentKind, type ProcessSummary, summarizeProcess } from '../processSummary.js';
import type { StoredEvent } from '../types/proof.js';
import { loadFrozenFixture } from './fixtures/frozenProofFixtures.js';

/** 値が undefined の項目と項目の順も区別した、要約の全体の hash (先頭 16 桁) */
function digest(summary: ProcessSummary): string {
  const text = JSON.stringify(summary, (_key, value: unknown) => (value === undefined ? '<undefined>' : value));
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/** 食い違ったときに、どの集計が動いたかの見当がつく値 */
function outline(s: ProcessSummary): string {
  return [
    `edits ${s.contentChangeCount} +${s.insertedChars} -${s.deletedChars}`,
    `runs ${s.executionCount} ok ${s.runSuccessCount} ng ${s.runFailureCount}`,
    `pauses ${s.pauseCount} blur ${s.focusLossCount}`,
    `external ${s.externalInputCount} unverified ${s.unverifiedInternalPasteCount} verified ${s.verifiedInternalPasteCount}`,
    `${s.inputOrigin} notes ${s.reflectionNotes.length} moments ${s.moments.length}`,
    digest(s),
  ].join(' / ');
}

/** 種を固定した乱数 (mulberry32) */
function randomOf(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 文書を追いながら、editor が残す形のイベントを混ぜた列を作る。`v2` は typing-proof@2 の形 (`edit` を持つ) */
function randomEvents(seed: number, count: number, v2: boolean): StoredEvent[] {
  const random = randomOf(seed);
  const int = (max: number): number => Math.floor(random() * max);
  const pick = <T>(items: readonly T[]): T => items[int(items.length)]!;
  const events: StoredEvent[] = [];
  let content = '';
  let copied = 'let own = 1;\nown;';
  let timestamp = 0;

  const push = (type: StoredEvent['type'], fields: object = {}, edit: object | null = null): void => {
    timestamp += random() < 0.03 ? 10_000 + int(20_000) : int(400);
    const base = { sequence: events.length, timestamp, type, inputType: null, data: null };
    const spec = v2 ? { edit } : { posw: { iterations: 1000 } };
    events.push({ ...base, rangeOffset: null, rangeLength: null, ...fields, ...spec } as unknown as StoredEvent);
  };
  const change = (inputType: string, data: string, removed = 0, kind = 'type', source: string | null = null): void => {
    const rangeOffset = int(content.length - removed + 1);
    content = content.slice(0, rangeOffset) + data + content.slice(rangeOffset + removed);
    push('contentChange', { inputType, data, rangeOffset, rangeLength: removed }, { kind, replacementSource: source });
  };
  const removable = (max: number): number => Math.min(content.length, 1 + int(max));
  const bulkText = (): string => `row ${int(1000)};\n${'x'.repeat(int(60))};\n`;

  const actions: Record<string, () => void> = {
    type: () => change('insertText', pick(['a', 'b', ' ', ';'])),
    autoClose: () => change('insertReplacementText', '()'),
    complete: () => change('insertReplacementText', 'identifier'.repeat(1 + int(15))),
    backspace: () => {
      for (let n = 1 + int(4); n > 0; n--) change('deleteContentBackward', '', removable(1));
    },
    overwrite: () => change('replaceContent', bulkText(), removable(30)),
    replaceAll: () => change('insertText', 'yy', removable(2), 'replaceAll', pick(['typed', 'pasted', 'mixed'])),
    bulk: () => change('insertParagraph', bulkText()),
    copy: () => {
      const from = int(content.length + 1);
      copied = content.slice(from, from + 1 + int(150)) || copied;
      push('copyOperation', { data: copied });
    },
    internalPaste: () => {
      const data = random() < 0.6 ? copied : bulkText();
      push('contentChange', { inputType: 'insertFromInternalPaste', data, rangeLength: data.length });
      change('insertParagraph', data, 0, 'paste');
    },
    // 120 文字を超える自分の 1 行の貼り付け。実際の挿入は禁止型の insertReplacementText で残る
    pasteLongLine: () => {
      const data = 'own '.repeat(40);
      change('insertReplacementText', data);
      push('copyOperation', { data });
      push('contentChange', { inputType: 'insertFromInternalPaste', data, rangeLength: data.length });
      change('insertReplacementText', data, 0, 'paste');
    },
    externalPaste: () => {
      const data = bulkText();
      push('externalInput', { inputType: pick(['insertFromPaste', 'insertFromDrop']), data, rangeLength: data.length });
      change('insertParagraph', data, 0, 'paste');
    },
    snapshot: () => push('contentSnapshot', { data: random() < 0.7 ? content : `${content}\ninjected` }),
    run: () => {
      push('codeExecution', { data: random() < 0.2 ? null : { phase: 'start', language: 'c' } });
      if (random() < 0.2) return;
      const outcome = pick(['success', 'failure', 'error', 'timeout', 'aborted']);
      push('codeExecution', { data: { phase: 'result', outcome } });
    },
    leave: () => {
      push('focusChange', { data: { focused: false } });
      push('focusChange', { data: { focused: true } });
    },
    focusAgain: () => push('focusChange', { data: { focused: true } }),
    note: () => push('reflectionNote', { data: { text: pick(['', 'I rewrote the loop']) } }),
    cursor: () => push('cursorPositionChange', { data: { lineNumber: 1, column: 1 } }),
  };
  const names = Object.keys(actions);
  while (events.length < count) actions[random() < 0.6 ? 'type' : pick(names)]!();
  return events;
}

const FROZEN: Record<string, string> = {
  'casual-anchored':
    'edits 26 +43 -2 / runs 0 ok 0 ng 0 / pauses 0 blur 0 / external 1 unverified 0 verified 0 / external notes 0 moments 3 / beb20ea49fd2ee82',
  'exam-v1':
    'edits 9 +8 -1 / runs 0 ok 0 ng 0 / pauses 0 blur 0 / external 0 unverified 0 verified 0 / pure-typing notes 0 moments 1 / d157cdf73133f81f',
  'exam-v2':
    'edits 7 +7 -4 / runs 0 ok 0 ng 0 / pauses 0 blur 0 / external 0 unverified 0 verified 0 / pure-typing notes 0 moments 1 / a9a06b744b5acd36',
  'typing-proof-1/casual':
    'edits 13 +12 -1 / runs 0 ok 0 ng 0 / pauses 0 blur 0 / external 0 unverified 0 verified 0 / pure-typing notes 0 moments 1 / 7464813e2e1f0d93',
  'typing-proof-1/session':
    'edits 25 +24 -2 / runs 0 ok 0 ng 0 / pauses 0 blur 0 / external 0 unverified 0 verified 0 / pure-typing notes 0 moments 1 / f985dc56b72c3b8a',
  'typing-proof-1/exam':
    'edits 7 +7 -4 / runs 0 ok 0 ng 0 / pauses 0 blur 0 / external 0 unverified 0 verified 0 / pure-typing notes 0 moments 1 / 83223f2d2037a667',
  'typing-proof-2/casual':
    'edits 24 +23 -8 / runs 0 ok 0 ng 0 / pauses 0 blur 0 / external 0 unverified 0 verified 0 / pure-typing notes 0 moments 1 / cfc68384a12ed9c8',
  'typing-proof-2/session':
    'edits 35 +47 -3 / runs 0 ok 0 ng 0 / pauses 1 blur 0 / external 0 unverified 0 verified 0 / pure-typing notes 0 moments 3 / 3bf3de364fec74aa',
};

const RANDOM: { seed: number; count: number; v2: boolean; expected: string }[] = [
  {
    seed: 1,
    count: 60,
    v2: false,
    expected:
      'edits 42 +497 -1 / runs 1 ok 1 ng 0 / pauses 3 blur 1 / external 7 unverified 0 verified 2 / external notes 0 moments 11 / 1d708c9ea546e6c7',
  },
  {
    seed: 2,
    count: 60,
    v2: true,
    expected:
      'edits 41 +993 -2 / runs 2 ok 0 ng 1 / pauses 3 blur 1 / external 8 unverified 1 verified 2 / mixed notes 0 moments 13 / 0e7baba876310762',
  },
  {
    seed: 3,
    count: 400,
    v2: false,
    expected:
      'edits 293 +6351 -144 / runs 10 ok 0 ng 4 / pauses 9 blur 7 / external 59 unverified 3 verified 17 / mixed notes 4 moments 26 / 08e7573828388f54',
  },
  {
    seed: 4,
    count: 400,
    v2: true,
    expected:
      'edits 310 +5559 -199 / runs 7 ok 1 ng 3 / pauses 10 blur 12 / external 57 unverified 4 verified 12 / mixed notes 2 moments 26 / 351f1f4bdbbf0d68',
  },
  {
    seed: 5,
    count: 2000,
    v2: false,
    expected:
      'edits 1493 +21837 -680 / runs 50 ok 10 ng 23 / pauses 60 blur 42 / external 223 unverified 17 verified 54 / mixed notes 23 moments 27 / 6cb19d6789ac7b46',
  },
  {
    seed: 6,
    count: 2000,
    v2: true,
    expected:
      'edits 1494 +19903 -643 / runs 54 ok 8 ng 25 / pauses 53 blur 42 / external 241 unverified 19 verified 47 / mixed notes 21 moments 27 / fe21b7ec8a7b6c0c',
  },
];

/** 種を変えた小さな列をまとめて 1 つの hash にする (件数の少ない境目を広く通す) */
const SWEEP_SEEDS = 300;
const SWEEP_DIGEST = '45ff12b89ac71f64';

function sweep(): ProcessSummary[] {
  return Array.from({ length: SWEEP_SEEDS }, (_, i) =>
    summarizeProcess(randomEvents(1000 + i, 1 + (i % 40), i % 2 === 1))
  );
}

describe('summarizeProcess keeps the results it had before the split (#1348)', () => {
  it.each(Object.entries(FROZEN))('returns the same summary for the frozen proof %s', (name, expected) => {
    const { proof } = loadFrozenFixture<{ proof: { events: StoredEvent[] } }>(`${name}.proof.json`);
    expect(outline(summarizeProcess(proof.events))).toBe(expected);
  });

  it.each(RANDOM)('returns the same summary for the random events of seed $seed', ({ seed, count, v2, expected }) => {
    expect(outline(summarizeProcess(randomEvents(seed, count, v2)))).toBe(expected);
  });

  it('returns the same summaries for many short random event lists', () => {
    const digests = sweep().map(digest).join('');
    expect(createHash('sha256').update(digests).digest('hex').slice(0, 16)).toBe(SWEEP_DIGEST);
  });

  it('exercises every kind of moment and every input origin in the short random event lists', () => {
    const summaries = sweep();
    const kinds: Record<ProcessMomentKind, true> = {
      'first-run': true,
      'first-failed-run': true,
      'first-success-after-failure': true,
      'longest-pause': true,
      'largest-deletion': true,
      'largest-insertion': true,
      'focus-return-burst': true,
      'external-input': true,
    };
    expect(new Set(summaries.flatMap((s) => s.moments.map((moment) => moment.kind)))).toEqual(
      new Set(Object.keys(kinds))
    );
    expect(new Set(summaries.map((s) => s.inputOrigin))).toEqual(
      new Set(['pure-typing', 'external', 'unverified-internal-paste', 'mixed'])
    );
  });
});
