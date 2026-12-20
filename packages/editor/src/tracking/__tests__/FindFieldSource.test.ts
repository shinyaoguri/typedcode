/**
 * FindFieldSource (#1143) のテスト: 検索欄・置換欄の文字列の出どころ。
 *
 * 置換では `pasted` と `mixed` が外部からの貼り付けと同じに扱われるので、外から入れた文字列が残っていれば必ずこの
 * どちらかになること、外部が無ければどちらにもならないことを見る。
 */

import { describe, expect, it } from 'vitest';
import { FindFieldSource } from '../FindFieldSource.js';

/** 1 文字ずつ打つ (`input` の `data` は打った 1 文字) */
function type(field: FindFieldSource, text: string): void {
  for (const char of text) field.insert(field.current + char, 'typed', char);
}
const paste = (field: FindFieldSource, text: string, origin: 'pasted' | 'internal' = 'pasted') =>
  field.insert(field.current + text, origin, text);

describe('FindFieldSource', () => {
  it('reports typed text as typed', () => {
    const field = new FindFieldSource();
    type(field, 'abc');
    expect(field.source).toBe('typed');
  });

  it('reports text pasted from outside as pasted', () => {
    const field = new FindFieldSource();
    paste(field, 'xy');
    expect(field.source).toBe('pasted');
  });

  it('reports text pasted from the session as internal', () => {
    const field = new FindFieldSource();
    paste(field, 'xy', 'internal');
    expect(field.source).toBe('internal');
  });

  it('reports text that Monaco seeded from the code as internal, whatever was there before', () => {
    const field = new FindFieldSource();
    paste(field, 'xy');
    field.seed('counter');
    expect(field.source).toBe('internal');
  });

  it('reports external text with typed characters around it as mixed', () => {
    const field = new FindFieldSource();
    type(field, 'a');
    paste(field, 'xy');
    expect(field.source).toBe('mixed');
  });

  it('reports external text together with unexplained characters as mixed', () => {
    const field = new FindFieldSource();
    paste(field, 'xy');
    field.restore('xyz');
    expect(field.source).toBe('mixed');
  });

  it('never reports mixed when no external text is involved', () => {
    const field = new FindFieldSource();
    type(field, 'a');
    paste(field, 'xy', 'internal');
    expect(field.source).toBe('internal');
  });

  it('keeps the source while part of the pasted text is deleted', () => {
    const field = new FindFieldSource();
    paste(field, 'xyz');
    field.remove('xy');
    expect(field.source).toBe('pasted');
  });

  it('starts over once the field has been emptied', () => {
    const field = new FindFieldSource();
    paste(field, 'xy');
    field.remove('');
    type(field, 'ab');
    expect(field.source).toBe('typed');
  });

  it('starts over when one input replaced the whole field', () => {
    const field = new FindFieldSource();
    paste(field, 'xy');
    field.insert('b', 'typed', 'b');
    expect(field.source).toBe('typed');
  });

  it('reports a value that no tracked operation explains as unknown', () => {
    const field = new FindFieldSource();
    field.restore('abc');
    expect(field.source).toBe('unknown');
  });

  it('keeps external text external when it comes back from the history of the field', () => {
    const field = new FindFieldSource();
    paste(field, 'xy');
    field.remove('');
    type(field, 'ab');
    field.restore('xy');
    expect(field.source).toBe('pasted');
  });

  // どの証明に外部入力として記録したか (#1195)。1 回の貼り付けごとに覚える
  it('is recorded in a proof only when every external text in it is', () => {
    const field = new FindFieldSource();
    const [pastedHere, elsewhere] = [{}, {}];
    field.insert('xy', 'pasted', 'xy', pastedHere);
    expect([field.isRecordedIn(pastedHere), field.isRecordedIn(elsewhere)]).toEqual([true, false]);
    field.insert('xyzw', 'pasted', 'zw', elsewhere);
    expect([field.isRecordedIn(pastedHere), field.isRecordedIn(elsewhere)]).toEqual([false, false]);
    field.markRecordedIn(pastedHere);
    expect([field.isRecordedIn(pastedHere), field.isRecordedIn(elsewhere)]).toEqual([true, false]);
  });

  it('remembers where the external text was recorded while the rest of the field is edited and restored', () => {
    const field = new FindFieldSource();
    const proof = {};
    field.insert('xy', 'pasted', 'xy', proof);
    type(field, 'ab');
    field.remove('');
    field.restore('xy');
    expect(field.isRecordedIn(proof)).toBe(true);
  });

  it('forgets where it was recorded when the same text is pasted again', () => {
    const field = new FindFieldSource();
    const proof = {};
    field.insert('xy', 'pasted', 'xy', proof);
    paste(field, 'xy');
    field.insert('xy', 'pasted', 'xy');
    expect(field.isRecordedIn(proof)).toBe(false);
  });

  it('reports an empty field as typed because nothing external is in it', () => {
    const field = new FindFieldSource();
    expect(field.source).toBe('typed');
    paste(field, 'xy');
    field.remove('');
    expect(field.source).toBe('typed');
  });
});
