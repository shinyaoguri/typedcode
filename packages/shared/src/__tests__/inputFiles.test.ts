/**
 * プログラムに渡す入力ファイルの規則 (#992)。code-runtime から shared へ移した (#1256)。期待値は変えていない。
 */

import { describe, expect, it } from 'vitest';
import {
  checkInputFiles,
  MAX_EXECUTION_FILE_BYTES,
  MAX_EXECUTION_TOTAL_BYTES,
  MAX_INPUT_FILES,
  normalizeInputPath,
} from '../exam/inputFiles.js';

/** 大きさ 1 のファイルを並べて検査し、`コード:パス` の形で返す */
const check = (...paths: string[]) =>
  checkInputFiles(paths.map((path) => ({ path, size: 1 }))).map(({ code, path }) => `${code}:${path}`);

describe('checkInputFiles (#992)', () => {
  it('accepts plain relative paths, including nested folders, spaces, Japanese names and empty files', () => {
    expect(
      checkInputFiles([
        { path: 'input.txt', size: 0 },
        { path: 'data/2026/scores.csv', size: 10 },
        { path: 'data/my file.txt', size: 1 },
        { path: 'データ/日本語.txt', size: 1 },
        { path: '.hidden', size: 1 },
        { path: 'a..b.txt', size: 1 },
        { path: 'outputs/x', size: 1 },
        { path: 'data/main.c', size: 1 },
      ])
    ).toEqual([]);
  });

  it.each([
    ['', 'empty-path'],
    ['/etc/passwd', 'absolute-path'],
    ['a//b', 'empty-segment'],
    ['a/', 'empty-segment'],
    ['..', 'dot-segment'],
    ['../main.c', 'dot-segment'],
    ['a/../../b', 'dot-segment'],
    ['./a', 'dot-segment'],
    ['a\\b', 'backslash'],
    ['..\\b', 'backslash'],
    ['a\0.txt', 'invalid-character'],
    ['a\n.txt', 'invalid-character'],
    ['a\u007f', 'invalid-character'],
    ['a\u009b31m', 'invalid-character'],
    ['a\ud800', 'invalid-character'],
  ])('rejects the path %j as %s', (path, code) => {
    expect(checkInputFiles([{ path, size: 1 }])).toEqual([{ code, path }]);
  });

  it('rejects a second file whose path differs only in case or in Unicode normalization form', () => {
    expect(check('a.txt', 'a.txt')).toEqual(['duplicate-path:a.txt']);
    expect(check('Data/A.txt', 'data/a.TXT')).toEqual(['duplicate-path:data/a.TXT']);
    const nfd = 'ガ.txt'.normalize('NFD');
    expect(check('ガ.txt', nfd)).toEqual([`duplicate-path:${nfd}`]);
  });

  it('rejects a file that another input needs as a folder, whichever comes first', () => {
    expect(check('a', 'a/b')).toEqual(['path-conflict:a/b']);
    expect(check('a/b/c', 'A')).toEqual(['path-conflict:A']);
    expect(check('a/b', 'a/b/c/d')).toEqual(['path-conflict:a/b/c/d']);
  });

  it('rejects the top-level names the C and C++ runtimes use, ignoring case and as a folder too', () => {
    expect(check('main.c', 'Main.CPP', 'main.wasm/x')).toEqual([
      'reserved-name:main.c',
      'reserved-name:Main.CPP',
      'reserved-name:main.wasm/x',
    ]);
  });

  it('rejects the output folder and anything inside it', () => {
    expect(check('output', 'output/seed.txt', 'Output/x')).toEqual([
      'output-conflict:output',
      'output-conflict:output/seed.txt',
      'output-conflict:Output/x',
    ]);
  });

  it('accepts files inside the output folder, but not a file in its place, when the caller allows it (#1306)', () => {
    const paths = ['output', 'Output/x', 'output/r.txt', 'output/sub/r.txt', 'output/../x'];

    const issues = checkInputFiles(
      paths.map((path) => ({ path, size: 1 })),
      { allowOutputDir: true }
    );

    expect(issues.map(({ code, path }) => `${code}:${path}`)).toEqual([
      'output-conflict:output',
      'output-conflict:Output/x',
      'dot-segment:output/../x',
    ]);
  });

  it('accepts exactly the maximum number of files and rejects one more without looking at them', () => {
    const files = Array.from({ length: MAX_INPUT_FILES }, (_, i) => ({ path: `f${i}`, size: 1 }));
    expect(checkInputFiles(files)).toEqual([]);
    expect(checkInputFiles([...files, { path: '../x', size: 1 }])).toEqual([{ code: 'too-many-files' }]);
  });

  it('accepts a file of exactly the maximum size and rejects one byte more', () => {
    expect(checkInputFiles([{ path: 'a', size: MAX_EXECUTION_FILE_BYTES }])).toEqual([]);
    expect(checkInputFiles([{ path: 'a', size: MAX_EXECUTION_FILE_BYTES + 1 }])).toEqual([
      { code: 'file-too-large', path: 'a' },
    ]);
  });

  it('accepts a total of exactly the maximum size and rejects one byte more', () => {
    const half = MAX_EXECUTION_TOTAL_BYTES / 2;
    const full = [
      { path: 'a', size: half },
      { path: 'b', size: half },
    ];
    expect(checkInputFiles(full)).toEqual([]);
    expect(checkInputFiles([...full, { path: 'c', size: 1 }])).toEqual([{ code: 'total-too-large' }]);
  });

  it('reports every rejected file, one reason each', () => {
    expect(check('ok.txt', '../a', 'main.c', 'ok.txt')).toEqual([
      'dot-segment:../a',
      'reserved-name:main.c',
      'duplicate-path:ok.txt',
    ]);
  });
});

describe('normalizeInputPath (#992)', () => {
  it('composes a decomposed file name, so that the name typed in the source code opens it', () => {
    expect(normalizeInputPath('データ.txt'.normalize('NFD'))).toBe('データ.txt'.normalize('NFC'));
  });
});
