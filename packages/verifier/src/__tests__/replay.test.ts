/**
 * 再生 API (`@typedcode/verifier/replay`。#1398)。
 *
 * 途中の文書は固定ベクタの期待値と、最後の結論は検証の内容再生 (`verifyContentReplay`) と比べる。再生は hash を見ないので、
 * 期待する編集の列は凍結 proof のイベントだけを差し替えて組む (構造は、その仕様として識別できる形のまま)。
 */

import { verifyContentReplay, type StoredEvent } from '@typedcode/shared';
import { describe, expect, it } from 'vitest';
import * as replayEntry from '../replay.js';
import {
  openReplay,
  openSubmissionReplays,
  verifyAndOpenReplay,
  type ProofReplay,
  type ReplayOpenResult,
  type ReplayOptions,
} from '../replay.js';
import { readSubmission } from '../readSubmission.js';
import { verifyProof } from '../verify.js';
import {
  FULL_VERIFY_TIMEOUT_MS,
  frozenOptions,
  loadLegacyProof,
  loadV1Proof,
  loadV2Proof,
  type ProofJson,
} from './fixtures.js';
import { filesOf } from './submissions.js';

type EventFields = Record<string, unknown> & { type: string };

const SPECS = {
  'legacy-typing-proof@1.2.0': () => loadLegacyProof('casual-anchored'),
  'typing-proof@1': () => loadV1Proof('casual'),
  'typing-proof@2': () => loadV2Proof('casual'),
} as const;
type Spec = keyof typeof SPECS;
const SPEC_IDS = Object.keys(SPECS) as Spec[];

/** `spec` として識別できる proof のイベントと本文を差し替える (hash は合わない) */
function proofOf(events: EventFields[], content: string, spec: Spec = 'typing-proof@2'): ProofJson {
  const proof = SPECS[spec]();
  const template = proof.proof.events[0]!;
  proof.proof.events = events.map((event, index) => ({
    sequence: index,
    timestamp: index * 100,
    inputType: null,
    data: null,
    rangeOffset: null,
    rangeLength: null,
    range: null,
    previousHash: template.previousHash,
    hash: template.hash,
    ...(template.posw ? { posw: template.posw } : {}),
    ...event,
  }));
  proof.content = content;
  return proof;
}

const splice = (rangeOffset: number, rangeLength: number, data: string, more: Record<string, unknown> = {}) => ({
  type: 'contentChange',
  inputType: 'insertText',
  rangeOffset,
  rangeLength,
  data,
  ...more,
});

function opened(result: ReplayOpenResult): ProofReplay {
  if (result.status !== 'opened') throw new Error(`unexpected ${result.status}: ${result.code}`);
  return result.replay;
}

const replayOf = (proof: unknown, options?: ReplayOptions) => opened(openReplay(proof, options));

/** すべての位置の文書 (文書が無い位置は状態の名前) */
function documentsOf(replay: ProofReplay): string[] {
  return Array.from({ length: replay.eventCount + 1 }, (_, position) => {
    const state = replay.at(position);
    return 'content' in state ? state.content : `<${state.status}>`;
  });
}

const BASIC = [splice(0, 0, 'abc'), splice(1, 1, ''), splice(1, 1, 'XY')];
const OUT_OF_BOUNDS = [splice(0, 0, 'abc'), splice(9, 1, 'x'), splice(3, 0, 'd')];

describe('the entry @typedcode/verifier/replay', () => {
  it('exports exactly the decided values', () => {
    expect(Object.keys(replayEntry).sort()).toEqual([
      'REPLAY_VIEW_SCHEMA',
      'openReplay',
      'openSubmissionReplays',
      'verifyAndOpenReplay',
    ]);
    expect(replayEntry.REPLAY_VIEW_SCHEMA).toBe(1);
  });

  it('rejects options of the wrong type instead of ignoring them', () => {
    const proof = proofOf(BASIC, 'aXY');
    expect(() => openReplay(proof, null as never)).toThrow(TypeError);
    expect(() => openReplay(proof, { documentId: 1 } as never)).toThrow('documentId');
    expect(() => openReplay(proof, { allowPartial: 'yes' } as never)).toThrow('allowPartial');
  });
});

describe('the document at each position', () => {
  it.each(SPEC_IDS)('is rebuilt from an insertion, a deletion and a replacement (%s)', (spec) => {
    const replay = replayOf(proofOf(BASIC, 'aXY', spec));

    expect(replay.support).toMatchObject({ status: 'supported', spec });
    expect(documentsOf(replay)).toEqual(['', 'abc', 'ac', 'aXY']);
    expect(replay.at(1)).toEqual({ status: 'exact', position: 1, content: 'abc' });
    expect(replay.conclusion()).toEqual({ status: 'complete', content: 'aXY' });
  });

  it.each<[string, EventFields[], string[]]>([
    ['Japanese text', [splice(0, 0, 'あいう'), splice(1, 1, '漢字')], ['', 'あいう', 'あ漢字う']],
    [
      // 位置と長さは UTF-16 のコード単位なので、絵文字 1 つは 2。間に割り込む編集もそのまま当てる
      'surrogate pairs',
      [splice(0, 0, 'a😀b'), splice(3, 0, '!'), splice(1, 2, ''), splice(1, 0, '\ud83d'), splice(2, 0, '\ude00')],
      ['', 'a😀b', 'a😀!b', 'a!b', 'a\ud83d!b', 'a😀!b'],
    ],
    [
      'line breaks as they were recorded',
      [splice(0, 0, 'a\r\nb'), splice(3, 0, '\n'), splice(1, 1, '')],
      ['', 'a\r\nb', 'a\r\n\nb', 'a\n\nb'],
    ],
    [
      'several edits of one change, in the recorded order',
      [splice(0, 0, 'x\nx'), splice(2, 1, 'yy'), splice(0, 1, 'yy')],
      ['', 'x\nx', 'x\nyy', 'yy\nyy'],
    ],
    [
      'an edit that has only a line and column range',
      [
        splice(0, 0, 'ab\ncd'),
        {
          type: 'contentChange',
          inputType: 'insertText',
          data: 'X',
          rangeLength: 1,
          range: { startLineNumber: 2, startColumn: 2, endLineNumber: 2, endColumn: 3 },
        },
      ],
      ['', 'ab\ncd', 'ab\ncX'],
    ],
    [
      'a template and a snapshot that equals the document',
      [
        { type: 'templateInjection', data: { content: 'int main' } },
        splice(8, 0, '()'),
        { type: 'contentSnapshot', data: 'int main()' },
      ],
      ['', 'int main', 'int main()', 'int main()'],
    ],
    [
      'the audit record of an internal paste, which is not an edit',
      [
        splice(0, 0, 'hello'),
        { type: 'contentChange', inputType: 'insertFromInternalPaste', data: 'lo', rangeLength: 2 },
        splice(5, 0, 'lo'),
      ],
      ['', 'hello', 'hello', 'hellolo'],
    ],
    [
      'events that do not touch the document',
      [splice(0, 0, 'a'), { type: 'keyDown', data: { key: 'b' } }, { type: 'codeExecution' }],
      ['', 'a', 'a', 'a'],
    ],
  ])('replays %s in every spec', (_label, events, documents) => {
    for (const spec of SPEC_IDS) {
      const replay = replayOf(proofOf(events, documents.at(-1)!, spec));
      expect(documentsOf(replay), spec).toEqual(documents);
      expect(replay.conclusion().status, spec).toBe('complete');
    }
  });

  it('is not changed by languageSet, which typing-proof@1 added', () => {
    const events = [splice(0, 0, 'a'), { type: 'languageSet', data: { language: 'c', reason: 'initial' } }];

    expect(documentsOf(replayOf(proofOf(events, 'a', 'typing-proof@1')))).toEqual(['', 'a', 'a']);
    expect(replayOf(proofOf(events, 'a', 'typing-proof@1')).event(1).effect).toBe('none');
  });

  it('is empty for a proof without events', () => {
    const replay = replayOf(proofOf([], ''));

    expect([replay.eventCount, replay.at(0), [...replay.frames()], replay.conclusion()]).toEqual([
      0,
      { status: 'exact', position: 0, content: '' },
      [],
      { status: 'complete', content: '' },
    ]);
  });

  it.each([
    ['legacy casual', () => loadLegacyProof('casual-anchored')],
    ['legacy exam v1', () => loadLegacyProof('exam-v1')],
    ['legacy exam v2', () => loadLegacyProof('exam-v2')],
    ['typing-proof@1 casual', () => loadV1Proof('casual')],
    ['typing-proof@1 session', () => loadV1Proof('session')],
    ['typing-proof@1 exam', () => loadV1Proof('exam')],
    ['typing-proof@2 casual', () => loadV2Proof('casual')],
    ['typing-proof@2 session', () => loadV2Proof('session')],
  ])('ends at the submitted content for the frozen proof %s', (_label, load) => {
    const proof = load();
    const events = proof.proof.events as unknown as StoredEvent[];
    const replay = replayOf(proof);

    expect(replay.conclusion()).toEqual({ status: 'complete', content: proof.content });
    // 途中の位置は、検証の内容再生をその位置まで回した文書と同じ
    for (let position = 0; position <= replay.eventCount; position++) {
      expect(replay.at(position)).toEqual({
        status: 'exact',
        position,
        content: verifyContentReplay(events.slice(0, position), '').reconstructedContent,
      });
    }
  });

  it('is the same whichever way the position is reached, across the kept keyframes', () => {
    // 1 件ずつ `0`〜`9` を先頭・末尾へ交互に足す 450 件 (間引いて残す間隔をまたぐ)
    const texts: string[] = [''];
    const events = Array.from({ length: 450 }, (_, i) => {
      const before = texts[i]!;
      const digit = String(i % 10);
      texts.push(i % 2 === 0 ? digit + before : before + digit);
      return splice(i % 2 === 0 ? 0 : before.length, 0, digit);
    });
    const replay = replayOf(proofOf(events, texts.at(-1)!));

    for (const position of [450, 0, 449, 100, 99, 101, 250, 249, 251, 200, 1, 450, 300]) {
      expect(replay.at(position), `position ${position}`).toEqual({
        status: 'exact',
        position,
        content: texts[position],
      });
    }
    expect(documentsOf(replay)).toEqual(texts);
    expect([...replay.frames(205)].map(({ state }) => 'content' in state && state.content)).toEqual(texts.slice(206));
  });

  it.each([-1, 4, 1.5, Number.NaN, '1' as never])('throws for the position %s', (position) => {
    const replay = replayOf(proofOf(BASIC, 'aXY'));

    expect(() => replay.at(position)).toThrow(RangeError);
    expect(() => replay.frames(position)).toThrow(RangeError);
    expect(() => replay.event(position)).toThrow(RangeError);
  });

  it('throws for an event after the last one', () => {
    expect(() => replayOf(proofOf(BASIC, 'aXY')).event(3)).toThrow(RangeError);
  });
});

describe('frames', () => {
  it('apply one event at a time from the given position', () => {
    const frames = [...replayOf(proofOf(BASIC, 'aXY')).frames(1)];

    expect(frames.map(({ event, edit, state }) => [event.index, edit, state])).toEqual([
      [1, { offset: 1, deletedLength: 1, insertedText: '' }, { status: 'exact', position: 2, content: 'ac' }],
      [2, { offset: 1, deletedLength: 1, insertedText: 'XY' }, { status: 'exact', position: 3, content: 'aXY' }],
    ]);
  });

  it('mark a snapshot that differs from the replayed document as an unrecorded change, without inventing edits', () => {
    const events = [
      splice(0, 0, 'abc'),
      { type: 'contentSnapshot', data: 'abc' },
      { type: 'contentSnapshot', data: 'pasted elsewhere' },
      { type: 'keyDown' },
    ];
    const frames = [...replayOf(proofOf(events, 'pasted elsewhere')).frames()];

    expect(frames.map((frame) => frame.unrecordedChange)).toEqual([false, false, true, false]);
    expect(frames[2]!.edit).toEqual({ offset: 0, deletedLength: 3, insertedText: 'pasted elsewhere' });
    expect(frames[3]!.edit).toBeNull();
  });

  it('end with the event that cannot be applied', () => {
    const frames = [...replayOf(proofOf(OUT_OF_BOUNDS, 'abcd')).frames()];

    expect(frames.map(({ event, edit, state }) => [event.index, edit === null, state.status])).toEqual([
      [0, false, 'exact'],
      [1, true, 'stopped'],
    ]);
    expect([...replayOf(proofOf(OUT_OF_BOUNDS, 'abcd')).frames(2)]).toEqual([]);
  });
});

describe('events that cannot be applied', () => {
  const NEGATIVE: Array<[string, EventFields, string]> = [
    ['an offset past the end', splice(4, 0, 'x'), 'edit-out-of-bounds'],
    ['a range past the end', splice(2, 2, 'x'), 'edit-out-of-bounds'],
    ['a negative offset', splice(-1, 1, 'x'), 'edit-out-of-bounds'],
    ['a negative length', splice(1, -1, 'x'), 'edit-out-of-bounds'],
    ['no position at all', { type: 'contentChange', inputType: 'insertText', data: 'x' }, 'edit-out-of-bounds'],
    ['an edit without text', { ...splice(0, 0, ''), data: null }, 'edit-data-invalid'],
    ['a snapshot without text', { type: 'contentSnapshot', data: { content: 'x' } }, 'snapshot-data-invalid'],
    ['a template without content', { type: 'templateInjection', data: 'x' }, 'template-data-invalid'],
  ];

  it.each(NEGATIVE)('stop the replay with the index and the reason: %s', (_label, bad, code) => {
    // 止まった後に続く正しい編集と、提出された本文は、結論を変えない
    const events = [splice(0, 0, 'abc'), bad, splice(3, 0, 'd')];
    const proof = proofOf(events, 'abcd');
    const replay = replayOf(proof);
    const gap = { code, fromEventIndex: 1, skippedEvents: 1 };

    expect(replay.at(1)).toEqual({ status: 'exact', position: 1, content: 'abc' });
    expect(replay.at(2)).toEqual({ status: 'stopped', position: 2, gap });
    expect(replay.at(3)).toEqual({ status: 'stopped', position: 3, gap });
    expect(replay.conclusion()).toEqual({ status: 'stopped', gap });
    expect(verifyContentReplay(proof.proof.events as unknown as StoredEvent[], 'abcd')).toMatchObject({
      valid: false,
      errorAt: 1,
    });
  });

  it('are skipped only on request, and the rest never counts as complete', () => {
    const events = [...OUT_OF_BOUNDS, { type: 'contentSnapshot', data: 'final' }, splice(99, 0, '?')];
    const replay = replayOf(proofOf(events, 'final'), { allowPartial: true });
    const gap = { code: 'edit-out-of-bounds', fromEventIndex: 1, skippedEvents: 1 };

    expect(replay.at(1).status).toBe('exact');
    expect(replay.at(2)).toEqual({ status: 'partial', position: 2, content: 'abc', gap });
    expect(replay.at(3)).toEqual({ status: 'partial', position: 3, content: 'abcd', gap });
    // snapshot が本文と同じ文書に置き換えても、その前が再現できていない印は消えない
    expect(replay.at(4)).toEqual({ status: 'partial', position: 4, content: 'final', gap });
    expect(replay.conclusion()).toEqual({ status: 'partial', content: 'final', gap: { ...gap, skippedEvents: 2 } });
    expect([...replay.frames()].map((frame) => frame.state.status)).toEqual([
      'exact',
      'partial',
      'partial',
      'partial',
      'partial',
    ]);
  });

  it('report a submitted content that differs from the replay', () => {
    expect(replayOf(proofOf(BASIC, 'aXZ')).conclusion()).toEqual({
      status: 'content-mismatch',
      content: 'aXY',
      mismatchOffset: 2,
    });
    expect(replayOf(proofOf(BASIC, 'aXYZ')).conclusion()).toMatchObject({ mismatchOffset: 3 });
  });
});

describe('a proof that no registered spec covers', () => {
  const legacyVersion = (version: string): ProofJson => ({ ...loadLegacyProof('casual-anchored'), version });

  it('is not opened for an unregistered version', () => {
    expect(openReplay(legacyVersion('1.1.0'), { documentId: 'a' })).toEqual({
      status: 'unavailable',
      code: 'spec-not-supported',
      support: { status: 'unsupported', declared: { version: '1.1.0' }, code: 'version-not-registered' },
      documentId: 'a',
      verification: { status: 'not-verified' },
    });
    expect(openReplay({ ...loadV2Proof('casual'), specVersion: 99 })).toMatchObject({ code: 'spec-not-supported' });
  });

  it.each<[string, Spec, string]>([
    ['languageSet in a legacy proof', 'legacy-typing-proof@1.2.0', 'languageSet'],
    ['a typing-proof@2 event in typing-proof@1', 'typing-proof@1', 'searchPerformed'],
    ['an event type of no spec', 'typing-proof@2', 'futureEdit'],
  ])('is not opened for an unknown event, and names its index: %s', (_label, spec, type) => {
    const result = openReplay(proofOf([splice(0, 0, 'a'), { type }, { type }], 'a', spec));

    expect(result).toMatchObject({ status: 'unavailable', code: 'structure-invalid', eventIndex: 1 });
  });

  it('is not opened for a broken event, even on request', () => {
    const proof = proofOf(BASIC, 'aXY');
    proof.proof.events[2] = null as never;

    for (const allowPartial of [false, true]) {
      expect(openReplay(proof, { allowPartial })).toMatchObject({
        status: 'unavailable',
        code: 'structure-invalid',
        eventIndex: 2,
      });
    }
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['an object without events', { version: '1.2.0' }],
    ['a structure problem outside the events', { ...proofOf(BASIC, 'aXY'), content: 1 }],
  ])('is not opened for %s, without blaming an event', (_label, input) => {
    const result = openReplay(input);

    expect(result).toMatchObject({ status: 'unavailable', code: 'structure-invalid', documentId: null });
    expect(result).not.toHaveProperty('eventIndex');
  });

  it.each<[string, ProofJson, string]>([
    [
      'an unregistered version',
      { ...proofOf(BASIC, 'aXY'), specVersion: 99, proof: proofOf(BASIC, 'aXY', 'typing-proof@1').proof },
      'spec-not-supported',
    ],
    ['an unknown event', proofOf([...BASIC, { type: 'futureEdit' }], 'aXY'), 'structure-invalid'],
  ])('is shown only as partial from the first event on request: %s', (_label, proof, code) => {
    const replay = replayOf(proof, { allowPartial: true });
    const gap = { code, fromEventIndex: 0, skippedEvents: 0 };

    expect(replay.support.status).not.toBe('supported');
    expect(replay.at(0)).toEqual({ status: 'partial', position: 0, content: '', gap });
    expect(replay.at(3)).toEqual({ status: 'partial', position: 3, content: 'aXY', gap });
    expect(replay.conclusion()).toEqual({ status: 'partial', content: 'aXY', gap });
    expect(replay.event(0).editReason).toEqual({ status: 'unavailable', reason: 'not-in-spec' });
  });
});

describe('the order of the events', () => {
  it('follows the recorded index when the times are equal or go backwards', () => {
    const events = [splice(0, 0, 'abc'), splice(1, 1, ''), splice(1, 1, 'XY')];
    const times = [500, 500, 100];
    const replay = replayOf(
      proofOf(
        events.map((event, i) => ({ ...event, timestamp: times[i] })),
        'aXY'
      )
    );

    expect(documentsOf(replay)).toEqual(['', 'abc', 'ac', 'aXY']);
    expect([...replay.frames()].map(({ event }) => [event.index, event.timestamp])).toEqual([
      [0, 500],
      [1, 500],
      [2, 100],
    ]);
  });

  it('is separate for each document of a submission', async () => {
    const second = proofOf([splice(0, 0, 'second'), { type: 'keyDown' }], 'second', 'typing-proof@1');
    const container = await readSubmission(
      filesOf({
        'b_proof.json': JSON.stringify(second),
        'a_proof.json': JSON.stringify(proofOf(BASIC, 'aXY')),
        'c_proof.json': '{',
      })
    );
    const [a, b, ...rest] = openSubmissionReplays(container);

    expect([a!.path, b!.path, rest]).toEqual(['a_proof.json', 'b_proof.json', []]);
    expect(documentsOf(opened(a!.opened))).toEqual(['', 'abc', 'ac', 'aXY']);
    expect(documentsOf(opened(b!.opened))).toEqual(['', 'second', 'second']);
    // 同じ index でも、どの文書のイベントかを識別子で見分けられる
    expect([a!, b!].map(({ opened: result }) => opened(result).event(1))).toMatchObject([
      { index: 1, documentId: 'a_proof.json', type: 'contentChange' },
      { index: 1, documentId: 'b_proof.json', type: 'keyDown' },
    ]);
    expect(opened(a!.opened).document.id).toBe('a_proof.json');
  });

  it('opens a single proof without a path, and passes allowPartial on', async () => {
    const container = await readSubmission(
      new TextEncoder().encode(JSON.stringify({ ...loadLegacyProof('exam-v1'), version: '1.1.0' }))
    );

    expect(openSubmissionReplays(container)).toMatchObject([{ opened: { status: 'unavailable', documentId: null } }]);
    const [only] = openSubmissionReplays(container, { allowPartial: true });
    expect(only).not.toHaveProperty('path');
    expect(only!.opened.status).toBe('opened');
  });

  it('does not accept a hand-made container', () => {
    expect(() => openSubmissionReplays({ proofs: [] } as never)).toThrow(TypeError);
  });
});

describe('the event view', () => {
  it('keeps the recorded values and the original index', () => {
    const range = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 };
    const replay = replayOf(proofOf([{ type: 'keyDown', data: { key: 'a' } }, splice(0, 0, 'a', { range })], 'a'), {
      documentId: 'main.c',
    });

    expect(replay.viewSchema).toBe(1);
    expect(replay.event(1)).toMatchObject({
      index: 1,
      documentId: 'main.c',
      timestamp: 100,
      type: 'contentChange',
      inputType: 'insertText',
      effect: 'edit',
      rangeOffset: 0,
      rangeLength: 0,
      range,
      execution: null,
      data: 'a',
    });
    expect(replay.event(0)).toMatchObject({ effect: 'none', editReason: null, range: null, data: { key: 'a' } });
  });

  it('names the effect on the document', () => {
    const events = [
      { type: 'templateInjection', data: { content: 'a' } },
      { type: 'contentSnapshot', data: 'a' },
      { type: 'contentChange', inputType: 'insertFromInternalPaste', data: 'a' },
    ];
    const replay = replayOf(proofOf(events, 'a'));

    expect([0, 1, 2].map((i) => replay.event(i).effect)).toEqual(['template', 'snapshot', 'internal-paste-audit']);
  });

  it('returns null for positions that were not recorded as numbers', () => {
    const range = { startLineNumber: '1', startColumn: 1, endLineNumber: 1, endColumn: 1 };
    const replay = replayOf(
      proofOf([{ ...splice(0, 0, 'a'), rangeOffset: '0', rangeLength: '0', range }], 'a', 'legacy-typing-proof@1.2.0')
    );

    expect(replay.event(0)).toMatchObject({ rangeOffset: null, rangeLength: null, range: null });
  });

  it('gives the reason of an edit only for the spec that records it', () => {
    const edit = { kind: 'replaceAll', group: 3, replacementSource: 'pasted' };
    const reasonIn = (spec: Spec, value: unknown) =>
      replayOf(proofOf([splice(0, 0, 'a', { edit: value })], 'a', spec)).event(0).editReason;

    expect(reasonIn('typing-proof@2', edit)).toEqual({ status: 'recorded', value: edit });
    expect(reasonIn('typing-proof@2', { ...edit, kind: 'telepathy' })).toMatchObject({ reason: 'malformed' });
    // ほかの仕様では hash に入らない欄なので、値があっても記録として返さない
    expect(reasonIn('typing-proof@1', edit)).toEqual({ status: 'unavailable', reason: 'not-in-spec' });
    expect(reasonIn('legacy-typing-proof@1.2.0', edit)).toMatchObject({ reason: 'not-in-spec' });
  });

  it('shows the record of a run, and says what was not recorded', () => {
    const missing = { status: 'unavailable', reason: 'not-recorded' };
    const result = { phase: 'result', filename: 'main.c', language: 'c', exitCode: null, elapsedMs: 30 };
    const events = [
      { type: 'codeExecution', data: null },
      { type: 'codeExecution', data: { phase: 'start', filename: 'main.c', language: 'c' } },
      { type: 'codeExecution', data: { ...result, outcome: 'timeout' } },
      { type: 'codeExecution', data: { ...result, outcome: 1, elapsedMs: '30' } },
    ];
    const replay = replayOf(proofOf(events, ''));

    expect([0, 1, 2, 3].map((i) => replay.event(i).execution)).toEqual([
      { phase: 'start', outcome: missing, exitCode: missing, elapsedMs: missing },
      { phase: 'start', outcome: missing, exitCode: missing, elapsedMs: missing },
      {
        phase: 'result',
        outcome: { status: 'recorded', value: 'timeout' },
        exitCode: { status: 'recorded', value: null },
        elapsedMs: { status: 'recorded', value: 30 },
      },
      {
        phase: 'result',
        outcome: { status: 'unavailable', reason: 'malformed' },
        exitCode: { status: 'recorded', value: null },
        elapsedMs: { status: 'unavailable', reason: 'malformed' },
      },
    ]);
  });
});

describe('the link between the replay and the original', () => {
  it('does not change when the original is rewritten after opening', () => {
    const proof = proofOf([...BASIC, { type: 'keyDown', data: { key: 'a' } }], 'aXY');
    const replay = replayOf(proof);
    proof.proof.events[0]!.data = 'zzz';
    (proof.proof.events[3]!.data as { key: string }).key = 'z';
    proof.proof.events.push(splice(0, 0, 'more'));
    proof.content = 'zzz';

    expect(documentsOf(replay)).toEqual(['', 'abc', 'ac', 'aXY', 'aXY']);
    expect(replay.event(3).data).toEqual({ key: 'a' });
    expect(replay.conclusion().status).toBe('complete');
  });

  it('does not let a caller rewrite the recorded values or claim another verification', () => {
    const replay = replayOf(proofOf([{ type: 'keyDown', data: { key: 'a', nested: [1] } }], ''));
    const data = replay.event(0).data as { key: string; nested: number[] };

    expect(() => {
      data.key = 'z';
    }).toThrow(TypeError);
    expect(() => data.nested.push(2)).toThrow(TypeError);
    expect(() => {
      (replay as { verification: unknown }).verification = { status: 'checked' };
    }).toThrow(TypeError);
    expect(() => {
      (replay.support as { status: string }).status = 'unsupported';
    }).toThrow(TypeError);
  });

  it('copies deeply nested data without overflowing the stack', () => {
    const depth = 50_000;
    const data = JSON.parse(`${'['.repeat(depth)}${']'.repeat(depth)}`) as unknown;

    expect(replayOf(proofOf([{ type: 'keyDown', data }], '')).eventCount).toBe(1);
  });

  it('says that a replay was not verified, whatever the proof claims', () => {
    const proof = { ...proofOf(BASIC, 'aXY'), filename: 'main.c' };

    expect(replayOf(proof).verification).toEqual({ status: 'not-verified' });
    expect(replayOf(proof).document).toEqual({ id: null, filename: 'main.c' });
    expect(replayOf({ ...loadLegacyProof('casual-anchored'), verified: true }).verification.status).toBe(
      'not-verified'
    );
  });

  it(
    'attaches the verification of the same copy, not of the object the caller keeps',
    async () => {
      const proof = loadV2Proof('casual');
      const content = proof.content;
      const pending = verifyAndOpenReplay(proof, frozenOptions(), { documentId: 'main.c' });
      proof.content = 'tampered while verifying';
      proof.proof.events[0]!.type = 'futureEdit';
      const replay = opened(await pending);

      expect(replay.document.id).toBe('main.c');
      expect(replay.conclusion()).toEqual({ status: 'complete', content });
      expect(replay.verification).toEqual({
        status: 'checked',
        result: await verifyProof(loadV2Proof('casual'), frozenOptions()),
      });
      expect(replay.verification).toMatchObject({ result: { decision: 'accepted' } });
    },
    FULL_VERIFY_TIMEOUT_MS
  );

  it('keeps the scope and the failure of the verification', async () => {
    const tampered = loadV1Proof('casual');
    tampered.content = `${tampered.content as string}!`;
    const replay = opened(await verifyAndOpenReplay(tampered, frozenOptions({ mode: 'fast' })));

    expect(replay.verification).toMatchObject({
      status: 'checked',
      result: { decision: 'rejected', evaluation: { mode: 'fast' }, checks: { posw: { status: 'not-checked' } } },
    });
    expect(replay.conclusion().status).toBe('content-mismatch');
  });

  it('keeps the verification when the proof cannot be opened, and requires the trust input', async () => {
    const unsupported = { ...loadV2Proof('casual'), specVersion: 99 };

    expect(await verifyAndOpenReplay(unsupported, frozenOptions())).toMatchObject({
      status: 'unavailable',
      verification: { status: 'checked', result: { decision: 'unsupported' } },
    });
    await expect(verifyAndOpenReplay(unsupported, {} as never)).rejects.toThrow(TypeError);
  });
});
