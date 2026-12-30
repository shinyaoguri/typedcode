import { mkdtempSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { encodeClassPackage, isProofExportFilename } from '@typedcode/shared';
import { EditorApp, listZipEntries, readZipEntryText } from './helpers/app.js';
import {
  execState,
  FIRST_RUN_TIMEOUT_MS,
  replaceCode,
  runAndWait,
  startRun,
  TERMINAL,
  terminalText,
  waitOutcome,
} from './helpers/cExecution.js';
import { EXPLORER } from './helpers/explorer.js';
import {
  closeRunFiles,
  downloadRunFile,
  expectRunFileCounts,
  openRunFiles,
  type PickedFile,
  readRunOutputs,
  removeRunFile,
  runFileIssues,
  runFilePaths,
  setRunFiles,
  textFile,
} from './helpers/runFiles.js';
import { showTerminal } from './helpers/runArgs.js';
import { classPackageFile, loadClassPackage, waitDialogOpen } from './helpers/scenario.js';
import { runTerminalCommand } from './helpers/terminalCommands.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * 自由利用の画面から入力ファイルを渡して C を動かし、生成物をダウンロードする (#705) ことの、実物 (Wasmer + clang) の
 * 検査。実行側 (投入・回収・上限・symlink など) は画面を通さない code-execution-c-files.spec.ts が見るので、ここでは
 * ファイル選択 → 実行 → 一覧 → ダウンロードの経路と、書いたファイルが次の実行に渡ること (#1306) だけを見る。
 *
 * clang を外部の配信物から取るので `@nightly`。取得と初期化を 1 回で済ませるため、ページは 1 つを使い回す。
 *
 * 確かめること: 選んだ `input.txt` から `output/result.txt` (`sum=60\n`) をダウンロードでき、export の ZIP には入らず
 * verify-cli (fast) を通る。上書き・追記・日本語名・空ファイル・無いファイル。1 MiB のバイナリの全 byte 一致と seek。
 * 0 以外の終了。書いたファイルが別のタブの実行からも開け、上書き・削除が一覧に反映され、外したものは開けない。PC 上の元の
 * ファイルは変わらない。実行中の一覧の変更は次の実行から。停止した後の続行。回収できなかった理由。授業で教材の無い問題の実行には、入力も `output/` も用意しない (#1257。教材のある問題は
 * code-execution-c-class-materials.spec.ts)。
 */

test.describe.configure({ timeout: 360_000 });

const MiB = 1024 * 1024;

let page: Page;
let app: EditorApp;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  app = new EditorApp(page);
  await app.openCasualFresh();
  await showTerminal(page);
});

test.afterAll(async () => {
  await page.close();
});

/** main の中身だけを書いた C */
const main = (body: string): string =>
  `#include <errno.h>\n#include <stdio.h>\n#include <string.h>\nstatic char buf[65536];\nint main(void) {\n${body}\n}\n`;

/** code を実行し、終わり方を返す */
async function run(code: string, inputs: readonly PickedFile[]): Promise<string | null> {
  await setRunFiles(page, inputs);
  await replaceCode(app, code);
  return runAndWait(page);
}

/** 次の文字が来るまで待つ C の文 (実行中に画面を操作するため) */
const WAIT_FOR_INPUT = 'while (getchar() != EOF) {}';
async function endInput(): Promise<void> {
  await page.locator('#stdin-eof-btn').click();
}
async function startWaitingRun(code: string): Promise<number> {
  await replaceCode(app, code);
  const started = await startRun(page);
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: FIRST_RUN_TIMEOUT_MS });
  return started;
}

/** #705 の本文の例 */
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

test('c: @nightly 選んだ input.txt を読んだ結果を output/result.txt としてダウンロードでき、証明には何も残らない (#705)', async () => {
  expect(await run(SUM, [textFile('input.txt', '10\n20\n30\n')]), await terminalText(page)).toBe('success');

  await expectRunFileCounts(page, { inputs: 1, outputs: 1 });
  await openRunFiles(page);
  const tabId = (await app.tabs())[0]!.id;
  await expect(page.locator(`${EXPLORER} [data-explorer-item="output"]`)).toHaveAttribute('data-owner-tab-id', tabId);
  expect(await downloadRunFile(page, 'output/result.txt')).toEqual({
    name: 'result.txt',
    bytes: Buffer.from('sum=60\n'),
  });
  await closeRunFiles(page);
  // ターミナルでも、できたファイルが見える
  expect(await runTerminalCommand(page, 'ls output')).toEqual(['result.txt']);

  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const entries = await listZipEntries(zipPath);
  expect(entries.filter((name) => /input\.txt|result\.txt|output/.test(name))).toEqual([]);
  const proof = await readZipEntryText(zipPath, entries.find(isProofExportFilename)!);
  // ソースに書いた名前は残るので、中身 (入力と、プログラムが作った結果) で見る
  expect(proof).not.toMatch(/10\\n20\\n30|sum=60/);
  const verified = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(verified.passed, verified.stdout + verified.stderr).toBe(true);
});

// 上書きと追記を別のファイルで見るのは、Wasmer SDK 0.19.1 が「"w" で短くした後の "a"」を前の長さの位置に書くため
// (間が NUL で埋まる。packages/code-runtime/docs/pitfalls/code-execution.md の #992 の項。#1000)
test('c: @nightly 上書き・追記・日本語の名前と中身・空ファイルが画面からダウンロードでき、無いファイルは ENOENT になる (#705)', async () => {
  const outcome = await run(
    main(`
  FILE *f = fopen("input.txt", "w"); fputs("new", f); fclose(f);
  f = fopen("input.txt", "r"); if (!f || !fgets(buf, sizeof buf, f)) return 1; fclose(f);
  f = fopen("output/overwritten.txt", "w"); fputs(buf, f); fclose(f);
  f = fopen("output/appended.txt", "w"); fputs("1\\n", f); fclose(f);
  f = fopen("output/appended.txt", "a"); fputs("追記\\n", f); fclose(f);
  f = fopen("日本語.txt", "r"); if (!f || !fgets(buf, sizeof buf, f)) return 2; fclose(f);
  f = fopen("output/写し.txt", "w"); fputs(buf, f); fclose(f);
  f = fopen("empty.txt", "r"); if (!f || fgetc(f) != EOF) return 3; fclose(f);
  f = fopen("output/empty.txt", "w"); fclose(f);
  f = fopen("missing.txt", "r");
  int enoent = f == NULL && errno == ENOENT;
  f = fopen("output/missing.txt", "w"); fprintf(f, "enoent=%d", enoent); fclose(f);
  return 0;`),
    [textFile('input.txt', 'old old old'), textFile('日本語.txt', 'こんにちは\n'), textFile('empty.txt', '')]
  );
  expect(outcome, await terminalText(page)).toBe('success');

  // 書き換えた入力も、書いたファイルとして残る (#1306)
  expect(await readRunOutputs(page)).toEqual({
    'input.txt': 'new',
    'output/appended.txt': '1\n追記\n',
    'output/empty.txt': '',
    'output/missing.txt': 'enoent=1',
    'output/overwritten.txt': 'new',
    'output/写し.txt': 'こんにちは\n',
  });
});

test('c: @nightly 1 MiB のバイナリが全 byte 一致してダウンロードでき、seek して書き換えた結果も残る (#705)', async () => {
  const binary = Uint8Array.from({ length: MiB }, (_, i) => i % 256);
  const outcome = await run(
    main(`
  FILE *in = fopen("data.bin", "rb"), *out = fopen("output/copy.bin", "wb");
  if (!in || !out) return 1;
  size_t n;
  while ((n = fread(buf, 1, sizeof buf, in)) > 0) if (fwrite(buf, 1, n, out) != n) return 2;
  fclose(in); fclose(out);
  FILE *f = fopen("output/seek.txt", "w+"); fputs("abcdef", f);
  fseek(f, 2, SEEK_SET); fputs("XY", f); fclose(f);
  return 0;`),
    [{ name: 'data.bin', bytes: binary }]
  );
  expect(outcome, await terminalText(page)).toBe('success');

  await openRunFiles(page);
  const copy = await downloadRunFile(page, 'output/copy.bin');
  expect(copy.bytes).toHaveLength(MiB);
  expect(Buffer.compare(copy.bytes, binary)).toBe(0);
  expect((await downloadRunFile(page, 'output/seek.txt')).bytes.toString()).toBe('abXYef');
  await closeRunFiles(page);
});

test('c: @nightly 0 以外で終わっても書き終えたファイルはダウンロードでき、失敗の表示は残る (#705)', async () => {
  const outcome = await run(
    main('FILE *f = fopen("output/partial.txt", "w"); fputs("partial", f); fclose(f); return 7;'),
    []
  );

  expect(outcome).toBe('failure');
  expect(await readRunOutputs(page)).toEqual({ 'output/partial.txt': 'partial' });
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-outcome', 'failure');
  expect(await runTerminalCommand(page, 'echo $?')).toEqual(['7']);
});

test('c: @nightly 書いたファイルは別のタブの実行からも開け、上書き・削除・外した結果が次の実行に渡り、PC 上の元のファイルは変わらない (#1306)', async () => {
  const original = join(mkdtempSync(join(tmpdir(), 'tc-e2e-input-')), 'input.txt');
  await writeFile(original, '10\n');
  const first = `#include <sys/stat.h>\n${main(`
  FILE *f = fopen("input.txt", "a"); fputs("999\\n", f); fclose(f);
  f = fopen("result.txt", "w"); fputs("1", f); fclose(f);
  f = fopen("output/old.txt", "w"); fputs("old", f); fclose(f);
  f = fopen("output/taken-away.txt", "w"); fputs("x", f); fclose(f);
  return mkdir("data", 0777) || !(f = fopen("data/deep.txt", "w")) || fputs("deep", f) < 0 || fclose(f);`)}`;
  expect(await run(first, [original]), await terminalText(page)).toBe('success');
  expect(await readRunOutputs(page)).toEqual({
    'data/deep.txt': 'deep',
    'input.txt': '10\n999\n',
    'output/old.txt': 'old',
    'output/taken-away.txt': 'x',
    'result.txt': '1',
  });
  // 書き換えた入力は、書いたファイルの側に移る
  await expectRunFileCounts(page, { inputs: 0 });
  await openRunFiles(page);
  await removeRunFile(page, 'output/taken-away.txt');
  await closeRunFiles(page);

  const firstTab = (await app.tabs())[0]!.id;
  await app.addTab();
  const second = main(`
  FILE *f = fopen("result.txt", "r"); int n = 0;
  if (!f || fscanf(f, "%d", &n) != 1) return 1; fclose(f);
  f = fopen("input.txt", "r"); int a = 0, b = 0;
  if (!f || fscanf(f, "%d%d", &a, &b) != 2 || b != 999) return 2; fclose(f);
  if (!fopen("data/deep.txt", "r") || fopen("output/taken-away.txt", "r")) return 3;
  f = fopen("result.txt", "w"); fprintf(f, "%d", n + 1); fclose(f);
  return remove("output/old.txt") ? 4 : 0;`);
  await replaceCode(app, second);
  expect(await runAndWait(page), await terminalText(page)).toBe('success');
  expect(await readRunOutputs(page)).toEqual({
    'data/deep.txt': 'deep',
    'input.txt': '10\n999\n',
    'result.txt': '2',
  });
  expect(await readFile(original, 'utf8')).toBe('10\n');
  await app.switchToTab(firstTab);
});

test('c: @nightly 実行中に入力の一覧を変えても、その実行には混ざらず、次の実行から効く (#705)', async () => {
  await setRunFiles(page, [textFile('a.txt', '')]);
  const code = main(`
  ${WAIT_FOR_INPUT}
  FILE *f = fopen("output/seen.txt", "w");
  fprintf(f, "a=%d b=%d", fopen("a.txt", "r") != NULL, fopen("b.txt", "r") != NULL);
  fclose(f);
  return 0;`);

  const during = await startWaitingRun(code);
  await setRunFiles(page, [textFile('b.txt', '')]);
  await endInput();
  expect(await waitOutcome(page, during, 60_000), await terminalText(page)).toBe('success');
  expect(await readRunOutputs(page)).toEqual({ 'output/seen.txt': 'a=1 b=0' });

  const next = await startWaitingRun(code);
  await endInput();
  expect(await waitOutcome(page, next, 60_000), await terminalText(page)).toBe('success');
  expect(await readRunOutputs(page)).toEqual({ 'output/seen.txt': 'a=0 b=1' });
});

test('c: @nightly 停止した実行が書いたファイルは出ず、前のファイルは残り、編集と次の実行を続けられる (#705 / #1306)', async () => {
  const write = (name: string) => `FILE *f = fopen("output/${name}", "w"); fputs("x", f); fclose(f);`;
  expect(await run(main(`${write('before.txt')} return 0;`), []), await terminalText(page)).toBe('success');
  await expectRunFileCounts(page, { outputs: 1 });

  const stopped = await startWaitingRun(main(`${write('stopped.txt')} ${WAIT_FOR_INPUT} for (;;) {} return 0;`));
  await page.locator('#stop-code-btn').click();
  expect(await waitOutcome(page, stopped, 15_000)).toBe('aborted');
  expect(Object.keys(await readRunOutputs(page))).toEqual(['output/before.txt']);

  await replaceCode(app, main(`${write('after.txt')} return 0;`));
  expect(await runAndWait(page), await terminalText(page)).toBe('success');
  expect(Object.keys(await readRunOutputs(page))).toEqual(['output/after.txt', 'output/before.txt']);
  await app.expectConsistent();
});

test('c: @nightly 上限を超えた生成物と通常のファイルでないものは理由を出し、成功の表示と残りのファイルは変えない (#705)', async () => {
  const outcome = await run(
    `#define _GNU_SOURCE
#include <stdio.h>
#include <unistd.h>
static char buf[65536];
int main(void) {
  FILE *f = fopen("output/big", "wb");
  for (int i = 0; i < 256; i++) fwrite(buf, 1, sizeof buf, f);
  fputc(1, f); fclose(f);
  if (symlink("../main.c", "output/link")) return 1;
  f = fopen("output/ok.txt", "w"); fputs("ok", f); fclose(f);
  return 0;
}
`,
    []
  );
  expect(outcome, await terminalText(page)).toBe('success');

  await openRunFiles(page);
  expect(await runFilePaths(page, 'outputs')).toEqual(['output/ok.txt']);
  expect(await runFileIssues(page, 'output-issues')).toEqual([
    { reason: 'file-too-large', path: 'output/big' },
    { reason: 'unreadable', path: 'output/link' },
  ]);
  await closeRunFiles(page);
  expect((await execState(page)).outcome).toBe('success');
});

test('c: @nightly 授業で教材の無い問題の実行には、入力も output/ も用意せず、従来の実行のままにする (#705 / #1257)', async ({
  browser,
}) => {
  // 問題 1 にだけ教材を配る (tcclass/2)。問題 2 のタブの実行には、問題 1 の教材も output/ も渡らない
  const pkg = encodeClassPackage({
    classId: 'e2e-no-materials-1257',
    allowed: { languages: ['c'] },
    bundle: {
      schema: 'tcexam-exam/1',
      problems: [
        { problemId: 'p1', statement: '# 1' },
        { problemId: 'p2', statement: '# 2' },
      ],
    },
    materials: [{ problemId: 'p1', path: 'input.txt', bytes: new TextEncoder().encode('10\n') }],
  });
  const context = await browser.newContext();
  const classPage = await context.newPage();
  const classApp = new EditorApp(classPage);
  await classApp.openModeFresh('class', { screenShare: 'share', waitReady: false });
  await waitDialogOpen(classApp, 'welcome');
  await loadClassPackage(classApp, { ...classPackageFile(), buffer: Buffer.from(pkg) });
  const p2 = (await classApp.tabs()).find(({ filename }) => filename === 'p2.c');
  await classApp.switchToTab(p2!.id);
  await expectRunFileCounts(classPage, { inputs: 0, outputs: 0 });
  await replaceCode(
    classApp,
    main(
      'printf("%s\\n", fopen("input.txt", "r") ? "input" : "no-input"); FILE *f = fopen("output/x.txt", "w"); printf("%s\\n", f ? "collected" : "no-output-folder"); return 0;'
    )
  );

  expect(await runAndWait(classPage), await terminalText(classPage)).toBe('success');
  await expect.poll(() => terminalText(classPage)).toContain('no-input');
  await expect.poll(() => terminalText(classPage)).toContain('no-output-folder');
  await expectRunFileCounts(classPage, { inputs: 0, outputs: 0 });
  await context.close();
});
