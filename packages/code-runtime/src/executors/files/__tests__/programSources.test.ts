/**
 * 複数のソースからなる C のプログラム (#713) の名前の検査。画面が実行の前に、実行系が Worker の内側でもう一度通す。
 * 純粋関数なので実体をそのまま呼ぶ。
 */

import { describe, expect, it } from 'vitest';
import { MAX_PROGRAM_SOURCES, checkProgramSources, isCHeaderPath, isCSourcePath } from '../programSources.js';

describe('C source and header names (#713)', () => {
  it('treats a name as a C source only when it ends in a lowercase .c with at least one character before it', () => {
    expect(['add.c', 'a.c', '.c', 'add.C', 'add.cpp', 'add.h'].map(isCSourcePath)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  it('treats a name as a C header only when it ends in a lowercase .h with at least one character before it', () => {
    expect(['add.h', 'a.h', '.h', 'add.H', 'add.hpp', 'add.c'].map(isCHeaderPath)).toEqual([
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('checkProgramSources (#713)', () => {
  it('accepts an entry .c with other .c and .h files', () => {
    expect(checkProgramSources('main.c', ['add.c', 'add.h', '足し 算.c'])).toEqual([]);
  });

  it.each([
    ['an empty name', ''],
    ['a slash', 'lib/add.c'],
    ['a backslash', 'lib\\add.c'],
    ['a control character', 'add\u001b.c'],
    ['a C1 control character', 'add\u009b.c'],
    ['a lone surrogate', 'add\ud800.c'],
    ['a dot', '.'],
    ['two dots', '..'],
    ['nothing before the extension', '.h'],
  ])('rejects a file name with %s as invalid-name', (_label, path) => {
    expect(checkProgramSources('main.c', [path])).toEqual([{ code: 'invalid-name', path }]);
  });

  it('rejects an entry with nothing before .c as invalid-name rather than as a non-source', () => {
    expect(checkProgramSources('.c', [])).toEqual([{ code: 'invalid-name', path: '.c' }]);
  });

  it('rejects an entry that is not a .c source, including a header', () => {
    expect(checkProgramSources('add.h', [])).toEqual([{ code: 'entry-not-source', path: 'add.h' }]);
  });

  it('rejects a file that is neither .c nor .h, including C++ sources and an uppercase .C', () => {
    expect(checkProgramSources('main.c', ['notes.txt', 'add.cpp', 'add.C'])).toEqual([
      { code: 'bad-extension', path: 'notes.txt' },
      { code: 'bad-extension', path: 'add.cpp' },
      { code: 'bad-extension', path: 'add.C' },
    ]);
  });

  it('rejects the names of the files the runtime places next to the source, compared without case', () => {
    expect(checkProgramSources('main.c', ['__typedcode_stdout.c', 'TypedCode-LibCxx-Guard.h'])).toEqual([
      { code: 'reserved-name', path: '__typedcode_stdout.c' },
      { code: 'reserved-name', path: 'TypedCode-LibCxx-Guard.h' },
    ]);
  });

  it('allows main.c, which a multi-source run does not use for its own source', () => {
    expect(checkProgramSources('main.c', [])).toEqual([]);
  });

  it('rejects a second file whose name differs from an earlier one only in case or normalization', () => {
    expect(checkProgramSources('Main.c', ['main.c', 'ガ.h', 'ガ.h'.normalize('NFD')])).toEqual([
      { code: 'duplicate-path', path: 'main.c' },
      { code: 'duplicate-path', path: 'ガ.h'.normalize('NFD') },
    ]);
  });

  it('gives a rejected name only its own reason, without counting it again as a duplicate', () => {
    expect(checkProgramSources('main.c', ['notes.txt', 'notes.txt'])).toEqual([
      { code: 'bad-extension', path: 'notes.txt' },
      { code: 'bad-extension', path: 'notes.txt' },
    ]);
  });

  it('rejects a file named like the first segment of an input file path, compared without case', () => {
    expect(checkProgramSources('main.c', ['data.h', 'add.c'], ['Data.h', 'add.c/input.txt'])).toEqual([
      { code: 'input-conflict', path: 'data.h' },
      { code: 'input-conflict', path: 'add.c' },
    ]);
  });

  it('accepts as many files as the limit, counting the entry', () => {
    const files = Array.from({ length: MAX_PROGRAM_SOURCES - 1 }, (_, i) => `f${i}.c`);
    expect(checkProgramSources('main.c', files)).toEqual([]);
  });

  it('rejects one file more than the limit, counting the entry, without looking at the names', () => {
    const files = Array.from({ length: MAX_PROGRAM_SOURCES }, (_, i) => `f${i}.txt`);
    expect(checkProgramSources('main.c', files)).toEqual([{ code: 'too-many-files' }]);
  });
});
