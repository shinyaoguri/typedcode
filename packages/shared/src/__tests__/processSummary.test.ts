/**
 * プロセス要約 (Phase 8 W3) の抽出テスト。
 * summarizeProcess は純関数なので実体を直接使う。イベントは最小限のフィールドで合成する。
 */

import { describe, expect, it } from 'vitest';
import { summarizeProcess, PROCESS_PAUSE_THRESHOLD_MS, PROCESS_FOCUS_BURST_MIN_CHARS } from '../processSummary.js';
import type { StoredEvent } from '../types/proof.js';

let seq = 0;

function makeEvent(partial: Partial<StoredEvent> & { type: StoredEvent['type']; timestamp: number }): StoredEvent {
  return {
    sequence: seq++,
    inputType: null,
    data: null,
    rangeOffset: null,
    rangeLength: null,
    range: null,
    previousHash: null,
    posw: { iterations: 10000, nonce: '0'.repeat(32), intermediateHash: '0'.repeat(64), computeTimeMs: 1 },
    hash: '0'.repeat(64),
    description: null,
    isMultiLine: null,
    deletedLength: null,
    insertedText: null,
    insertLength: null,
    deleteDirection: null,
    selectedText: null,
    ...partial,
  } as StoredEvent;
}

function insert(timestamp: number, text: string): StoredEvent {
  return makeEvent({ type: 'contentChange', timestamp, inputType: 'insertText', data: text, rangeLength: 0 });
}

function del(timestamp: number, length: number): StoredEvent {
  return makeEvent({
    type: 'contentChange',
    timestamp,
    inputType: 'deleteContentBackward',
    data: '',
    rangeLength: length,
  });
}

function focus(timestamp: number, focused: boolean): StoredEvent {
  return makeEvent({ type: 'focusChange', timestamp, data: { focused } });
}

describe('summarizeProcess — counts', () => {
  it('returns an all-zero summary for an empty event list', () => {
    const s = summarizeProcess([]);
    expect(s.totalEvents).toBe(0);
    expect(s.durationMs).toBe(0);
    expect(s.moments).toEqual([]);
    expect(s.deletionRatio).toBeNull();
  });

  it('counts inserted and deleted characters from hashed fields (data / rangeLength)', () => {
    const s = summarizeProcess([insert(0, 'abc'), del(100, 2), insert(200, 'd')]);
    expect(s.insertedChars).toBe(4);
    expect(s.deletedChars).toBe(2);
    expect(s.deletionRatio).toBe(0.5);
    expect(s.contentChangeCount).toBe(3);
  });

  it('measures duration from first to last event timestamp', () => {
    const s = summarizeProcess([insert(1000, 'a'), insert(61_000, 'b')]);
    expect(s.durationMs).toBe(60_000);
  });
});

describe('summarizeProcess — moments', () => {
  it('records the first code execution as a first-run moment', () => {
    const s = summarizeProcess([
      insert(0, 'a'),
      makeEvent({ type: 'codeExecution', timestamp: 500 }),
      makeEvent({ type: 'codeExecution', timestamp: 900 }),
    ]);
    expect(s.executionCount).toBe(2);
    const firstRun = s.moments.find((m) => m.kind === 'first-run');
    expect(firstRun?.fromEventIndex).toBe(1);
  });

  it('detects the longest editing pause between content changes', () => {
    const gap = PROCESS_PAUSE_THRESHOLD_MS + 5_000;
    const s = summarizeProcess([insert(0, 'a'), insert(gap, 'b'), insert(gap + 100, 'c')]);
    expect(s.pauseCount).toBe(1);
    expect(s.longestPauseMs).toBe(gap);
    const pause = s.moments.find((m) => m.kind === 'longest-pause');
    expect(pause?.fromEventIndex).toBe(0);
    expect(pause?.toEventIndex).toBe(1);
  });

  it('does not let non-editing events (mouse) mask an editing pause', () => {
    const gap = PROCESS_PAUSE_THRESHOLD_MS + 1_000;
    const s = summarizeProcess([
      insert(0, 'a'),
      makeEvent({
        type: 'mousePositionChange',
        timestamp: gap / 2,
        data: { x: 1, y: 1, clientX: 1, clientY: 1, screenX: 1, screenY: 1 },
      }),
      insert(gap, 'b'),
    ]);
    expect(s.pauseCount).toBe(1);
  });

  it('aggregates consecutive deletions into one rewrite run (not a single char)', () => {
    // Backspace 連打 = 1 文字ずつの削除イベント。これを 1 つの書き直しとして束ねる。
    const s = summarizeProcess([
      insert(0, 'abcdefghij'),
      del(100, 1),
      del(200, 1),
      del(300, 1),
      del(400, 1),
      insert(500, 'X'), // 純挿入で削除ランが締まる
    ]);
    const m = s.moments.find((x) => x.kind === 'largest-deletion');
    expect(m?.fromEventIndex).toBe(1);
    expect(m?.toEventIndex).toBe(4);
    expect(m?.value).toBe(4); // 1+1+1+1 = 4 文字を 1 ランとして集計
  });

  it('keeps separate deletion runs apart when broken by an insert', () => {
    const s = summarizeProcess([
      insert(0, 'abcdef'),
      del(100, 2),
      insert(200, 'x'),
      del(300, 5), // 別ラン (こちらが最大)
      del(400, 1),
    ]);
    const m = s.moments.find((x) => x.kind === 'largest-deletion');
    expect(m?.fromEventIndex).toBe(3);
    expect(m?.value).toBe(6); // 5+1
  });

  it('records a focus-return burst when enough characters follow a refocus', () => {
    const burstText = 'x'.repeat(PROCESS_FOCUS_BURST_MIN_CHARS);
    const s = summarizeProcess([insert(0, 'a'), focus(1_000, false), focus(60_000, true), insert(61_000, burstText)]);
    expect(s.focusLossCount).toBe(1);
    const m = s.moments.find((x) => x.kind === 'focus-return-burst');
    expect(m?.fromEventIndex).toBe(2);
    expect(m?.value).toBe(PROCESS_FOCUS_BURST_MIN_CHARS);
  });

  it('does not record a focus-return burst below the threshold', () => {
    const s = summarizeProcess([insert(0, 'a'), focus(1_000, false), focus(60_000, true), insert(61_000, 'short')]);
    expect(s.moments.find((x) => x.kind === 'focus-return-burst')).toBeUndefined();
  });

  it('records prohibited external input as moments with character counts', () => {
    const s = summarizeProcess([
      insert(0, 'a'),
      makeEvent({
        type: 'contentChange',
        timestamp: 100,
        inputType: 'insertFromPaste',
        data: 'pasted!',
        rangeLength: 0,
      }),
    ]);
    expect(s.externalInputCount).toBe(1);
    const m = s.moments.find((x) => x.kind === 'external-input');
    expect(m?.fromEventIndex).toBe(1);
    expect(m?.value).toBe(7);
  });

  it('extracts the debug cycle: first failed run and first success after failure (ADR-0021)', () => {
    const run = (timestamp: number, outcome: 'success' | 'failure'): StoredEvent[] => [
      makeEvent({ type: 'codeExecution', timestamp, data: { phase: 'start', filename: 'a.c', language: 'c' } }),
      makeEvent({
        type: 'codeExecution',
        timestamp: timestamp + 100,
        data: {
          phase: 'result',
          filename: 'a.c',
          language: 'c',
          outcome,
          exitCode: outcome === 'success' ? 0 : 1,
          elapsedMs: 100,
        },
      }),
    ];
    const s = summarizeProcess([...run(0, 'failure'), ...run(1000, 'failure'), ...run(2000, 'success')]);
    expect(s.executionCount).toBe(3);
    expect(s.hasRunResults).toBe(true);
    expect(s.runFailureCount).toBe(2);
    expect(s.runSuccessCount).toBe(1);
    expect(s.moments.find((m) => m.kind === 'first-failed-run')?.fromEventIndex).toBe(1);
    expect(s.moments.find((m) => m.kind === 'first-success-after-failure')?.fromEventIndex).toBe(5);
  });

  it('does not flag success-after-failure when the first run already succeeds', () => {
    const s = summarizeProcess([
      makeEvent({ type: 'codeExecution', timestamp: 0, data: { phase: 'start', filename: 'a.c', language: 'c' } }),
      makeEvent({
        type: 'codeExecution',
        timestamp: 100,
        data: { phase: 'result', filename: 'a.c', language: 'c', outcome: 'success', exitCode: 0 },
      }),
    ]);
    expect(s.moments.find((m) => m.kind === 'first-success-after-failure')).toBeUndefined();
    expect(s.runSuccessCount).toBe(1);
  });

  it('counts a timed-out run as a failure so it opens a debug cycle (#290)', () => {
    const s = summarizeProcess([
      makeEvent({
        type: 'codeExecution',
        timestamp: 0,
        data: { phase: 'start', filename: 'a.js', language: 'javascript' },
      }),
      makeEvent({
        type: 'codeExecution',
        timestamp: 30_000,
        data: { phase: 'result', filename: 'a.js', language: 'javascript', outcome: 'timeout', exitCode: null },
      }),
    ]);
    expect(s.runFailureCount).toBe(1);
    expect(s.runSuccessCount).toBe(0);
    expect(s.moments.find((m) => m.kind === 'first-failed-run')?.fromEventIndex).toBe(1);
  });

  it('ignores an unknown future outcome value instead of counting it either way', () => {
    const s = summarizeProcess([
      makeEvent({
        type: 'codeExecution',
        timestamp: 0,
        data: { phase: 'start', filename: 'a.js', language: 'javascript' },
      }),
      makeEvent({
        type: 'codeExecution',
        timestamp: 100,
        data: {
          phase: 'result',
          filename: 'a.js',
          language: 'javascript',
          outcome: 'from-the-future' as unknown as 'timeout',
          exitCode: null,
        },
      }),
    ]);
    expect(s.executionCount).toBe(1);
    expect(s.hasRunResults).toBe(true);
    expect(s.runFailureCount).toBe(0);
    expect(s.runSuccessCount).toBe(0);
  });

  it('treats legacy codeExecution events without data as run starts with unknown results', () => {
    const s = summarizeProcess([makeEvent({ type: 'codeExecution', timestamp: 0 })]);
    expect(s.executionCount).toBe(1);
    expect(s.hasRunResults).toBe(false);
    expect(s.runSuccessCount).toBe(0);
    expect(s.runFailureCount).toBe(0);
  });

  it('collects reflection notes from reflectionNote events (ADR-0022)', () => {
    const s = summarizeProcess([
      insert(0, 'a'),
      makeEvent({ type: 'reflectionNote', timestamp: 100, data: { text: '再帰で詰まったので紙に書いた' } }),
    ]);
    expect(s.reflectionNotes).toEqual(['再帰で詰まったので紙に書いた']);
  });

  it('ignores empty reflection notes', () => {
    const s = summarizeProcess([makeEvent({ type: 'reflectionNote', timestamp: 0, data: { text: '' } })]);
    expect(s.reflectionNotes).toEqual([]);
  });

  it('counts a multi-line bulk insertion (AI/snippet via Tab) as external input', () => {
    const s = summarizeProcess([
      insert(0, 'a'),
      makeEvent({
        type: 'contentChange',
        timestamp: 100,
        inputType: 'insertReplacementText',
        data: 'int f() {\n  return 0;\n}',
        rangeLength: 0,
      }),
    ]);
    expect(s.externalInputCount).toBe(1);
    expect(s.moments.find((x) => x.kind === 'external-input')?.fromEventIndex).toBe(1);
  });

  it('does not count single-line editor completions (brackets / Tab) as external input', () => {
    const s = summarizeProcess([
      makeEvent({
        type: 'contentChange',
        timestamp: 0,
        inputType: 'insertReplacementText',
        data: '()',
        rangeLength: 0,
      }),
      makeEvent({
        type: 'contentChange',
        timestamp: 50,
        inputType: 'insertReplacementText',
        data: 'printf',
        rangeLength: 0,
      }),
    ]);
    expect(s.externalInputCount).toBe(0);
  });

  it('does not count internal paste (allowed input) as external input', () => {
    const s = summarizeProcess([
      makeEvent({
        type: 'contentChange',
        timestamp: 0,
        inputType: 'insertFromInternalPaste',
        data: 'own code',
        rangeLength: 0,
      }),
    ]);
    expect(s.externalInputCount).toBe(0);
  });

  it('counts a contentSnapshot that diverges from the replayed document as external input (#175)', () => {
    const s = summarizeProcess([
      makeEvent({
        type: 'contentChange',
        timestamp: 0,
        inputType: 'insertText',
        data: 'a',
        rangeOffset: 0,
        rangeLength: 0,
      }),
      makeEvent({ type: 'contentSnapshot', timestamp: 100, data: 'int ai() {\n  return 42;\n}\n' }),
    ]);
    expect(s.externalInputCount).toBe(1);
    expect(s.moments.find((x) => x.kind === 'external-input')?.fromEventIndex).toBe(1);
  });

  it('does not count the regular contentSnapshot that matches the replayed document (#175)', () => {
    const s = summarizeProcess([
      makeEvent({
        type: 'contentChange',
        timestamp: 0,
        inputType: 'insertText',
        data: 'a',
        rangeOffset: 0,
        rangeLength: 0,
      }),
      makeEvent({ type: 'contentSnapshot', timestamp: 100, data: 'a' }),
    ]);
    expect(s.externalInputCount).toBe(0);
  });

  it('sorts moments by event index', () => {
    const gap = PROCESS_PAUSE_THRESHOLD_MS + 1_000;
    const s = summarizeProcess([
      insert(0, 'abcdef'),
      del(100, 4),
      insert(gap + 100, 'b'),
      makeEvent({ type: 'codeExecution', timestamp: gap + 200 }),
    ]);
    const indexes = s.moments.map((m) => m.fromEventIndex);
    expect([...indexes].sort((a, b) => a - b)).toEqual(indexes);
  });
});

describe('summarizeProcess — internal paste audit events (#991)', () => {
  /** 打鍵の挿入 (rangeOffset 付き。Monaco の変更から作る contentChange の形) */
  function typed(timestamp: number, offset: number, text: string): StoredEvent {
    return makeEvent({
      type: 'contentChange',
      timestamp,
      inputType: 'insertText',
      data: text,
      rangeOffset: offset,
      rangeLength: 0,
    });
  }

  function copy(timestamp: number, text: string): StoredEvent {
    return makeEvent({ type: 'copyOperation', timestamp, data: text });
  }

  /**
   * 内部ペーストの記録: 監査イベント (rangeOffset なし・rangeLength は貼った文字数。文書は変えない) と、
   * 実際の挿入 (rangeOffset 付き。選択範囲を置き換えるなら rangeLength はその長さ) の 2 件
   */
  function internalPaste(timestamp: number, offset: number, text: string, replacedLength = 0): StoredEvent[] {
    return [
      makeEvent({
        type: 'contentChange',
        timestamp,
        inputType: 'insertFromInternalPaste',
        data: text,
        rangeLength: text.length,
      }),
      makeEvent({
        type: 'contentChange',
        timestamp: timestamp + 1,
        inputType: replacedLength > 0 ? 'replaceContent' : 'insertText',
        data: text,
        rangeOffset: offset,
        rangeLength: replacedLength,
      }),
    ];
  }

  it('counts a copy-and-append internal paste once and as no deletion', () => {
    const s = summarizeProcess([typed(0, 0, 'abcde'), copy(100, 'abcde'), ...internalPaste(200, 5, 'abcde')]);
    expect({
      insertedChars: s.insertedChars,
      deletedChars: s.deletedChars,
      contentChangeCount: s.contentChangeCount,
      deletionRatio: s.deletionRatio,
    }).toEqual({ insertedChars: 10, deletedChars: 0, contentChangeCount: 2, deletionRatio: 0 });
  });

  it('does not let an audit event lengthen the deletion run it follows', () => {
    const s = summarizeProcess([typed(0, 0, 'abcde'), del(100, 2), copy(200, 'abc'), ...internalPaste(300, 3, 'abc')]);
    expect(s.moments.find((x) => x.kind === 'largest-deletion')?.value).toBe(2);
  });

  it('does not let an audit event add to the input right after a focus return', () => {
    const text = 'x'.repeat(PROCESS_FOCUS_BURST_MIN_CHARS + 10);
    const s = summarizeProcess([
      typed(0, 0, text),
      copy(100, text),
      focus(200, false),
      focus(5_000, true),
      ...internalPaste(5_100, text.length, text),
    ]);
    expect(s.moments.find((x) => x.kind === 'focus-return-burst')?.value).toBe(text.length);
  });

  it('still counts the selection an internal paste replaces as deleted characters', () => {
    const s = summarizeProcess([
      typed(0, 0, 'hello world'),
      copy(100, 'hello'),
      ...internalPaste(200, 6, 'hello', 'world'.length),
    ]);
    expect(s.deletedChars).toBe('world'.length);
  });
});
