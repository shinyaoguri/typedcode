import { test, expect, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { replaceLines, runAndWait, terminalText } from './helpers/cExecution.js';

/**
 * C / C++ の実行のスタックの大きさ (#1462) と、実行時エラーの説明 (#1463) の、実物 (Wasmer + clang) の検査。
 *
 * 確かめること:
 * - 関数の中の 4 MB の配列と 5,000 段の再帰が、C でも C++ でも success で終わる (`wasm-ld` の既定の 64 KiB では落ちる)
 * - スタックを超える配列・終わらない再帰・0 での割り算・abort() が failure で終わり、説明が 1 行で出て、SDK の
 *   スタックトレース (`wasm-function[…]`) は出ない。どの後でも、次の実行は success になる
 *
 * 説明の文言ごとの場合分けは code-runtime の `runtimeErrorMessage.test.ts` が見る。ここは、ブラウザと SDK が実際に出す
 * 文言がその表に当たることを見る。clang を外部の配信物から取るので `@nightly`。取得と初期化を 1 回で済ませるため、
 * 1 つのページで続けて実行する。
 */

test.describe.configure({ timeout: 360_000 });

let page: Page;
let app: EditorApp;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  app = new EditorApp(page);
  await app.openCasualFresh();
});

test.afterAll(async () => {
  await page.close();
});

/** 値を計算して出す (最適化で配列や再帰が消えないよう、大きさと深さは volatile から読む) */
const LARGE_BUT_VALID = [
  '#include <stdio.h>',
  'int depth_sum(int n) {',
  '    if (n == 0) return 0;',
  '    return n % 10 + depth_sum(n - 1);',
  '}',
  'int main(void) {',
  '    volatile int count = 1000000;',
  '    volatile int depth = 5000;',
  '    int a[1000000];',
  '    long sum = 0;',
  '    for (int i = 0; i < count; i++) a[i] = i % 10;',
  '    for (int i = 0; i < count; i++) sum += a[i];',
  '    printf("array=%ld depth=%d\\n", sum, depth_sum(depth));',
  '    return 0;',
  '}',
];

for (const language of ['c', 'cpp']) {
  test(`${language}: @nightly 関数の中の 4 MB の配列と 5,000 段の再帰が動く (#1462)`, async () => {
    await app.setLanguage(language);
    await replaceLines(app, LARGE_BUT_VALID);
    expect(await runAndWait(page), await terminalText(page)).toBe('success');
    await expect.poll(() => terminalText(page)).toContain('array=4500000 depth=22500');
  });
}

for (const { name, body, message } of [
  {
    name: 'スタックを超える 12 MB の配列',
    body: ['    volatile int count = 3000000;', '    int a[3000000];', '    for (int i = 0; i < count; i++) a[i] = i;'],
    message: 'Runtime Error: Memory access out of bounds (',
  },
  {
    name: '終わらない再帰',
    body: ['    printf("%d\\n", forever(0));'],
    message: 'Runtime Error: Stack overflow (',
  },
  {
    name: '0 での割り算',
    body: ['    volatile int zero = 0;', '    printf("%d\\n", 5 / zero);'],
    message: 'Runtime Error: Division by zero',
  },
  {
    name: 'abort()',
    body: ['    abort();'],
    message: 'Runtime Error: Program stopped abnormally (',
  },
]) {
  test(`c: @nightly ${name}は failure で終わり、説明の 1 行だけが出て、次の実行は成功する (#1462 / #1463)`, async () => {
    await app.setLanguage('c');
    await replaceLines(app, [
      '#include <stdio.h>',
      '#include <stdlib.h>',
      'int forever(int n) { return n < 0 ? 0 : forever(n + 1) + 1; }',
      'int main(void) {',
      ...body,
      '    return forever(-1);',
      '}',
    ]);
    expect(await runAndWait(page), await terminalText(page)).toBe('failure');
    await expect.poll(() => terminalText(page)).toContain('$ C failed with code 1');
    const text = await terminalText(page);
    expect(text).toContain(message);
    expect(text).not.toContain('wasm-function[');

    await replaceLines(app, ['#include <stdio.h>', 'int main(void) { printf("after-%d\\n", 6 * 7); return 0; }']);
    expect(await runAndWait(page), await terminalText(page)).toBe('success');
    await expect.poll(() => terminalText(page)).toContain('after-42');
  });
}
