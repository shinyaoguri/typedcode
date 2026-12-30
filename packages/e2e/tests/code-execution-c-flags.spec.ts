import { test, expect } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import {
  countInTerminal,
  enlargeTerminal,
  FIRST_RUN_TIMEOUT_MS,
  replaceLines,
  runAndWait,
  squigglyLines,
  terminalText,
} from './helpers/cExecution.js';
import { saveRunArgs } from './helpers/runArgs.js';

/**
 * C の警告と規格が、本物の clang (Wasmer) に効いていることの nightly 検査。
 *
 * - 実行ボタンは `gcc -Wall …` を打つ (#1628)。`-Wall` の警告 (未使用の変数・printf の書式の不一致) は出て、`-Wextra` の
 *   警告 (未使用の引数) は出ない。規格は clang の既定 (GNU 拡張のある C17) で、最適化はしない
 * - コマンド行を使わない実行 (試験など) は、固定のフラグ `C_COMPILE_FLAGS` (`-std=c17 -Wall -Wextra -Wpedantic
 *   -Werror=implicit-function-declaration -O0`。#710) を使う。C17 の厳密モードになり、未使用の引数にも警告が出る。試験の
 *   画面を使わずに同じ経路を通すため、端末に見せられない文字 (タブ) の入った引数を渡す
 * - どちらでも、模範解答は警告を 1 つも出さず、宣言の無い関数の呼び出しはエラーになってプログラムを実行しない
 *
 * clang に渡す引数そのものは unit (`CExecutor.test.ts`・`runLine.test.ts`) が固定している。clang の bundle を外部
 * (assets.typedcode.dev) から取るので PR ゲートには載せず `@nightly` にする (playwright.config.ts の grepInvert。
 * NIGHTLY=1 で含まれる)。手順 (コンパイル・実行・出力の読み取り) は `helpers/cExecution.ts`。
 */

test.describe.configure({ timeout: 360_000 });
// 1 回目の run は実行系の初期化の行と診断・出力を合わせて行数が多い。ターミナルを広げても run の先頭が流れないよう、
// 画面を高くしておく (code-execution-c-diagnostics.spec.ts と同じ)
test.use({ viewport: { width: 1280, height: 1400 } });

for (const way of [
  { name: '実行ボタンの gcc -Wall。#1628', args: null, strict: 0, warnsUnusedParameter: false },
  { name: 'コマンド行を使わない固定のフラグ。#710', args: ['\t'], strict: 1, warnsUnusedParameter: true },
]) {
  test(`c: @nightly 模範解答の hello は警告を 1 つも出さずに、決めた規格・最適化なしでコンパイル・実行される (${way.name})`, async ({
    page,
  }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.setLanguage('c');
    if (way.args) await saveRunArgs(page, way.args);
    await replaceLines(app, [
      '#include <stdio.h>',
      '',
      '#ifdef __STRICT_ANSI__',
      '#define STRICT 1',
      '#else',
      '#define STRICT 0',
      '#endif',
      '#ifdef __OPTIMIZE__',
      '#define OPTIMIZED 1',
      '#else',
      '#define OPTIMIZED 0',
      '#endif',
      '',
      'int main(void) {',
      '    printf("hello-%d std=%ld strict=%d optimized=%d\\n", 6 * 7, __STDC_VERSION__, STRICT, OPTIMIZED);',
      '    return 0;',
      '}',
    ]);

    const outcome = await runAndWait(page, FIRST_RUN_TIMEOUT_MS);
    await enlargeTerminal(page);
    expect(outcome, `terminal:\n${await terminalText(page)}`).toBe('success');
    await expect.poll(() => terminalText(page)).toContain(`hello-42 std=201710 strict=${way.strict} optimized=0`);
    expect(await countInTerminal(page, /warning:|error:/), await terminalText(page)).toBe(0);
    expect(await squigglyLines(page, 'warning')).toEqual([]);
    expect(await squigglyLines(page, 'error')).toEqual([]);
  });

  test(`c: @nightly 警告は決めた分だけが 1 回ずつ出て、実行は success のまま (${way.name})`, async ({ page }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.setLanguage('c');
    if (way.args) await saveRunArgs(page, way.args);
    await replaceLines(app, [
      '#include <stdio.h>',
      'static int twice(int x, int unused_param) { return 2 * x; }',
      'int main(void) {',
      '    int unused;',
      '    printf("%d\\n", "oops");',
      '    printf("twice=%d\\n", twice(21, 0));',
      '    return 0;',
      '}',
    ]);

    const outcome = await runAndWait(page, FIRST_RUN_TIMEOUT_MS);
    await enlargeTerminal(page);
    expect(outcome, `terminal:\n${await terminalText(page)}`).toBe('success');
    await expect.poll(() => terminalText(page)).toContain('twice=42');
    const unusedParameter =
      /(?:main|Untitled-1)\.c:2:\d+: warning: unused parameter 'unused_param' \[-Wunused-parameter\]/;
    const unusedVariable = /(?:main|Untitled-1)\.c:4:9: warning: unused variable 'unused' \[-Wunused-variable\]/;
    const format =
      /(?:main|Untitled-1)\.c:5:20: warning: format specifies type 'int' but the argument has type 'char \*' \[-Wformat\]/;
    for (const diagnostic of [unusedVariable, format]) {
      expect(await countInTerminal(page, diagnostic), `${diagnostic}\n${await terminalText(page)}`).toBe(1);
    }
    const extra = way.warnsUnusedParameter ? 1 : 0;
    expect(await countInTerminal(page, unusedParameter), await terminalText(page)).toBe(extra);
    expect(await countInTerminal(page, /warning:/), await terminalText(page)).toBe(2 + extra);
    await expect
      .poll(() => squigglyLines(page, 'warning'))
      .toEqual([
        ...(way.warnsUnusedParameter ? ['static int twice(int x, int unused_param) { return 2 * x; }'] : []),
        '    int unused;',
        '    printf("%d\\n", "oops");',
      ]);
    expect(await squigglyLines(page, 'error')).toEqual([]);
  });

  test(`c: @nightly 宣言の無い関数の呼び出しはエラーになり、その行にマーカーが付いてプログラムを実行しない (${way.name})`, async ({
    page,
  }) => {
    const app = new EditorApp(page);
    await app.openCasualFresh();
    await app.setLanguage('c');
    if (way.args) await saveRunArgs(page, way.args);
    await replaceLines(app, [
      '#include <stdio.h>',
      'int main(void) {',
      '    puts("never");',
      '    return square(3);',
      '}',
    ]);

    const outcome = await runAndWait(page, FIRST_RUN_TIMEOUT_MS);
    await enlargeTerminal(page);
    expect(outcome, `terminal:\n${await terminalText(page)}`).toBe('failure');
    // clang は (16 も 22 も) C99 以降でこの診断を既定でエラーにするので、`-Werror=` を足しても `[-Werror,...]` は付かない
    // (既定のエラーは「警告からの格上げ」ではない)。フラグはコンパイラの既定が変わってもエラーのままにするためのもの。
    // 行の末尾 (`[-Wimplicit-function-declaration]`) はターミナルの幅で折り返すので、前半だけを読む
    const undeclared =
      /(?:main|Untitled-1)\.c:4:12: error: call to undeclared function 'square'; ISO C99 and later do not support/;
    await expect.poll(() => countInTerminal(page, undeclared)).toBe(1);
    expect(await terminalText(page)).not.toMatch(/^never$/m);
    await expect.poll(() => squigglyLines(page, 'error')).toEqual(['    return square(3);']);
  });
}
