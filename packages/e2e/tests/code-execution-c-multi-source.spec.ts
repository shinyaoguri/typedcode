import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { type CodeExecutionSource, isProofExportFilename } from '@typedcode/shared';
import { EditorApp, listZipEntries, readAllProofEvents, type ProofEvent } from './helpers/app.js';
import { deleteFile } from './helpers/explorer.js';
import {
  enlargeTerminal,
  FIRST_RUN_TIMEOUT_MS,
  runAndWait,
  squigglyLines,
  startRun,
  TERMINAL,
  terminalText,
  waitOutcome,
} from './helpers/cExecution.js';
import {
  activeTabId,
  addNamedTab,
  nameActiveTab,
  runSourcesInZip,
  saveProgramSources,
  setTabCode,
} from './helpers/programSources.js';
import { saveRunArgs, showTerminal } from './helpers/runArgs.js';
import { setRunFiles, textFile } from './helpers/runFiles.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * C の複数ソース (#713 / ADR-0066) を実物 (Wasmer + clang) でまとめてコンパイルする nightly 検査。Issue の受け入れ条件
 * 1〜6 に対応する。
 *
 * 1. 入口 (main.c) と選んだ add.c・add.h だけをまとめてコンパイルし、選んでいない C のタブ (別の main を持つ) は混ざらない
 * 2. 選んだファイルのコンパイルエラーは、そのファイルのタブの行にマーカーが付く (入口のタブには付かない)
 * 3. 選んだ集合が足りなければ `undefined symbol`、重なれば `duplicate symbol` でリンクに失敗する
 * 4. 改名・タブを閉じる・実行中の編集は、次の run の開始時に今のタブから引き直して効く (実行中の run には効かない)
 * 5. export の ZIP のソースは `main.c` / `add.c` / `add.h` (`add.h.c` は無い) で、verify-cli が全 proof を通し、提出物の
 *    照合も一致する。実行の start は入口の proof にだけ記録され、`sources` が sandbox に置いた名前の全部で、各要素の
 *    チェーンの根から ZIP の中の対のソースを引くと同じ 3 つになる (重名の ZIP は PR ゲートの program-sources.spec.ts)
 * 6. docs/examples の count-lines (3 ファイル) が、入力ファイルと引数を使って動く
 *
 * 実行系を外部の配信物から取るので `@nightly`。取得と初期化を 1 回で済ませるため、ページは 1 つを使い回し、テストごとに
 * 新しいタブの組を作る (選んだ集合はタブの ID で持つので、前のテストのタブとは混ざらない)。条件 5 の export は最初の
 * テストで行い、ZIP にそのテストのタブだけが入るようにする。実行の状態は状態契約 (`data-exec-*` /
 * `data-stdin-state` / `data-program-sources-count`) で読み、ターミナルからは利用者のコードと clang / wasm-ld が出した
 * 文字列と、controller の `$ Sources` の行だけを読む。
 */

test.describe.configure({ timeout: 360_000 });

const MAIN = '#include <stdio.h>\n#include "add.h"\nint main(void) {\n    printf("sum=%d\\n", add(2, 3));\n}\n';
const ADD_C = '#include "add.h"\nint add(int a, int b) { return a + b; }\n';
const ADD_H = 'int add(int a, int b);\n';
/** 選ばない C のタブ。これも main を持つので、混ざれば `duplicate symbol: main` になる */
const OTHER = '#include <stdio.h>\nint main(void) {\n    puts("OTHER");\n}\n';

/** docs/examples の count-lines (#713 の分割コンパイルの例)。例を写さず、その場で読む */
const COUNT_LINES = (name: string): string =>
  readFileSync(new URL(`../../../docs/examples/c-native/count-lines/${name}`, import.meta.url), 'utf8');

let page: Page;
let app: EditorApp;

test.beforeAll(async ({ browser }) => {
  // 診断の行を読む run があるので、ターミナルを広げられる高さにする (code-execution-c-diagnostics.spec.ts と同じ)
  page = await browser.newPage({ viewport: { width: 1280, height: 1400 } });
  app = new EditorApp(page);
  await app.openCasualFresh();
  await showTerminal(page);
});

test.afterAll(async () => {
  await page.close();
});

interface AddProgram {
  main: string;
  addC: string;
  addH: string;
}

/**
 * 新しいタブに main.c・add.c・add.h を作り、入口 (main.c) に add.c と add.h を選んで保存する。アクティブは入口。
 * `reuseActive` は今のアクティブなタブを main.c にする (起動直後の 1 つめのタブを使い、export に余計なタブを入れない)。
 * 前に作ったファイルは消す (同じ名前のファイルが残っていると、Run は `gcc` の行を打たない。#1628)
 */
async function addProgram(opts: { reuseActive?: boolean } = {}): Promise<AddProgram> {
  const earlier = opts.reuseActive ? [] : (await app.tabs()).map(({ id }) => id);
  let main: string;
  if (opts.reuseActive) {
    main = await activeTabId(app);
    await nameActiveTab(app, main, 'main.c', MAIN);
  } else {
    main = await addNamedTab(app, 'main.c', MAIN);
  }
  const addC = await addNamedTab(app, 'add.c', ADD_C);
  const addH = await addNamedTab(app, 'add.h', ADD_H);
  await app.switchToTab(main);
  for (const id of earlier) await deleteFile(app, id);
  await app.switchToTab(main);
  await saveProgramSources(page, [addC, addH]);
  return { main, addC, addH };
}

let terminalEnlarged = false;

/**
 * ターミナルのパネルを 1 回だけ広げる (`enlargeTerminal` は広がらないと落ちるので、2 回目は何もしない)。1 回目の run は
 * 実行系の取得と初期化の行を出し、既定の高さでは run の先頭の `$ gcc` の行が見えている行から流れる
 */
async function enlargeTerminalOnce(): Promise<void> {
  if (terminalEnlarged) return;
  await enlargeTerminal(page);
  terminalEnlarged = true;
}

const terminalLines = async (): Promise<string[]> => (await terminalText(page)).split('\n').map((l) => l.trim());

/** 最後の Run が打った `gcc` の行 (#1628) に並ぶソースの名前 (ヘッダは並ばない) */
async function typedSources(): Promise<string[] | undefined> {
  const line = (await terminalLines()).filter((l) => l.startsWith('$ gcc ')).at(-1);
  return line?.match(/\S+\.[ch]\b/g)?.map(String);
}

/** 入口のタブで実行して終わり方を返す (アクティブを入口にしてから押す。終わったらターミナルを広げてある) */
async function runEntry(entry: string, timeout = FIRST_RUN_TIMEOUT_MS): Promise<string | null> {
  await app.switchToTab(entry);
  const outcome = await runAndWait(page, timeout);
  await enlargeTerminalOnce();
  return outcome;
}

async function closeTab(id: string): Promise<void> {
  await deleteFile(app, id);
}

/** 開いている間のエラーのマーカーの行 (同じ行の重複は 1 つにする。ヘッダは取り込んだソースの数だけ診断が出る) */
async function errorLinesIn(tabId: string): Promise<string[]> {
  await app.switchToTab(tabId);
  return [...new Set(await squigglyLines(page, 'error'))];
}

function codeExecutions(events: ProofEvent[]): { phase?: string; sources?: CodeExecutionSource[] }[] {
  return events
    .filter((e) => e.type === 'codeExecution')
    .map((e) => (e.data ?? {}) as { phase?: string; sources?: CodeExecutionSource[] });
}

test('c: @nightly 入口と選んだ add.c・add.h だけをまとめてコンパイルし、export は 3 つのソースのまま verify-cli を通って、sources は入口の start にだけ残る (#713 条件 1 / 5)', async () => {
  const { main, addC, addH } = await addProgram({ reuseActive: true });
  const other = await addNamedTab(app, 'other.c', OTHER);

  expect(await runEntry(main), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(terminalLines).toContain('sum=5');
  expect(await typedSources()).toEqual(['main.c', 'add.c']);
  const text = await terminalText(page);
  expect(text).not.toContain('OTHER');
  expect(text).not.toContain('duplicate symbol: main');

  // 条件 5: 選ばなかったタブを閉じて、入口と選んだ 2 つだけを export する
  await closeTab(other);
  expect((await app.tabs()).map((tab) => tab.id)).toEqual([main, addC, addH]);
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const entries = await listZipEntries(zipPath);
  expect(entries.filter((name) => /\.[ch]$/.test(name)).sort()).toEqual(['add.c', 'add.h', 'main.c']);
  expect(entries).not.toContain('add.h.c');
  expect(entries.filter(isProofExportFilename)).toHaveLength(3);

  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.results.map((r) => r.valid)).toEqual([true, true, true]);
  for (const name of ['main.c', 'add.c', 'add.h']) {
    expect(result.stdout, name).toMatch(new RegExp(`^Source:\\s+${name.replace('.', '\\.')}\\s+MATCH`, 'm'));
  }
  expect(result.stdout).not.toContain('Source file not matched to any proof');

  // 実行の記録は入口の proof にだけあり、start の sources が sandbox に置いた名前の全部。選んだタブには無い
  // (ZIP の proof の並びはタブの順 = main.c・add.c・add.h)
  const executions = [...(await readAllProofEvents(zipPath)).values()].map(codeExecutions);
  expect(executions.map((runs) => runs.length > 0)).toEqual([true, false, false]);
  const starts = executions[0]!.filter((run) => run.phase === 'start');
  expect(starts.map((run) => run.sources?.map(({ path }) => path))).toEqual([['main.c', 'add.c', 'add.h']]);
  // 各要素のチェーンの根から、ZIP の中の対のソースを引くと、置いた 3 つのファイルになる
  expect(await runSourcesInZip(zipPath)).toEqual({
    'main.c': [{ paths: ['main.c', 'add.c', 'add.h'], zipSources: ['main.c', 'add.c', 'add.h'] }],
  });
});

test('c: @nightly 選んだ add.c と add.h のコンパイルエラーは、それぞれのタブの行にマーカーが付き、入口のタブには付かない (#713 条件 2)', async () => {
  const { main, addC, addH } = await addProgram();

  const brokenAddC = 'int add(int a, int b) { return a + b }';
  await setTabCode(app, addC, `#include "add.h"\n${brokenAddC}\n`);
  expect(await runEntry(main), `terminal:\n${await terminalText(page)}`).toBe('failure');
  await expect.poll(() => terminalText(page)).toMatch(/add\.c:2:\d+: error: expected ';'/);
  await expect.poll(() => errorLinesIn(addC)).toEqual([brokenAddC]);
  expect(await errorLinesIn(main)).toEqual([]);
  expect(await errorLinesIn(addH)).toEqual([]);

  // ヘッダの誤りは main.c と add.c の両方が取り込むが、マーカーは add.h のタブの行に付く。add.c の前の run の
  // マーカーは、この run の開始時に消える
  await setTabCode(app, addC, ADD_C);
  const brokenAddH = 'static inline int twice(int x) { return x * undefined_factor; }';
  await setTabCode(app, addH, `${ADD_H}${brokenAddH}\n`);
  expect(await runEntry(main, 60_000), `terminal:\n${await terminalText(page)}`).toBe('failure');
  await expect
    .poll(() => terminalText(page))
    .toMatch(/add\.h:2:\d+: error: use of undeclared identifier 'undefined_factor'/);
  await expect.poll(() => errorLinesIn(addH)).toEqual([brokenAddH]);
  expect(await errorLinesIn(main)).toEqual([]);
  expect(await errorLinesIn(addC)).toEqual([]);
});

test('c: @nightly 選んだ集合に定義が無ければ undefined symbol、入口にも同じ定義があれば duplicate symbol でリンクに失敗する (#713 条件 3)', async () => {
  const { main, addH } = await addProgram();

  await saveProgramSources(page, [addH]);
  expect(await runEntry(main), `terminal:\n${await terminalText(page)}`).toBe('failure');
  expect(await typedSources()).toEqual(['main.c']);
  await expect.poll(() => terminalText(page)).toMatch(/undefined symbol: add\b/);

  const { main: main2 } = await addProgram();
  await setTabCode(app, main2, MAIN.replace('int main', 'int add(int a, int b) { return a + b; }\nint main'));
  expect(await runEntry(main2, 60_000), `terminal:\n${await terminalText(page)}`).toBe('failure');
  expect(await typedSources()).toEqual(['main.c', 'add.c']);
  await expect.poll(() => terminalText(page)).toMatch(/duplicate symbol: add\b/);
});

test('c: @nightly 改名とタブを閉じることは次の run で効き、実行中の編集はその run に効かず、止めた後の run は今の中身で動く (#713 条件 4)', async () => {
  const { main, addC, addH } = await addProgram();
  const WAIT_THEN_SUM =
    '#include <stdio.h>\n#include "add.h"\nint main(void) {\n    while (getchar() != EOF) {}\n    printf("sum=%d\\n", add(2, 3));\n}\n';
  await setTabCode(app, main, WAIT_THEN_SUM);

  // 実行中に add.c を書き換えても、その run は開始時の中身 (a + b) で動く
  await app.switchToTab(main);
  const first = await startRun(page);
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: FIRST_RUN_TIMEOUT_MS });
  await setTabCode(app, addC, ADD_C.replace('a + b', 'a * b'));
  await page.locator('#stdin-eof-btn').click();
  expect(await waitOutcome(page, first, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(terminalLines).toContain('sum=5');

  // 実行中に書き換えてから止め、もう一度動かすと、今の中身 (a - b) で動く
  await app.switchToTab(main);
  const second = await startRun(page);
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: 60_000 });
  await setTabCode(app, addC, ADD_C.replace('a + b', 'a - b'));
  await page.locator('#stop-code-btn').click();
  expect(await waitOutcome(page, second, 60_000)).toBe('aborted');
  await app.switchToTab(main);
  const third = await startRun(page);
  // 止めた後の run は実行系の立て直しから始まりうるので、1 回目と同じだけ待つ
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: FIRST_RUN_TIMEOUT_MS });
  await page.locator('#stdin-eof-btn').click();
  expect(await waitOutcome(page, third, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(terminalLines).toContain('sum=-1');

  // 改名は次の run の名前に効く (選んだ集合はタブの ID で持つので、選び直さなくてよい)
  await setTabCode(app, main, MAIN);
  await app.switchToTab(addC);
  await nameActiveTab(app, addC, 'plus.c', ADD_C);
  await app.switchToTab(main);
  await expect(page.locator('#program-sources-btn')).toHaveAttribute('data-program-sources-count', '2');
  expect(await runEntry(main, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
  expect(await typedSources()).toEqual(['main.c', 'plus.c']);
  await expect.poll(terminalLines).toContain('sum=5');

  // 選んだタブを閉じると、次の run には入らない (定義が無くなってリンクに失敗する)
  await closeTab(addC);
  await app.switchToTab(main);
  await expect(page.locator('#program-sources-btn')).toHaveAttribute('data-program-sources-count', '1');
  expect(await runEntry(main, 60_000), `terminal:\n${await terminalText(page)}`).toBe('failure');
  expect(await typedSources()).toEqual(['main.c']);
  await expect.poll(() => terminalText(page)).toMatch(/undefined symbol: add\b/);
  expect((await app.tabs()).map((tab) => tab.id)).toContain(addH);
});

test('c: @nightly docs/examples の count-lines (3 ファイル) が、入力ファイルと引数で行数を数える (#713 条件 6)', async () => {
  const main = await addNamedTab(app, 'main.c', COUNT_LINES('main.c'));
  const linesC = await addNamedTab(app, 'lines.c', COUNT_LINES('lines.c'));
  const linesH = await addNamedTab(app, 'lines.h', COUNT_LINES('lines.h'));
  await app.switchToTab(main);
  await saveProgramSources(page, [linesC, linesH]);
  await saveRunArgs(page, ['sample.txt']);

  // examples の check.sh と同じ入力: 改行で終わる 3 行 / 改行で終わらない最後の行も 1 行
  for (const [content, expected] of [
    ['a\nb\nc\n', '3'],
    ['a\nb', '2'],
  ] as const) {
    await setRunFiles(page, [textFile('sample.txt', content)]);
    expect(await runEntry(main), `terminal:\n${await terminalText(page)}`).toBe('success');
    expect(await typedSources()).toEqual(['main.c', 'lines.c']);
    await expect.poll(terminalLines, { message: JSON.stringify(content) }).toContain(expected);
  }
});
