/**
 * Monaco の変更イベントから編集の原因 `edit.kind` を決める純関数のテスト (#1143)。
 *
 * 操作ごとの値は `fixtures/monacoEditReasons.ts` の観察の一覧を使う (今の Monaco がその値を出すことは E2E の
 * `monaco-edit-reasons.spec.ts` が確かめる)。ここでは、読めない・知らない値を推定しないことも見る。
 */

import { describe, expect, it } from 'vitest';
import { editKindOf, withComposition, type EditReasonEvent } from '../editReason.js';
import { MONACO_EDIT_REASONS, type MonacoEditReason } from './fixtures/monacoEditReasons.js';

const { type, paste, applyEdits, replaceAll } = MONACO_EDIT_REASONS;

function event(reasons: readonly Pick<MonacoEditReason, 'metadata'>[], history?: 'undo' | 'redo'): EditReasonEvent {
  return {
    isUndoing: history === 'undo',
    isRedoing: history === 'redo',
    detailedReasons: reasons.map(({ metadata }) => ({ metadata })),
  };
}

describe('editKindOf', () => {
  it.each(Object.entries<MonacoEditReason>(MONACO_EDIT_REASONS))(
    'names the operation behind every observed Monaco reason (%s)',
    (_name, reason) => {
      expect(editKindOf(event([reason])), reason.operation).toBe(reason.kind);
    }
  );

  it.each(['undo', 'redo'] as const)('reports %s by the mark on the event before reading the reason', (history) => {
    expect(editKindOf(event([applyEdits], history))).toBe(history);
    expect(editKindOf(event([replaceAll], history))).toBe(history);
  });

  it('files a command it has not seen under command, as the decided table does', () => {
    const metadata = { source: 'cursor', kind: 'executeCommands', detailedSource: 'editor.action.moveLinesUpAction' };
    expect(editKindOf(event([{ metadata }]))).toBe('command');
  });

  it('agrees on one kind when an event carries the same cause twice', () => {
    expect(editKindOf(event([paste, paste]))).toBe('paste');
  });

  it('gives up when the causes of one event disagree', () => {
    expect(editKindOf(event([type, paste]))).toBe('unknown');
  });

  it.each<[string, unknown]>([
    ['is missing', undefined],
    ['is empty', []],
    ['is not an array', { metadata: type.metadata }],
    ['holds null', [null]],
    ['holds a reason without metadata', [{}]],
    ['holds metadata that is not an object', [{ metadata: 'type' }]],
    ['names an unknown source', [{ metadata: { source: 'Chat.applyEdits' } }]],
    ['names an unknown cursor kind', [{ metadata: { source: 'cursor', kind: 'dictation' } }]],
    ['names a command without an id', [{ metadata: { source: 'cursor', kind: 'executeCommand' } }]],
    ['names an edit without a name', [{ metadata: { source: 'unknown' } }]],
    ['claims a code action, which Monaco does not tell apart today', [{ metadata: { source: 'codeAction' } }]],
  ])('returns unknown instead of guessing when detailedReasons %s', (_name, detailedReasons) => {
    expect(editKindOf({ isUndoing: false, isRedoing: false, detailedReasons })).toBe('unknown');
  });
});

describe('withComposition', () => {
  it.each(['composing', 'committed'] as const)(
    'turns a typed character that belongs to a composition (%s) into a composition edit',
    (attribution) => {
      expect(withComposition('type', attribution)).toBe('composition');
    }
  );

  it('keeps a typed character outside a composition as typed', () => {
    expect(withComposition('type', 'none')).toBe('type');
  });

  it('keeps a cause other than typing even while a composition is open', () => {
    expect(withComposition('paste', 'composing')).toBe('paste');
  });
});
