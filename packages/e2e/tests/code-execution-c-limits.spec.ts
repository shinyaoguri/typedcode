import { test, expect, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { replaceLines, runAndWait, terminalText } from './helpers/cExecution.js';

/**
 * C / C++ の実行のスタックの大きさ (#1462)・使えるメモリの上限 (#1479) と、実行時エラーの説明 (#1463) の、実物 (Wasmer + clang) の検査。
 *
 * 確かめること:
 * - 関数の中の 4 MB の配列と 5,000 段の再帰が、C でも C++ でも success で終わる (`wasm-ld` の既定の 64 KiB では落ちる)
 * - スタックを超える配列・終わらない再帰・0 での割り算・abort() が failure で終わり、説明が 1 行で出て、SDK の
 *   スタックトレース (`wasm-function[…]`) は出ない。どの後でも、次の実行は success になる
 * - 大域の 100 MB と `malloc` の 400 MB は使える。確保し続けると 1 GiB の手前で `NULL` が返り、理由が 1 回だけ出て、
 *   プログラムは続く (上限が無いと約 4 GB まで取る)
 *
 * 説明の文言ごとの場合分けは code-runtime の `runtimeErrorMessage.test.ts` が見る。ここは、ブラウザと SDK が実際に出す
 * 文言がその表に当たることを見る。clang を外部の配信物から取るので `@nightly`。取得と初期化を 1 回で済ませるため、
 * 1 つのページで続けて実行する。
 *
 * ブラウザは headless shell ではなく、Chrome と同じ作りの Chromium (`channel`) を使う。既定の headless shell は、wasm の
 * 範囲外のアクセスを例外にできずにページごと落ちる (docs/pitfalls.md。利用者の Chrome では起きない)。
 */

test.use({ channel: 'chromium' });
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

/** 正常な大きさの確保の後に、`free` を忘れたループで上限まで取る (`kept` は、C++ の `-O2` に確保ごと消させないため) */
const LEAK_UNTIL_NULL = [
  '#include <stdio.h>',
  '#include <stdlib.h>',
  '#include <string.h>',
  'static char table[100000000];',
  'static char *volatile kept;',
  'int main(void) {',
  '    memset(table, 1, sizeof table);',
  '    char *big = (char *)malloc(400000000);',
  '    if (!big) return 1;',
  '    memset(big, table[99999999], 400000000);',
  '    printf("big=%d\\n", big[399999999]);',
  '    free(big);',
  '    int count = 0;',
  '    while ((kept = (char *)malloc(1 << 20)) != NULL) { memset(kept, 1, 1 << 20); count++; }',
  '    kept = (char *)realloc(NULL, 1 << 20);',
  '    if (kept == NULL) printf("null-after=%d\\n", count);',
  '    return 0;',
  '}',
];

for (const language of ['c', 'cpp']) {
  test(`${language}: @nightly 確保し続けると 1 GiB の手前で NULL が返り、理由が 1 回だけ出る (#1479)`, async () => {
    await app.setLanguage(language);
    await replaceLines(app, LEAK_UNTIL_NULL);
    expect(await runAndWait(page), await terminalText(page)).toBe('success');
    await expect.poll(() => terminalText(page)).toContain('null-after=');
    const text = await terminalText(page);
    // C では 100 MB の表とスタックの分が 1024 から引かれる (C++ の `-O2` は表を消す)
    const count = Number(text.match(/null-after=(\d+)/)?.[1]);
    expect(count, text).toBeGreaterThan(850);
    expect(count, text).toBeLessThan(1024);
    expect(text.match(/TypedCode: out of memory/g), text).toHaveLength(1);
    expect(text.indexOf('big=1'), text).toBeLessThan(text.indexOf('TypedCode: out of memory'));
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
