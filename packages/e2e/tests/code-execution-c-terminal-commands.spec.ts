import { test, expect, type Page } from '@playwright/test';
import { EditorApp, readAllProofEvents } from './helpers/app.js';
import {
  enlargeTerminal,
  FIRST_RUN_TIMEOUT_MS,
  replaceCode,
  runAndWait,
  squigglyLines,
  TERMINAL,
  terminalText,
} from './helpers/cExecution.js';
import { deleteFile } from './helpers/explorer.js';
import { activeTabId, addNamedTab, nameActiveTab, setTabCode } from './helpers/programSources.js';
import { showTerminal } from './helpers/runArgs.js';
import { expectRunFileCounts, setRunFiles, textFile } from './helpers/runFiles.js';
import {
  recordedRuns,
  runTerminalCommand,
  terminalInputs,
  terminalRows,
  typeTerminalLine,
  waitForPrompt,
} from './helpers/terminalCommands.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * ターミナルに `gcc` と `./main` を打って、コンパイルと実行を別々に行う (#1619) ことを、実物 (Wasmer + clang) で確かめる。
 *
 * - コンパイルと実行が別で、コンパイルし直すまで前のプログラムが動く。終了コードは `$?` で読める
 * - `gcc -c` で作った `.o` を `gcc` でリンクする。分けて忘れたときは、本物と同じリンクのエラーになる
 * - エラーは打ったとおりの名前で出て、タブの行にマーカーが付き、`&&` の後ろは動かない
 * - `<` と `>` で標準入出力をファイルにつなぐ。止めた後も次のコマンドを打てる。実行ボタンの後も打てる
 * - 書き出した ZIP は verify-cli を通り、打った行と `./main` の実行が、ソースのタブに残る
 *
 * 実行系を外部の配信物から取るので `@nightly`。取得と初期化を 1 回で済ませるため、ページは 1 つを使い回す。clang の無い
 * 部分は PR ゲートの `terminal-commands.spec.ts` が見る。
 */

test.describe.configure({ mode: 'serial', timeout: 360_000 });

const lines = (...rows: string[]) => `${rows.join('\n')}\n`;
const say = (text: string, exitCode = 0) =>
  lines('#include <stdio.h>', 'int main(void) {', `    printf("${text}\\n");`, `    return ${exitCode};`, '}');

let page: Page;
let app: EditorApp;
let main: string;

/** コマンドを打って終わりを待つ。最初の `gcc` は実行系の取得を含む */
const run = (line: string) => runTerminalCommand(page, line, FIRST_RUN_TIMEOUT_MS);

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage({ viewport: { width: 1280, height: 1400 } });
  app = new EditorApp(page);
  await app.openCasualFresh();
  await showTerminal(page);
  await enlargeTerminal(page);
  main = await activeTabId(app);
  await nameActiveTab(app, main, 'main.c', say('one', 3));
});

test.afterAll(async () => {
  await page.close();
});

test('c: @nightly gcc はコンパイルだけを行い、./main は次に gcc を打つまで前のプログラムを動かす (#1619)', async () => {
  // 実行系の取得の行が出る 1 回目だけ、出力の中身を見ない
  await run('gcc main.c -o main');
  expect(await run('ls -1')).toEqual(['main', 'main.c']);
  expect(await run('./main')).toEqual(['one']);
  expect(await run('echo $?')).toEqual(['3']);

  await setTabCode(app, main, say('two'));
  expect(await run('./main'), 'コードを直しただけでは変わらない').toEqual(['one']);
  expect(await run('gcc main.c -o main && ./main')).toEqual(['two']);
});

test('c: @nightly コンパイルのエラーは打ったとおりの名前で出て、タブにマーカーが付き、&& の後ろは動かない (#1619)', async () => {
  await setTabCode(app, main, lines('#include <stdio.h>', 'int main(void) {', '    printf("x")', '}'));
  const output = (await run('gcc main.c -o main && ./main')).join('\n');
  expect(output).toMatch(/^main\.c:3:\d+: error: expected ';' after expression/m);
  expect(output).toContain('1 error generated.');
  expect(output).not.toContain('two');
  await expect.poll(() => squigglyLines(page, 'error')).toEqual(['    printf("x")']);
  expect(await run('echo $?')).toEqual(['1']);
  // 失敗した gcc は、前のプログラムを消さない
  expect(await run('./main')).toEqual(['two']);
});

test('c: @nightly 2 つのファイルを gcc -c で別々にコンパイルし、.o をリンクして動かす (#1619)', async () => {
  await setTabCode(
    app,
    main,
    lines('#include <stdio.h>', '#include "add.h"', 'int main(void) {', '    printf("%d\\n", add(2, 3));', '}')
  );
  await addNamedTab(app, 'add.c', lines('#include "add.h"', 'int add(int a, int b) { return a + b; }'));
  await addNamedTab(app, 'add.h', lines('int add(int a, int b);'));

  expect((await run('gcc main.c -o main')).join('\n')).toMatch(/undefined symbol: add\b/);
  expect(await run('gcc -c main.c && gcc -c add.c && ls -1')).toEqual([
    'add.c',
    'add.h',
    'add.o',
    'main',
    'main.c',
    'main.o',
  ]);
  expect(await run('gcc main.o add.o -o main && ./main')).toEqual(['5']);
});

test('c: @nightly < と > で標準入出力をファイルにつなぎ、キーボードからも入力できる (#1619)', async () => {
  await app.switchToTab(main);
  await replaceCode(
    app,
    lines(
      '#include <stdio.h>',
      'int main(void) {',
      '    int x, sum = 0;',
      '    while (scanf("%d", &x) == 1) sum += x;',
      '    printf("sum=%d\\n", sum);',
      '}'
    )
  );
  await setRunFiles(page, [textFile('in.txt', '10 20\n30\n')]);
  expect(await run('gcc main.c -o sum && ./sum < in.txt')).toEqual(['sum=60']);
  expect(await run('./sum < in.txt > out.txt')).toEqual([]);
  expect(await run('cat out.txt')).toEqual(['sum=60']);
  await expectRunFileCounts(page, { inputs: 1, outputs: 1 });

  await typeTerminalLine(page, './sum');
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: 60_000 });
  await typeTerminalLine(page, '7 8');
  await page.keyboard.press('Control+D');
  await waitForPrompt(page, 60_000);
  expect((await terminalRows(page)).slice(-4)).toEqual(['$ ./sum', '7 8', 'sum=15', '$']);
});

test('c: @nightly 止まらないプログラムを Ctrl+C で止めても、実行ボタンで動かしても、続けてコマンドを打てる (#1619)', async () => {
  await replaceCode(app, lines('int main(void) {', '    for (;;) {}', '}'));
  expect(await run('gcc main.c -o loop')).toEqual([]);
  await typeTerminalLine(page, './loop');
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: 60_000 });
  await page.keyboard.press('Control+C');
  await waitForPrompt(page, 60_000);
  expect(await run('echo $?')).toEqual(['130']);

  await replaceCode(app, say('button'));
  expect(await runAndWait(page), await terminalText(page)).toBe('success');
  expect((await terminalRows(page)).slice(-3)).toEqual(['$ gcc -Wall main.c -o main && ./main', 'button', '$']);
  expect(await run('./sum < in.txt')).toEqual(['sum=60']);

  // 空白や引用符のある名前も、打った行のまま動く (#1628)
  const spaced = await addNamedTab(app, "it's mine.c", say('spaced'));
  expect(await runAndWait(page), await terminalText(page)).toBe('success');
  expect((await terminalRows(page)).slice(-2)).toEqual(['spaced', '$']);
  await deleteFile(app, spaced);
  await app.switchToTab(main);
});

test('c: @nightly 打った行と ./main の実行がソースのタブに残り、書き出した ZIP は verify-cli を通る (#1619)', async () => {
  const zip = await app.exportAllTabs();
  const result = runVerifyCliWithResult(zip, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);

  const [mainEvents = [], addEvents = [], headerEvents = []] = [...(await readAllProofEvents(zip)).values()];
  expect(terminalInputs(mainEvents)).toEqual(expect.arrayContaining(['gcc main.c -o main', './main', '7 8']));
  const runs = recordedRuns(mainEvents);
  // 失敗した gcc は使おうとしたソースを、`.o` から作ったプログラムの run は元のソースの全部を、入口を先頭にして残す
  expect(runs.flatMap(({ sources }) => (sources ? [sources.map(({ path }) => path)] : []))).toEqual([
    ['main.c', 'add.h'],
    ['main.c', 'add.h', 'add.c'],
  ]);
  // `gcc` は失敗したときだけ残る
  expect(runs.filter(({ phase }) => phase === 'result').map(({ outcome }) => outcome)).toEqual([
    'failure', // 終了コード 3 を返す ./main (実行ボタンの run と同じ分け方)
    'failure',
    'success',
    'failure', // セミコロンの無い gcc
    'success',
    'failure', // add の無いリンク
    'success',
    'success',
    'success',
    'success',
    'aborted',
    'success',
    'success',
  ]);
  expect([...recordedRuns(addEvents), ...recordedRuns(headerEvents)]).toEqual([]);
});
