/** ターミナルで打った `gcc` の引数の読み替え (#1619) */
import { describe, expect, it } from 'vitest';
import { jobOutputPath, lacksMain, placeJobOutput, readGccArguments, tidyBuildOutput } from '../buildCommand.js';

describe('readGccArguments', () => {
  it('points file arguments at the workspace and leaves other options alone', () => {
    const read = readGccArguments(['-Wall', './main.c', 'add.c', '-DN=3', '-o', 'main', '-lm', '-Iinclude', '-I', '.']);
    expect(read).toEqual({
      driverArgs: [
        '-Wall',
        '/workspace/main.c',
        '/workspace/add.c',
        '-DN=3',
        '-o',
        '/workspace/main',
        '-lm',
        '-I/workspace/include',
        '-I',
        '/workspace',
      ],
      inputs: ['main.c', 'add.c'],
      output: 'main',
      links: true,
      informationOnly: false,
    });
  });

  it('does not mistake the value of an option for a file', () => {
    const read = readGccArguments(['-D', 'NAME', '-x', 'c', '-l', 'm', 'main.c']);
    expect(read.inputs).toEqual(['main.c']);
    expect(read.driverArgs).toEqual(['-D', 'NAME', '-x', 'c', '-l', 'm', '/workspace/main.c']);
  });

  it('reads the joined output name and stops before linking', () => {
    expect(readGccArguments(['-omain', 'main.c']).output).toBe('main');
    for (const flag of ['-c', '-S', '-E', '-fsyntax-only']) {
      expect(readGccArguments([flag, 'main.c']).links).toBe(false);
    }
  });

  it('keeps an option whose value is missing, so that clang reports it', () => {
    expect(readGccArguments(['main.c', '-o'])).toMatchObject({
      driverArgs: ['/workspace/main.c', '-o'],
      output: null,
    });
  });

  it('recognizes questions about the compiler itself', () => {
    expect(readGccArguments(['--version']).informationOnly).toBe(true);
    expect(readGccArguments(['main.c']).informationOnly).toBe(false);
  });
});

describe('compile jobs', () => {
  it('places a relative output in the workspace and reports it as a created file', () => {
    const job = placeJobOutput(['clang', '-cc1', '-o', 'main.o', '/workspace/main.c']);
    expect(job).toEqual(['clang', '-cc1', '-o', '/workspace/main.o', '/workspace/main.c']);
    expect(jobOutputPath(job)).toBe('main.o');
  });

  it('does not report intermediate files or standard output', () => {
    expect(jobOutputPath(['clang', '-cc1', '-o', '/workspace/.typedcode-clang/main-1.o'])).toBeNull();
    expect(jobOutputPath(placeJobOutput(['clang', '-cc1', '-E', '-o', '-']))).toBeNull();
    expect(jobOutputPath(['clang', '-cc1'])).toBeNull();
  });
});

describe('tidyBuildOutput', () => {
  it('shows file names the way the person typed them', () => {
    expect(tidyBuildOutput('/workspace/main.c:3:5: error: x\n')).toBe('main.c:3:5: error: x\n');
    expect(tidyBuildOutput('wasm-ld: error: /workspace/.typedcode-clang/main-1.o: undefined symbol: add\n')).toBe(
      'wasm-ld: error: /tmp/main-1.o: undefined symbol: add\n'
    );
  });
});

describe('lacksMain', () => {
  it('finds the stub that the linker puts in place of a missing main', () => {
    const bytes = (text: string) => new TextEncoder().encode(`\0asm${text}`);
    expect(lacksMain(bytes('name undefined_weak:main _start'))).toBe(true);
    expect(lacksMain(bytes('name main _start'))).toBe(false);
  });
});
