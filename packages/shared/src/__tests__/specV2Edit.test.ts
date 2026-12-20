/**
 * typing-proof@2 の編集の原因 `edit` の規則 (#1140、system-spec §4.12、ADR-0069 決定 2)。
 *
 * event の hash (`computeEventHashV2`) の入口で確かめる: 形の合わない `edit` を持つイベントは hash を計算できない。
 * 下の一覧は仕様の写しで、実装の定数 (`EDIT_KINDS_V2`) からは導かない。
 */

import { describe, expect, it } from 'vitest';
import { EDIT_KINDS_V2, computeEventHashV2 } from '../specs/typingProofV2/index.js';
import {
  EVENT_DATA,
  REPLACE_ALL_EVENT,
  TYPE_EVENT,
  plainEvent,
  rejectionOf,
  withField,
  withoutKey,
} from './specV2Samples.js';

const REPLACE_KINDS = ['replace', 'replaceAll'];
const OTHER_KINDS = [
  'type',
  'composition',
  'paste',
  'cut',
  'delete',
  'drag',
  'drop',
  'suggest',
  'snippet',
  'inlineCompletion',
  'codeAction',
  'command',
  'undo',
  'redo',
  'program',
  'unknown',
];
const SOURCES = ['typed', 'pasted', 'internal', 'mixed', 'unknown'];

const withEdit = (edit: unknown) => ({ ...TYPE_EVENT, edit });
const rejection = (event: object) => rejectionOf(() => computeEventHashV2(event as never));

describe('edit.kind', () => {
  it('has exactly the kinds of the spec', () => {
    expect([...EDIT_KINDS_V2].sort()).toEqual([...REPLACE_KINDS, ...OTHER_KINDS].sort());
  });

  it.each(OTHER_KINDS)('accepts %s without a replacement source', (kind) => {
    expect(rejection(withEdit({ kind, group: 0, replacementSource: null }))).toBe('accepted');
  });

  it.each([
    ['a Monaco source name that is not a kind', 'inlineCompletionAccept'],
    ['a kind in another case', 'Type'],
    ['an empty string', ''],
    ['null', null],
    ['an array holding a kind', ['type']],
  ])('rejects %s', (_name, kind) => {
    expect(rejection(withEdit({ kind, group: 0, replacementSource: null }))).toEqual({
      code: 'field-invalid',
      path: 'edit.kind',
    });
  });
});

describe('edit is required on contentChange', () => {
  it('rejects a contentChange without edit', () => {
    expect(rejection(withoutKey(TYPE_EVENT, 'edit'))).toEqual({ code: 'not-an-object', path: 'edit' });
  });

  it('rejects a contentChange whose edit is null', () => {
    expect(rejection(withEdit(null))).toEqual({ code: 'not-an-object', path: 'edit' });
  });

  it.each(['kind', 'group', 'replacementSource'])('rejects an edit without %s', (key) => {
    expect(rejection(withEdit(withoutKey(TYPE_EVENT.edit, key)))).toEqual({ code: 'key-set-mismatch', path: 'edit' });
  });

  it('rejects an edit with an extra key', () => {
    expect(rejection(withEdit({ ...TYPE_EVENT.edit, source: 'keyboard' }))).toEqual({
      code: 'key-set-mismatch',
      path: 'edit',
    });
  });
});

describe('edit.group', () => {
  it.each([0, 1, 12345])('accepts %d', (group) => {
    expect(rejection(withField(TYPE_EVENT, 'edit.group', group))).toBe('accepted');
  });

  it.each([
    ['a negative number', -1],
    ['a fraction', 1.5],
    ['a string', '1'],
    ['null', null],
    ['an unsafe integer', 2 ** 53],
  ])('rejects %s', (_name, group) => {
    expect(rejection(withField(TYPE_EVENT, 'edit.group', group))).toEqual({
      code: 'field-invalid',
      path: 'edit.group',
    });
  });
});

describe('edit.replacementSource follows edit.kind', () => {
  const REJECTED = { code: 'field-invalid', path: 'edit.replacementSource' };

  it.each(REPLACE_KINDS.flatMap((kind) => SOURCES.map((source) => [kind, source])))(
    'accepts %s with the source %s',
    (kind, replacementSource) => {
      expect(rejection(withEdit({ kind, group: 0, replacementSource }))).toBe('accepted');
    }
  );

  it.each(REPLACE_KINDS)('rejects %s without a source', (kind) => {
    expect(rejection(withEdit({ kind, group: 0, replacementSource: null }))).toEqual(REJECTED);
  });

  it.each(REPLACE_KINDS)('rejects %s with an unknown source', (kind) => {
    expect(rejection(withEdit({ kind, group: 0, replacementSource: 'clipboard' }))).toEqual(REJECTED);
  });

  it.each(OTHER_KINDS)('rejects %s with a source', (kind) => {
    expect(rejection(withEdit({ kind, group: 0, replacementSource: 'typed' }))).toEqual(REJECTED);
  });
});

describe('edit is null on every other event', () => {
  const dataOf = (type: string): unknown => EVENT_DATA[type] ?? null;

  it.each([
    'contentSnapshot',
    'externalInput',
    'templateInjection',
    'keyDown',
    'copyOperation',
    'languageSet',
    ...Object.keys(EVENT_DATA),
  ])('rejects an edit on %s', (type) => {
    const event = { ...plainEvent(type, dataOf(type)), edit: REPLACE_ALL_EVENT.edit };
    expect(rejection(event)).toEqual({ code: 'field-invalid', path: 'edit' });
  });

  it('rejects an empty edit object on an event that is not a content change', () => {
    expect(rejection({ ...plainEvent('keyDown', null), edit: {} })).toEqual({ code: 'field-invalid', path: 'edit' });
  });
});
