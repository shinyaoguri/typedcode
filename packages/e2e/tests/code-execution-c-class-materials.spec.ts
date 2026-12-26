import { test, expect, type Page } from '@playwright/test';
import { CLASS_POLICY_PRESETS, encodeClassPackage } from '@typedcode/shared';
import { EditorApp } from './helpers/app.js';
import { replaceCode, runAndWait, terminalText } from './helpers/cExecution.js';
import { EXPLORER } from './helpers/explorer.js';
import {
  closeRunFiles,
  downloadRunFile,
  expectRunFileCounts,
  openRunFiles,
  readRunOutputs,
  runFilePaths,
} from './helpers/runFiles.js';
import { showTerminal } from './helpers/runArgs.js';
import { classPackageFile, loadClassPackage, waitDialogOpen } from './helpers/scenario.js';

/**
 * 授業・課題の教材 (ADR-0715 / #1257) を C の実行に渡すことの、実物 (Wasmer + clang) の検査。配布物は作問画面と同じ
 * `encodeClassPackage` で作る `tcclass/2` で、問題 1 と問題 2 が別の中身の `input.txt` を持つ。
 *
 * 確かめること: 問題 1 の実行が配られた `input.txt` を読み、`output/result.txt` (`sum=60\n`) をエクスプローラーから取り出せる。
 * 再読み込みの後も、配布物を読み込み直さずに同じ結果になる。問題 2 の実行は自分の教材を読み、タブを切り替えても生成物が
 * 混ざらない。作業フォルダに書いたファイルも取り出せるが、次の実行は配られたままの教材だけから始まる (#1306)。
 *
 * clang を外部の配信物から取るので `@nightly`。持ち帰りの方針 (`take-home`) にして、作業スペースへ移るときと
 * 再読み込みで画面共有の選択を出さない。取得と初期化を 1 回で済ませるため、ページは 1 つを使い回す。
 */

test.describe.configure({ mode: 'serial', timeout: 480_000 });

const bytes = (text: string) => new TextEncoder().encode(text);

/** 2 問の授業。教材は問題ごとの `input.txt` */
const PACKAGE = encodeClassPackage({
  classId: 'e2e-materials-1257',
  allowed: { languages: ['c'] },
  policy: CLASS_POLICY_PRESETS['take-home'],
  bundle: {
    schema: 'tcexam-exam/1',
    problems: [
      { problemId: 'p1', statement: '# input.txt の数の合計' },
      { problemId: 'p2', statement: '# input.txt の数の合計 (2)' },
    ],
  },
  materials: [
    { problemId: 'p1', path: 'input.txt', bytes: bytes('10\n20\n30\n') },
    { problemId: 'p2', path: 'input.txt', bytes: bytes('1\n2\n') },
  ],
});

/** #705 の本文の例 (入力の合計を output/result.txt に書く) */
const SUM = `#include <stdio.h>
int main(void) {
    FILE *in = fopen("input.txt", "r");
    if (!in) return 1;
    int x, sum = 0;
    while (fscanf(in, "%d", &x) == 1) sum += x;
    fclose(in);
    FILE *out = fopen("output/result.txt", "w");
    if (!out) return 2;
    fprintf(out, "sum=%d\\n", sum);
    return fclose(out) == 0 ? 0 : 3;
}
`;

let page: Page;
let app: EditorApp;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  app = new EditorApp(page);
  await app.openModeFresh('assignment', { waitReady: false });
  await waitDialogOpen(app, 'welcome');
  const loaded = await loadClassPackage(app, {
    ...classPackageFile(),
    name: 'e2e-materials-1257.tcclass',
    buffer: Buffer.from(PACKAGE),
  });
  expect(loaded.askedScreenShare).toBe(false);
  await showTerminal(page);
});

test.afterAll(async () => {
  await page.close();
});

/** 問題のタブの ID (ファイル名 `<problemId>.c`) */
async function tabOf(problemId: string): Promise<string> {
  const tab = (await app.tabs()).find(({ filename }) => filename === `${problemId}.c`);
  if (!tab) throw new Error(`no tab for ${problemId}`);
  return tab.id;
}

test('c: @nightly 配られた input.txt を読む実行の output/result.txt を取り出せ、再読み込みの後も読み込み直さずに同じ結果になる (#1257)', async () => {
  await app.switchToTab(await tabOf('p1'));
  await expectRunFileCounts(page, { inputs: 1, outputs: 0 });
  await openRunFiles(page);
  await expect(page.locator(EXPLORER)).toHaveAttribute('data-run-files-inputs', 'materials');
  expect(await runFilePaths(page, 'inputs')).toEqual(['input.txt']);
  expect((await downloadRunFile(page, 'input.txt')).bytes.toString('utf8')).toBe('10\n20\n30\n');
  await closeRunFiles(page);

  await replaceCode(app, SUM);
  expect(await runAndWait(page), await terminalText(page)).toBe('success');
  expect(await readRunOutputs(page)).toEqual({ 'output/result.txt': 'sum=60\n' });

  // 生成物はページの中だけ。教材は作業スペースの IndexedDB にあるので、再読み込みの後も読み込み直さずに渡る
  await app.reloadAndResume();
  await showTerminal(page);
  await app.switchToTab(await tabOf('p1'));
  await expectRunFileCounts(page, { inputs: 1, outputs: 0 });
  expect(await runAndWait(page), await terminalText(page)).toBe('success');
  expect(await readRunOutputs(page)).toEqual({ 'output/result.txt': 'sum=60\n' });
});

test('c: @nightly 問題ごとに自分の input.txt を読み、タブを切り替えても生成物が混ざらない (#1257)', async () => {
  await app.switchToTab(await tabOf('p1'));
  await replaceCode(app, SUM);
  expect(await runAndWait(page), await terminalText(page)).toBe('success');

  await app.switchToTab(await tabOf('p2'));
  await expectRunFileCounts(page, { inputs: 1, outputs: 0 });
  await replaceCode(app, SUM);
  expect(await runAndWait(page), await terminalText(page)).toBe('success');
  expect(await readRunOutputs(page)).toEqual({ 'output/result.txt': 'sum=3\n' });

  await app.switchToTab(await tabOf('p1'));
  expect(await readRunOutputs(page)).toEqual({ 'output/result.txt': 'sum=60\n' });
});

test('c: @nightly 書いたファイルと書き換えた教材は取り出せるが、次の実行は配られたままの教材だけから始まる (#1306)', async () => {
  await app.switchToTab(await tabOf('p1'));
  await replaceCode(
    app,
    `#include <stdio.h>
int main(void) {
    if (fopen("result.txt", "r") || fopen("output/again.txt", "r")) return 5;
    int x = 0;
    FILE *in = fopen("input.txt", "r");
    if (!in || fscanf(in, "%d", &x) != 1 || x != 10) return 6;
    fclose(in);
    const char *names[] = {"input.txt", "result.txt", "output/again.txt"};
    for (int i = 0; i < 3; i++) {
        FILE *out = fopen(names[i], "w");
        fprintf(out, "%d", i);
        fclose(out);
    }
    return 0;
}
`
  );
  // 2 回目が 0 で終わるのは、1 回目に書いたファイルが無く、教材が元のままのときだけ
  for (const _ of [1, 2]) {
    expect(await runAndWait(page), await terminalText(page)).toBe('success');
    expect(await readRunOutputs(page)).toEqual({ 'input.txt': '0', 'output/again.txt': '2', 'result.txt': '1' });
  }
  await expectRunFileCounts(page, { inputs: 1 });
});
