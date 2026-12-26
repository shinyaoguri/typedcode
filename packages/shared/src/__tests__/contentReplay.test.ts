import { describe, expect, it } from 'vitest';
import { offsetFromRange, replayEditOf, replayStepOf, spliceText } from '../typingProof/replay.js';
import type { StoredEvent } from '../types.js';
import { verifyContentReplay } from '../verification.js';

/** 1 イベントの適用の規則 (`replayStepOf`) と、内容再生 (`verifyContentReplay`) が適用できないイベントを拒否すること (#1398) */

function event(fields: Partial<Omit<StoredEvent, 'data'>> & { data?: unknown }): StoredEvent {
  return { sequence: 0, timestamp: 0, type: 'contentChange', data: null, ...fields } as StoredEvent;
}

const insert = (rangeOffset: number, data: string, rangeLength = 0): StoredEvent =>
  event({ inputType: 'insertText', data, rangeOffset, rangeLength });

const DOCUMENT = 'ab\ncd';

describe('replayStepOf', () => {
  it('replaces the recorded range', () => {
    expect(replayStepOf(DOCUMENT, insert(1, 'X', 2))).toEqual({
      kind: 'edit',
      edit: { offset: 1, rangeLength: 2, text: 'X' },
    });
    expect(spliceText(DOCUMENT, { offset: 1, rangeLength: 2, text: 'X' })).toBe('aXcd');
  });

  it('treats a missing range length as an insertion', () => {
    expect(replayStepOf(DOCUMENT, event({ data: 'X', rangeOffset: 2 }))).toEqual({
      kind: 'edit',
      edit: { offset: 2, rangeLength: 0, text: 'X' },
    });
  });

  it.each([
    ['templateInjection', { content: 'new' }],
    ['contentSnapshot', 'new'],
  ] as const)('replaces the whole document with a %s', (type, data) => {
    expect(replayStepOf(DOCUMENT, event({ type, data }))).toEqual({
      kind: 'edit',
      edit: { offset: 0, rangeLength: DOCUMENT.length, text: 'new' },
    });
  });

  it('leaves the document alone for the internal paste audit event and for other event types', () => {
    const audit = event({ inputType: 'insertFromInternalPaste', data: 'pasted', rangeLength: 6 });
    expect(replayStepOf(DOCUMENT, audit)).toEqual({ kind: 'none' });
    expect(replayStepOf(DOCUMENT, event({ type: 'cursorPositionChange' }))).toEqual({ kind: 'none' });
    expect(replayEditOf(DOCUMENT, audit)).toBeNull();
  });

  it('accepts an edit that ends exactly at the end of the document', () => {
    expect(replayStepOf(DOCUMENT, insert(DOCUMENT.length, 'X')).kind).toBe('edit');
    expect(replayStepOf(DOCUMENT, insert(3, 'X', 2)).kind).toBe('edit');
  });
});

describe('offsetFromRange', () => {
  const at = (startLineNumber: number, startColumn: number): number | null =>
    offsetFromRange(
      DOCUMENT,
      event({ range: { startLineNumber, startColumn, endLineNumber: startLineNumber, endColumn: startColumn } })
    );

  it('converts a 1-origin line and column', () => {
    expect([at(1, 1), at(1, 3), at(2, 1), at(2, 3)]).toEqual([0, 2, 3, 5]);
  });

  it('has no offset outside the document or without a range', () => {
    expect([at(0, 1), at(3, 1), at(1, 0), at(1, 4)]).toEqual([null, null, null, null]);
    expect(offsetFromRange(DOCUMENT, event({}))).toBeNull();
  });
});

describe('an event that cannot be applied', () => {
  const start = event({ type: 'templateInjection', data: { content: DOCUMENT } });

  it.each([
    [
      'a template without content',
      event({ type: 'templateInjection', data: {} }),
      'template-data-invalid',
      'Invalid template injection data at event 1',
    ],
    [
      'a template that is null',
      event({ type: 'templateInjection', data: null }),
      'template-data-invalid',
      'Invalid template injection data at event 1',
    ],
    [
      'a snapshot that is not a string',
      event({ type: 'contentSnapshot', data: null }),
      'snapshot-data-invalid',
      'Invalid content snapshot data at event 1',
    ],
    [
      'an edit without a string',
      event({ data: null, rangeOffset: 0 }),
      'edit-data-invalid',
      'Invalid content change data at event 1',
    ],
    ['an edit without a position', event({ data: 'X' }), 'edit-out-of-bounds', undefined],
    ['a negative offset', insert(-1, 'X'), 'edit-out-of-bounds', undefined],
    ['a negative length', insert(2, 'X', -1), 'edit-out-of-bounds', undefined],
    ['an offset past the end', insert(6, 'X'), 'edit-out-of-bounds', undefined],
    ['a range past the end', insert(4, 'X', 2), 'edit-out-of-bounds', undefined],
  ] as const)('reports %s', (_name, broken, code, reason) => {
    expect(replayStepOf(DOCUMENT, broken)).toEqual({ kind: 'invalid', code });
    expect(replayEditOf(DOCUMENT, broken)).toBeNull();
    expect(verifyContentReplay([start, broken], DOCUMENT)).toEqual({
      valid: false,
      reason: reason ?? 'Content change range is out of bounds at event 1',
      errorAt: 1,
    });
  });
});
