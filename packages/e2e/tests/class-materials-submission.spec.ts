import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { CLASS_POLICY_PRESETS, encodeClassPackage } from '@typedcode/shared';
import { EditorApp, listZipEntries, readZipEntryText } from './helpers/app.js';
import { replaceCode, runAndWait, terminalText } from './helpers/cExecution.js';
import { readRunOutputs } from './helpers/runFiles.js';
import { showTerminal } from './helpers/runArgs.js';
import { classPackageFile, loadClassPackage, waitDialogOpen } from './helpers/scenario.js';
import { runVerifyCliWithResult, type CliResultEntry } from './helpers/verifyCli.js';

/**
 * 授業・課題の教材の提出と照合 (ADR-0715 / #1258) の往復を、実物 (Wasmer + clang) で確かめる。配布物は作問画面と同じ
 * `encodeClassPackage` で作る `tcclass/2` で、問題 1 は教材 `input.txt` と雛形を持ち、問題 2 は雛形だけを持つ。
 *
 * 確かめること (#1258 の受け入れ条件 1): 配布物を読み込み、問題 1 の C の実行が配られた `input.txt` から
 * `output/result.txt` (`sum=60\n`) と、作業フォルダの直下に `result.txt` を書く (#1306)。全タブを書き出した ZIP に
 * `attachments.json` と `outputs/p1.c/` の下の 2 つが作業フォルダからのパスのまま入り、verify-cli に配布物の原本を `--class-package` で渡すと、問題 1 の照合が `match`、
 * 教材の無い問題 2 が `not-applicable` になり、終了コードは 0 のまま。実行の後にコードを変えて書き出すと、生成物が
 * 「提出したソースとは別の版」(`source: 'other'`) と示され、照合のコードは変わらない (受け入れ条件 4 の往復)。
 *
 * clang を外部の配信物から取るので `@nightly`。持ち帰りの方針 (`take-home`) にして、作業スペースへ移るときに画面共有の
 * 選択を出さない。取得と初期化を 1 回で済ませるため、ページは 1 つを使い回す。
 */

test.describe.configure({ mode: 'serial', timeout: 480_000 });

const bytes = (text: string) => new TextEncoder().encode(text);

/** 2 問の授業。問題 1 だけが教材を持つ。どちらも雛形を持つので、proof に問題の記録 (`templateName`) が残る */
const PACKAGE = encodeClassPackage({
  classId: 'e2e-materials-1258',
  allowed: { languages: ['c'] },
  policy: CLASS_POLICY_PRESETS['take-home'],
  bundle: {
    schema: 'tcexam-exam/1',
    problems: [
      {
        problemId: 'p1',
        statement: '# input.txt の数の合計を output/result.txt に書く',
        starter: { filename: 'p1.c', language: 'c', content: '/* p1 */\n' },
      },
      {
        problemId: 'p2',
        statement: '# 教材の無い問題',
        starter: { filename: 'p2.c', language: 'c', content: '/* p2 */\n' },
      },
    ],
  },
  materials: [{ problemId: 'p1', path: 'input.txt', bytes: bytes('10\n20\n30\n') }],
});

/** 入力の合計を output/result.txt に、値の数を直下の result.txt に書く */
const SUM = `#include <stdio.h>
int main(void) {
    FILE *in = fopen("input.txt", "r");
    if (!in) return 1;
    int x, sum = 0, count = 0;
    while (fscanf(in, "%d", &x) == 1) sum += x, count++;
    fclose(in);
    FILE *out = fopen("output/result.txt", "w");
    if (!out) return 2;
    fprintf(out, "sum=%d\\n", sum);
    if (fclose(out) != 0) return 3;
    out = fopen("result.txt", "w");
    fprintf(out, "%d", count);
    return fclose(out) == 0 ? 0 : 4;
}
`;

let page: Page;
let app: EditorApp;
/** 採点者の手元の原本 (`--class-package` に渡す) */
let packagePath: string;

test.beforeAll(async ({ browser }) => {
  packagePath = join(mkdtempSync(join(tmpdir(), 'tc-e2e-class-')), 'e2e-materials-1258.tcclass');
  writeFileSync(packagePath, PACKAGE);
  page = await browser.newPage();
  app = new EditorApp(page);
  await app.openModeFresh('assignment', { waitReady: false });
  await waitDialogOpen(app, 'welcome');
  const loaded = await loadClassPackage(app, {
    ...classPackageFile(),
    name: 'e2e-materials-1258.tcclass',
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

/** 書き出した ZIP を、配布物の原本と一緒に verify-cli にかける。proof の ZIP の中のパス → 結果 */
function verifyWithPackage(zip: string): { exitCode: number; byProof: Map<string, CliResultEntry>; stdout: string } {
  const res = runVerifyCliWithResult(zip, ['--mode', 'fast', '--class-package', packagePath]);
  return {
    exitCode: res.exitCode,
    byProof: new Map(res.results.map((entry) => [entry.filename, entry])),
    stdout: res.stdout,
  };
}

test('c: @nightly 配布 → 読込 → C の実行 → 生成物 → 提出 → CLI の照合で、sum=60 の生成物を取り出せ、照合が match になる (#1258)', async () => {
  await app.switchToTab(await tabOf('p1'));
  await replaceCode(app, SUM);
  expect(await runAndWait(page), await terminalText(page)).toBe('success');
  expect(await readRunOutputs(page)).toEqual({ 'output/result.txt': 'sum=60\n', 'result.txt': '3' });

  const zip = await app.exportAllTabs();

  expect(await listZipEntries(zip)).toEqual(
    expect.arrayContaining(['attachments.json', 'outputs/p1.c/output/result.txt', 'outputs/p1.c/result.txt'])
  );
  expect(await readZipEntryText(zip, 'outputs/p1.c/output/result.txt')).toBe('sum=60\n');
  expect(await readZipEntryText(zip, 'outputs/p1.c/result.txt')).toBe('3');
  const { exitCode, byProof, stdout } = verifyWithPackage(zip);
  expect(exitCode, stdout).toBe(0);
  expect(byProof.get('p1_proof.json')?.classMaterials).toEqual({
    code: 'match',
    listing: 'listed',
    classId: 'e2e-materials-1258',
    problemId: 'p1',
    outputs: {
      status: 'included',
      files: [
        { path: 'result.txt', size: 1 },
        { path: 'output/result.txt', size: 7 },
      ],
      source: 'same',
    },
    // 配布物に入力の補助の指定が無い (#1315)
    assist: { code: 'assist-not-specified', turnedOff: [], differences: [] },
    // SEB の指定も無い (#1639)
    seb: { status: 'not-applicable', code: 'seb-not-specified' },
  });
  expect(byProof.get('p2_proof.json')?.classMaterials).toMatchObject({ code: 'not-applicable', problemId: 'p2' });
  expect(stdout).toMatch(/^Materials:\s+MATCH: /m);
});

test('c: @nightly 実行の後にコードを変えて提出すると、生成物が提出したソースとは別の版のものと示される (#1258)', async () => {
  await app.switchToTab(await tabOf('p1'));
  await replaceCode(app, SUM);
  expect(await runAndWait(page), await terminalText(page)).toBe('success');
  await replaceCode(app, `${SUM}// edited after the run\n`);

  const zip = await app.exportAllTabs();

  const { exitCode, byProof, stdout } = verifyWithPackage(zip);
  expect(exitCode, stdout).toBe(0);
  expect(byProof.get('p1_proof.json')?.classMaterials).toMatchObject({
    code: 'match',
    outputs: { status: 'included', source: 'other' },
  });
});
