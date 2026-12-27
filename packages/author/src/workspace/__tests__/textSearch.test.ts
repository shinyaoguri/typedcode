/** 教材フォルダの中の文字列の検索 (`textSearch.ts`。#1512) */

import { describe, expect, it } from 'vitest';
import { findInText, MAX_MATCHES, searchFiles } from '../textSearch.js';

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
