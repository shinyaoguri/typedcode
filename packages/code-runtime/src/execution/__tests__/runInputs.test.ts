/**
 * run に渡された入力のうち、言語が受け取れるものの選別 (#1349)。
 *
 * 純粋関数なので controller も executor も使わない。言語 (C・Python・JavaScript) と入力の組ごとに、executor に渡す値と
 * ターミナルに出す行を見る。controller がこの行を出し、この値を渡すことは `CodeExecutionController.*.test.ts`。
 */

import { describe, expect, it } from 'vitest';
import { copyRunInputs, type ExecutionProgram, type RunInputs, selectRunInputs } from '../runInputs.js';

const C = { language: 'c', langName: 'C', filename: 'main.c' };
const PYTHON = { language: 'python', langName: 'Python', filename: 'a.py' };
const JAVASCRIPT = { language: 'javascript', langName: 'JavaScript', filename: 'a.js' };

const ARGS = ['hello world', '"q"'];
const INPUT_FILES = [
  { path: 'data.txt', bytes: new Uint8Array([1, 2]) },
  { path: 'img/a.png', bytes: new Uint8Array([3]) },
];
const PROGRAM: ExecutionProgram = {
  entryPath: 'main.c',
  entryChainRoot: 'root-main',
  files: [{ path: 'add.h', code: 'int add(int, int);', tabId: 'tab-2', chainRoot: 'root-add' }],
};

const select = (run: typeof C, inputs: Partial<RunInputs>) => selectRunInputs(run, copyRunInputs(inputs));

describe('selectRunInputs without any input', () => {
  it.each([
    [C, '$ Compiling C program (main.c)...\n'],
    [PYTHON, '$ Running Python (a.py)...\n'],
    [JAVASCRIPT, '$ Running JavaScript (a.js)...\n'],
  ])('passes no options and announces only the run for $language', (run, line) => {
    expect(select(run, {})).toEqual({
      options: undefined,
      program: undefined,
      sources: undefined,
      terminalLines: [line],
    });
  });
});

describe('selectRunInputs with program arguments (#712)', () => {
  it('passes the arguments to C and lists them quoted', () => {
    const { options, terminalLines } = select(C, { args: ARGS });
    expect(options).toEqual({ args: ARGS });
    expect(terminalLines.slice(1)).toEqual(['$ Arguments (2): ["hello world","\\"q\\""]\n']);
  });

  it.each([PYTHON, JAVASCRIPT])('withholds the arguments from $language and says so', (run) => {
    const { options, terminalLines } = select(run, { args: ARGS });
    expect(options).toBeUndefined();
    expect(terminalLines.slice(1)).toEqual([
      `$ Program arguments are not supported for ${run.langName}; running without them\n`,
    ]);
  });
});

describe('selectRunInputs with input files (#992)', () => {
  it('passes the files to C and lists their paths', () => {
    const { options, terminalLines } = select(C, { inputFiles: INPUT_FILES });
    expect(options).toEqual({ inputFiles: INPUT_FILES });
    expect(terminalLines.slice(1)).toEqual(['$ Input files (2): ["data.txt","img/a.png"]\n']);
  });

  it('passes an empty list to C without a line, because it still asks for the output files', () => {
    const { options, terminalLines } = select(C, { inputFiles: [] });
    expect(options).toEqual({ inputFiles: [] });
    expect(terminalLines).toHaveLength(1);
  });

  it.each([PYTHON, JAVASCRIPT])('withholds the files from $language and says so', (run) => {
    const { options, terminalLines } = select(run, { inputFiles: INPUT_FILES });
    expect(options).toBeUndefined();
    expect(terminalLines.slice(1)).toEqual([
      `$ Input files are not supported for ${run.langName}; running without them\n`,
    ]);
  });
});

describe('selectRunInputs with several sources (#713)', () => {
  it('passes only names and code to C, and keeps the chain roots for the record', () => {
    const { options, sources, terminalLines } = select(C, { program: PROGRAM });
    expect(options).toEqual({
      program: { entryPath: 'main.c', files: [{ path: 'add.h', code: 'int add(int, int);' }] },
    });
    expect(sources).toEqual([
      { path: 'main.c', chainRoot: 'root-main' },
      { path: 'add.h', chainRoot: 'root-add' },
    ]);
    expect(terminalLines.slice(1)).toEqual(['$ Sources (2): ["main.c","add.h"]\n']);
  });

  it.each([PYTHON, JAVASCRIPT])('runs the file alone for $language and records no sources', (run) => {
    const { options, program, sources, terminalLines } = select(run, { program: PROGRAM });
    expect([options, program, sources]).toEqual([undefined, undefined, undefined]);
    expect(terminalLines.slice(1)).toEqual([
      `$ Program sources are not supported for ${run.langName}; running ${run.filename} alone\n`,
    ]);
  });
});

it('announces the run, the sources, the arguments and the input files in this order', () => {
  const { terminalLines } = select(C, { args: ARGS, inputFiles: INPUT_FILES, program: PROGRAM });
  expect(terminalLines.map((line) => line.split(' (')[0])).toEqual([
    '$ Compiling C program',
    '$ Sources',
    '$ Arguments',
    '$ Input files',
  ]);
});
