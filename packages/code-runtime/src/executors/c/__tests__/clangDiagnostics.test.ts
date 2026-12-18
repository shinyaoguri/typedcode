/**
 * clang の診断が指すファイル (#713)。controller はこの `file` でマーカーを付けるタブを決める
 * (複数のソースの run では名前 → タブの表、単一ファイルの run では `main.c` / `main.cpp` だけ)。
 * 行・列・重さ・文言の読み方 (#489 / #708) は `CExecutor.test.ts` が見る。純粋関数なので実体をそのまま呼ぶ。
 */

import { describe, expect, it } from 'vitest';
import { parseClangErrors } from '../clangDiagnostics.js';

/**
 * 複数のソースの run の stderr の形 (clang は渡したパス `/workspace/<名前>` のまま書き、ヘッダの診断は include 元を示す
 * 行の後に来る)。実 Clang の出力は `@nightly` の E2E が見る
 */
const MULTI_SOURCE_STDERR = [
  "/workspace/add.c:2:12: error: use of undeclared identifier 'c'",
  '    return c;',
  '           ^',
  'In file included from /workspace/main.c:2:',
  "/workspace/add.h:1:5: error: unknown type name 'itn'",
  'itn add(int a, int b);',
  '    ^',
  '2 errors generated.',
  '',
].join('\n');

describe('the file a clang diagnostic points at (#713)', () => {
  it('names the file under /workspace/ that each diagnostic points at, sources and headers alike', () => {
    expect(parseClangErrors(MULTI_SOURCE_STDERR).map((e) => [e.file, e.line, e.column])).toEqual([
      ['add.c', 2, 12],
      ['add.h', 1, 5],
    ]);
  });

  it('drops diagnostics in system headers outside /workspace/', () => {
    const stderr = [
      "/sys/include/stdio.h:42:1: note: 'printf' declared here",
      "/workspace/main.c:3:5: warning: unused variable 'n' [-Wunused-variable]",
    ].join('\n');

    expect(parseClangErrors(stderr).map((e) => e.file)).toEqual(['main.c']);
  });

  it('drops diagnostics in the stdout support code and the C++ libc++ guard that the runtime places', () => {
    const stderr = [
      '/workspace/__typedcode_stdout.c:4:1: warning: something in the support code',
      '/workspace/typedcode-libcxx-guard.h:3:10: warning: something in the guard',
      '__typedcode_stdout.cpp:4:1: warning: relative support code',
      '/workspace/main.c:1:1: error: kept',
    ].join('\n');

    expect(parseClangErrors(stderr).map((e) => e.message)).toEqual(['kept']);
  });

  it('reads a file name that contains spaces and Japanese', () => {
    expect(parseClangErrors("/workspace/足し 算.c:3:1: error: expected ';' after expression\n")).toEqual([
      { line: 3, column: 1, severity: 'error', message: "expected ';' after expression", file: '足し 算.c' },
    ]);
  });

  it('keeps a relative name without a directory as the file, as clang writes it', () => {
    expect(parseClangErrors("main.c:3:5: error: use of undeclared identifier 'x'")[0]?.file).toBe('main.c');
  });

  it('drops a relative name with a directory, which the runtime never places', () => {
    expect(parseClangErrors('lib/add.c:3:5: error: x')).toEqual([]);
  });

  it('gives no file to a diagnostic about <stdin>, which is not a file', () => {
    expect(parseClangErrors('<stdin>:1:1: error: x')).toEqual([
      { line: 1, column: 1, severity: 'error', message: 'x' },
    ]);
  });
});
