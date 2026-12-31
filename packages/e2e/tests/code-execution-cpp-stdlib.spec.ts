import { test, expect, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import {
  enlargeTerminal,
  FIRST_RUN_TIMEOUT_MS,
  replaceLines,
  runAndWait,
  startRun,
  TERMINAL,
  terminalText,
  waitOutcome,
} from './helpers/cExecution.js';

/**
 * C++ の標準ライブラリが実物の clang で使えることの nightly 検査 (#573 / ADR-0067)。
 *
 * 以前の clang の webc は clang 16 と libc++ 19 の組み合わせで、`<iostream>` / `<string>` / `<vector>` を取り込むと
 * コンパイルが終わらないかクラッシュした。いまは npm の `@yowasp/clang` (clang 22 と libc++ 22) の bundle で、実行器が
 * ドライバの子プロセス (cc1 と wasm-ld) を代わりに起こす。ここで確かめること:
 * - `<iostream>` の `std::cout` が出力まで通る
 * - `<string>` / `<vector>` / `<algorithm>` (`std::sort`) を使うプログラムがリンクまで通り、期待の出力になる
 * - `std::cin` で読んだ値を使える (対話の実行の stdin。#707)
 * - 例外は使えない: 同梱の libc++abi に例外の実体が無いので `-fno-exceptions` を付けており、`throw` はコンパイルエラーになる
 *
 * 実行系を外部の配信物から取るので `@nightly` (code-execution-c-python.spec.ts と同じ扱い)。実行の状態は状態契約
 * (`data-exec-*` / `data-stdin-state`) で読み、ターミナルからは利用者のコードが出した文字列と clang の英語のメッセージだけを読む。
 * 手順は `helpers/cExecution.ts`。
 */

test.describe.configure({ timeout: 360_000 });

async function openCpp(page: Page): Promise<EditorApp> {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('cpp');
  return app;
}

const terminalLines = async (page: Page) => (await terminalText(page)).split('\n').map((l) => l.trim());

test('cpp: @nightly <iostream> の std::cout で hello が出る (#573)', async ({ page }) => {
  const app = await openCpp(page);
  await replaceLines(app, [
    '#include <iostream>',
    '',
    'int main() {',
    '    std::cout << "hello" << std::endl;',
    '    return 0;',
    '}',
  ]);

  const outcome = await runAndWait(page, FIRST_RUN_TIMEOUT_MS);
  expect(outcome, `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(() => terminalLines(page)).toEqual(expect.arrayContaining(['hello']));
});

test('cpp: @nightly <string> と <vector> と std::sort を使うプログラムがリンクまで通り、期待の出力になる (#573)', async ({
  page,
}) => {
  const app = await openCpp(page);
  await replaceLines(app, [
    '#include <algorithm>',
    '#include <iostream>',
    '#include <string>',
    '#include <vector>',
    '',
    'int main() {',
    '    std::vector<std::string> words = {"pear", "apple", "fig"};',
    '    std::sort(words.begin(), words.end());',
    '    std::string joined;',
    '    for (const auto& w : words) joined += w + ",";',
    '    std::cout << "sorted=" << joined << " n=" << words.size() << std::endl;',
    '    return 0;',
    '}',
  ]);

  const outcome = await runAndWait(page, FIRST_RUN_TIMEOUT_MS);
  expect(outcome, `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(() => terminalLines(page)).toEqual(expect.arrayContaining(['sorted=apple,fig,pear, n=3']));
});

test('cpp: @nightly std::cin で読んだ値を使える (#573 / #707)', async ({ page }) => {
  const app = await openCpp(page);
  await replaceLines(app, [
    '#include <iostream>',
    '#include <string>',
    '',
    'int main() {',
    '    std::string name;',
    '    int n = 0;',
    '    std::cout << "name? " << std::flush;',
    '    std::cin >> name >> n;',
    '    std::cout << "hi " << name << " " << n * 2 << std::endl;',
    '    return 0;',
    '}',
  ]);

  const run = await startRun(page);
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: FIRST_RUN_TIMEOUT_MS });
  await expect.poll(() => terminalLines(page), { timeout: 30_000 }).toEqual(expect.arrayContaining(['name?']));
  await page.locator(TERMINAL).click();
  await page.keyboard.type('Hanako 21');
  await page.keyboard.press('Enter');

  expect(await waitOutcome(page, run, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(() => terminalLines(page)).toEqual(expect.arrayContaining(['hi Hanako 42']));
});

test('cpp: @nightly throw は例外が無効のためコンパイルエラーになり、プログラムは動かない (#573)', async ({ page }) => {
  const app = await openCpp(page);
  await replaceLines(app, [
    '#include <cstdio>',
    '',
    'int main() {',
    '    std::puts("EXCEPTIONS_RAN");',
    '    try {',
    '        throw 1;',
    '    } catch (int) {',
    '    }',
    '    return 0;',
    '}',
  ]);

  const outcome = await runAndWait(page, FIRST_RUN_TIMEOUT_MS);
  await enlargeTerminal(page);
  expect(outcome, `terminal:\n${await terminalText(page)}`).toBe('failure');
  await expect.poll(() => terminalText(page)).toContain("cannot use 'throw' with exceptions disabled");
  expect(await terminalText(page)).not.toContain('EXCEPTIONS_RAN');
});
