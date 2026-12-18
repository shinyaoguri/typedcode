/**
 * clang のドライバの代行の読み取り (#573 / ADR-0067)。`-###` の出力は、実物の clang 22 で採った fixture を使う。
 */

import { describe, expect, it } from 'vitest';
import { parseDriverOutput, relocateTempPaths } from '../clangDriver.js';
import {
  BAD_FLAG_DRIVER_OUTPUT,
  C_DRIVER_OUTPUT,
  CPP_DRIVER_OUTPUT,
  MISSING_INPUT_DRIVER_OUTPUT,
} from './clangFixtures.js';

describe('parseDriverOutput', () => {
  it('reads one cc1 job per input and the wasm-ld job of a C compile, with the driver name as the tool of cc1', () => {
    const { jobs, diagnostics } = parseDriverOutput(C_DRIVER_OUTPUT);

    expect(jobs.map((job) => job.slice(0, 2))).toEqual([
      ['clang', '-cc1'],
      ['clang', '-cc1'],
      ['wasm-ld', '-m'],
    ]);
    expect(jobs[0]?.slice(-5)).toEqual(['-o', '/tmp/main-4a2173.o', '-x', 'c', '/workspace/main.c']);
    expect(jobs[1]?.at(-1)).toBe('/workspace/__typedcode_stdout.c');
    expect(jobs[2]).toEqual([
      'wasm-ld',
      '-m',
      'wasm32',
      '-L/usr/lib/wasm32-unknown-wasip1',
      '-L/usr/lib/wasm32-wasip1',
      '/usr/lib/wasm32-wasip1/crt1-command.o',
      '/tmp/main-4a2173.o',
      '/tmp/__typedcode_stdout-c544f9.o',
      '-lwasi-emulated-process-clocks',
      '-lc',
      '/usr/lib/wasm32-unknown-wasip1/libclang_rt.builtins.a',
      '-o',
      '/workspace/main.wasm',
    ]);
    expect(diagnostics).toBe('');
  });

  it('reads the C++ jobs with clang++ as the tool of cc1 and libc++ in the link', () => {
    const { jobs } = parseDriverOutput(CPP_DRIVER_OUTPUT);

    expect(jobs.map((job) => job[0])).toEqual(['clang++', 'clang++', 'wasm-ld']);
    expect(jobs[2]).toEqual(expect.arrayContaining(['-lc++', '-lc++abi']));
  });

  it('drops the header lines, the (in-process) marker and blank lines, and keeps no job for them', () => {
    const text = [
      'clang version 22.1.6 (https://example.invalid/llvm-project abc)',
      'Target: wasm32-unknown-wasip1',
      'Thread model: posix',
      'InstalledDir: ',
      'Build config: +assertions',
      ' (in-process)',
      '',
      ' "wasm-ld" "-o" "/workspace/main.wasm"',
      '',
    ].join('\n');

    expect(parseDriverOutput(text)).toEqual({ jobs: [['wasm-ld', '-o', '/workspace/main.wasm']], diagnostics: '' });
  });

  it('keeps the driver diagnostics in their original order, one line each, wherever they appear', () => {
    expect(parseDriverOutput(BAD_FLAG_DRIVER_OUTPUT)).toEqual({
      jobs: [],
      diagnostics: "clang: error: unknown argument: '-fno-such-flag'\n",
    });
    expect(parseDriverOutput(MISSING_INPUT_DRIVER_OUTPUT).diagnostics).toBe(
      "clang: error: no such file or directory: '/workspace/main.c'\n" +
        "clang: error: no such file or directory: '/workspace/__typedcode_stdout.c'\n"
    );
  });

  it('unquotes \\", \\\\ and \\$ inside a quoted argument and keeps an empty argument that is not the first', () => {
    const line = String.raw` "" "clang" "-DMSG=\"a b\"" "C:\\dir" "\$HOME" "" bare`;

    expect(parseDriverOutput(line).jobs).toEqual([['clang', '-DMSG="a b"', 'C:\\dir', '$HOME', '', 'bare']]);
  });

  it('returns no job for an output without job lines', () => {
    expect(parseDriverOutput('')).toEqual({ jobs: [], diagnostics: '' });
  });
});

describe('relocateTempPaths', () => {
  it('moves every argument under /tmp/ into the given folder, the -o value and the inputs alike', () => {
    const [cc1, , link] = parseDriverOutput(C_DRIVER_OUTPUT).jobs;
    const dir = '/workspace/.typedcode-clang';

    expect(relocateTempPaths(cc1 ?? [], dir).slice(-5)).toEqual([
      '-o',
      '/workspace/.typedcode-clang/main-4a2173.o',
      '-x',
      'c',
      '/workspace/main.c',
    ]);
    expect(relocateTempPaths(link ?? [], dir).filter((arg) => arg.endsWith('.o'))).toEqual([
      '/usr/lib/wasm32-wasip1/crt1-command.o',
      '/workspace/.typedcode-clang/main-4a2173.o',
      '/workspace/.typedcode-clang/__typedcode_stdout-c544f9.o',
    ]);
  });

  it('leaves arguments that do not start with /tmp/ unchanged', () => {
    const job = ['clang', '-I/tmp/include', '/tmpfile', '/workspace/tmp/x.o'];

    expect(relocateTempPaths(job, '/workspace/.t')).toEqual(job);
  });
});
