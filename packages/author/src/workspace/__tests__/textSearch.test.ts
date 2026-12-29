/** 教材フォルダの中の文字列の検索 (`textSearch.ts`。#1512) */

import { describe, expect, it } from 'vitest';
import {
  findInText,
  MAX_MATCHES,
  replaceInText,
  searchFiles,
  type SearchOptions,
  searchPattern,
} from '../textSearch.js';

const loose = { matchCase: false };

describe('findInText', () => {
  it('counts lines like the editor does, for every kind of line break', () => {
    expect(findInText('a\r\nb a\ra\n', 'a', loose).map(({ line, column }) => [line, column])).toEqual([
      [1, 1],
      [2, 3],
      [3, 1],
    ]);
  });

  it('takes the query as plain text, not as a pattern', () => {
    expect(findInText('a.b axb [x]', 'a.b', loose)).toHaveLength(1);
    expect(findInText('a.b axb [x]', '[x]', loose)).toHaveLength(1);
    expect(findInText('1-2/3', '1-2/3', loose)).toHaveLength(1);
  });

  it('keeps the columns right after a letter whose lower case is longer', () => {
    expect(findInText('İİ x', 'X', loose)[0]).toMatchObject({ column: 4, endColumn: 5 });
  });

  it.each([
    ['    indented word', 'word', 'indented word'],
    [`${'x'.repeat(60)}word`, 'word', `…${'x'.repeat(24)}word`],
    ['   ', ' ', '   '],
  ])('shows %j around the match and marks the match itself', (line, query, preview) => {
    const match = findInText(line, query, loose)[0]!;
    expect(match.preview).toBe(preview);
    expect(match.preview.slice(...match.highlight)).toBe(query);
  });
});

describe('search conditions', () => {
  const columns = (text: string, query: string, options: Partial<SearchOptions>) =>
    findInText(text, query, { ...loose, ...options }).map(({ column }) => column);

  it('finds whole words only, also when the query starts or ends with a sign', () => {
    expect(columns('max( maximum mx_max max', 'max', { wholeWord: true })).toEqual([1, 21]);
    expect(columns('max(a) xmax(b)', 'max(', { wholeWord: true })).toEqual([1]);
    expect(columns('max maximum', 'maximum|max', { wholeWord: true, regex: true })).toEqual([1, 5]);
    expect(columns('最大値を', '最大値', { wholeWord: true })).toEqual([1]);
  });

  it('takes the query as a regular expression within one line, and skips empty matches', () => {
    expect(columns('mx_a mx_ mx_b', 'mx_(\\w+)', { regex: true })).toEqual([1, 10]);
    expect(columns('ab\nab', '^a|b$', { regex: true })).toEqual([1, 2, 1, 2]);
    expect(columns('axxa', 'x*', { regex: true })).toEqual([2]);
  });

  it.each(['(', 'a)(b', '[', '\\'])('gives the reason instead of failing for the wrong pattern %s', (query) => {
    const wrong = searchPattern(query, { matchCase: false, wholeWord: true, regex: true });
    expect(wrong).toEqual({ ok: false, message: expect.stringMatching(/^[^/]+$/) });
    expect(columns('a(b', query, { regex: true })).toEqual([]);
  });
});

describe('replaceInText', () => {
  const regex = { matchCase: true, regex: true };

  it('replaces every match and keeps the line breaks', () => {
    expect(replaceInText('a\r\nba\ra\n', 'a', loose, '$&\\n')).toEqual({
      text: '$&\\n\r\nb$&\\n\r$&\\n\n',
      count: 3,
    });
  });

  it.each([
    ['mx_a = mx_b', 'mx_(\\w+)', 'max_$1', 'max_a = max_b'],
    ['ab', '(a)(b)?(c)?', '$2$1$3', 'ba'],
    ['a', 'a', '$$1 $& $0 $1', '$1 a a $1'],
    ['ab', '(a)(b)', '$12 $02 $9', 'a2 b $9'],
    ['a', 'a', '1\\t2\\\\n\\d', '1\t2\\n\\d'],
    ['a\r\n', 'a', 'b\\nc', 'b\r\nc\r\n'],
  ])('replaces %j by the pattern %s and %s', (text, query, to, expected) => {
    expect(replaceInText(text, query, regex, to).text).toBe(expected);
  });

  it('replaces only the given match, and nothing when it is no longer there', () => {
    const text = 'x x\nx x\n';
    const only = findInText(text, 'x', loose)[2]!;
    expect(replaceInText(text, 'x', loose, 'y', only)).toEqual({ text: 'x x\ny x\n', count: 1 });
    expect(replaceInText('x x\nx xx\n', 'x', loose, 'y', only).count).toBe(0);
  });
});

describe('searchFiles', () => {
  const texts: Record<string, string | null> = { 'a.md': 'x', 'b.png': null, 'c.md': 'X x' };
  const read = async (path: string) => {
    if (!(path in texts)) throw new Error('gone');
    return texts[path] ?? null;
  };

  it('skips files that are not text and files that cannot be read', async () => {
    const result = await searchFiles(['a.md', 'b.png', 'gone.md', 'c.md'], read, 'x', loose);
    expect(result).toMatchObject({ count: 3, limited: false });
    expect(result?.files.map(({ path }) => path)).toEqual(['a.md', 'c.md']);
  });

  it('stops at the limit and says so', async () => {
    const result = await searchFiles(['a', 'b'], async () => 'x'.repeat(MAX_MATCHES), 'x', loose);
    expect([result?.count, result?.limited]).toEqual([MAX_MATCHES, true]);
    const exact = await searchFiles(['a'], async () => 'x'.repeat(MAX_MATCHES), 'x', loose);
    expect(exact?.limited).toBe(false);
  });

  it('gives up when a newer search has started', async () => {
    expect(await searchFiles(['a.md', 'c.md'], read, 'x', loose, () => false)).toBeNull();
  });
});
