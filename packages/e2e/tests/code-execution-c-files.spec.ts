import { test, expect, type Page } from '@playwright/test';
import { type ClangRun, type ClangRunResult, type RuntimeFile, runClang } from './helpers/codeRuntime.js';

/**
 * C / C++ の実行に入力ファイルを渡し、`output/` に書かれたファイルを受け取る (#992) ことの、実物 (Wasmer + clang) の検査。
 *
 * 画面を通さず、dev サーバのページから実行系を直接 import して動かす (`helpers/codeRuntime.ts`)。画面の経路 (#705) は
 * code-execution-c-run-files.spec.ts が見る。
 * Wasmer のファイルの扱い (中間フォルダの自動作成・symlink の見え方・`output/` を消された・置き換えられたとき) は
 * 型からは読み取れないので、SDK を上げて変わったら赤くなるようここで固定する。
 *
 * clang を外部の配信物から取るので `@nightly`。実行ごとに新しい sandbox を使うので、ページは 1 つを使い回す
 * (取得と初期化を 1 回で済ませる)。
 *
 * 確かめること: `input.txt` を読んで `output/result.txt` が返る。1 MiB のバイナリ・空のファイル・日本語名・サブフォルダが
 * バイト単位で一致する。0 以外の終了と実行時エラーでも返る。次の実行に前回の生成物と入力の変更が残らない。symlink の先を
 * 返さない。`output/` を消した・置き換えたときの理由。上限いっぱいの往復と超過。入力を渡さない実行は従来の形のまま。
 */

test.describe.configure({ timeout: 360_000 });

const MiB = 1024 * 1024;

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await page.goto('/');
});

test.afterAll(async () => {
  await page.close();
});

const HEADERS = ['stdio', 'stdlib', 'string', 'errno', 'unistd', 'sys/stat'].map((h) => `#include <${h}.h>`).join('\n');

/** main の中身だけを書いた C を走らせる。機能マクロは、`-std=c17` で隠れる POSIX の関数 (symlink など) を宣言させる */
const runMain = (body: string, run: Omit<ClangRun, 'code'>): Promise<ClangRunResult> =>
  runClang(page, {
    ...run,
    code: `#define _GNU_SOURCE\n${HEADERS}\nstatic char buf[65536];\nint main(void) {\n${body}\n}\n`,
  });

const text = (path: string, content: string): RuntimeFile => ({ path, bytes: new TextEncoder().encode(content) });

/** 生成物を、パス → 中身の文字列にする */
const outputTexts = ({ result }: ClangRunResult): Record<string, string> =>
  Object.fromEntries((result.outputFiles ?? []).map((f) => [f.path, new TextDecoder().decode(f.bytes)]));

/** in から out へ写す C の文 (失敗したら、その場で終了コードを変えて終わる) */
const copy = (from: string, to: string): string => `{
  FILE *in = fopen("${from}", "rb"), *out = fopen("${to}", "wb");
  if (!in || !out) return 90;
  size_t n;
  while ((n = fread(buf, 1, sizeof buf, in)) > 0) if (fwrite(buf, 1, n, out) != n) return 91;
  fclose(in);
  if (fclose(out) != 0) return 92;
}`;

/** #705 の例 (input.txt の数を足して output/result.txt に書く) */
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

for (const language of ['c', 'cpp'] as const) {
  test(`${language}: @nightly 渡した input.txt を読み、output/result.txt が返る (#992)`, async () => {
    const ran = await runClang(page, { language, code: SUM, inputFiles: [text('input.txt', '10\n20\n30\n')] });

    expect(ran.result, ran.io.stderr).toMatchObject({ success: true, exitCode: 0, outputIssues: [] });
    expect(outputTexts(ran)).toEqual({ 'output/result.txt': 'sum=60\n' });
  });
}

test('c: @nightly 1 MiB のバイナリ・空のファイル・日本語名・サブフォルダが、バイト単位で一致して返る (#992)', async () => {
  const binary = Uint8Array.from({ length: MiB }, (_, i) => i % 256);
  const inputFiles: RuntimeFile[] = [
    { path: 'data/raw/binary.bin', bytes: binary },
    { path: 'empty.txt', bytes: new Uint8Array() },
    text('日本語/データ.txt', 'こんにちは\r\n'),
  ];

  const ran = await runMain(
    [
      copy('data/raw/binary.bin', 'output/binary.bin'),
      copy('empty.txt', 'output/empty.txt'),
      'if (mkdir("output/結果", 0777) || mkdir("output/結果/sub", 0777) || mkdir("output/empty-folder", 0777)) return 80;',
      copy('日本語/データ.txt', 'output/結果/sub/出力.txt'),
      'return 0;',
    ].join('\n'),
    { inputFiles }
  );

  expect(ran.result, ran.io.stderr).toMatchObject({ exitCode: 0, outputIssues: [] });
  const files = new Map((ran.result.outputFiles ?? []).map((f) => [f.path, f.bytes]));
  expect([...files.keys()]).toEqual(['output/binary.bin', 'output/empty.txt', 'output/結果/sub/出力.txt']);
  expect(Buffer.compare(files.get('output/binary.bin')!, binary)).toBe(0);
  expect(files.get('output/empty.txt')).toHaveLength(0);
  expect(new TextDecoder().decode(files.get('output/結果/sub/出力.txt'))).toBe('こんにちは\r\n');
});

const WRITE_PARTIAL = 'FILE *f = fopen("output/partial.txt", "w"); fputs("partial", f); fclose(f);';

test('c: @nightly 0 以外で終わっても、実行時エラーで落ちても、書き終えたファイルが返る (#992)', async () => {
  const exited = await runMain(`${WRITE_PARTIAL} return 7;`, { inputFiles: [] });
  expect(exited.result).toMatchObject({ success: false, exitCode: 7, outputIssues: [] });
  expect(outputTexts(exited)).toEqual({ 'output/partial.txt': 'partial' });

  const crashed = await runMain(`${WRITE_PARTIAL} volatile int zero = 0; return 1 / zero;`, { inputFiles: [] });
  expect(crashed.result).toMatchObject({ success: false, exitCode: 1, outputIssues: [] });
  expect(crashed.io.stderr).toContain('Runtime Error');
  expect(outputTexts(crashed)).toEqual({ 'output/partial.txt': 'partial' });
});

test('c: @nightly 前の実行の生成物と、入力へ加えた変更は、次の実行に残らない (#992)', async () => {
  const inputFiles = [text('input.txt', '10\n')];
  const first = await runMain(
    `FILE *f = fopen("input.txt", "a"); fputs("999\\n", f); fclose(f);
     f = fopen("extra.txt", "w"); fputs("x", f); fclose(f);
     ${copy('input.txt', 'output/first.txt')} return 0;`,
    { inputFiles }
  );
  expect(outputTexts(first)).toEqual({ 'output/first.txt': '10\n999\n' });

  const second = await runMain(`${copy('input.txt', 'output/second.txt')} return fopen("extra.txt", "r") ? 5 : 0;`, {
    inputFiles,
  });

  expect(second.result.exitCode).toBe(0);
  expect(outputTexts(second)).toEqual({ 'output/second.txt': '10\n' });
});

test('c: @nightly symlink は作れるが、その先 (output/ の外のソースやフォルダ) は返さない (#992)', async () => {
  const ran = await runMain(
    `FILE *f = fopen("output/ok.txt", "w"); fputs("ok", f); fclose(f);
     printf("%d%d%d", symlink("../main.c", "output/relative"), symlink("/workspace/main.c", "output/absolute"),
            symlink("/workspace", "output/folder"));
     f = fopen("output/relative", "r");
     printf(" %s", f && fgets(buf, sizeof buf, f) ? "followed" : "broken");
     return 0;`,
    { inputFiles: [] }
  );

  // プログラムからは本物の symlink として働いている (作れない SDK に変わったら、この検査の意味が無くなるので赤くする)
  expect(ran.io.stdout).toBe('000 followed');
  expect(outputTexts(ran)).toEqual({ 'output/ok.txt': 'ok' });
  expect(ran.result.outputIssues).toEqual(
    ['absolute', 'folder', 'relative'].map((name) => ({ code: 'unreadable', path: `output/${name}` }))
  );
});

for (const [what, replace] of [
  ['消された', 'rmdir("moved");'],
  ['ファイルに置き換えられた', 'FILE *f = fopen("output", "w"); fputs("x", f); fclose(f);'],
  ['外のフォルダへの symlink に置き換えられた', 'symlink("/workspace", "output");'],
] as const) {
  test(`c: @nightly output/ が${what}ら、終了コードを変えずに理由を返す (#992)`, async () => {
    const ran = await runMain(`if (rename("output", "moved")) return 9; ${replace} return 0;`, { inputFiles: [] });

    expect(ran.result, ran.io.stderr).toMatchObject({ success: true, exitCode: 0 });
    expect(ran.result.outputFiles).toEqual([]);
    expect(ran.result.outputIssues).toEqual([{ code: 'output-dir-unavailable' }]);
  });
}

test('c: @nightly 上限いっぱいの入力が往復し、上限を超えた生成物は読まずに理由を返す (#992)', async () => {
  const half = new Uint8Array(16 * MiB).fill(7);
  const full = await runMain(`${copy('a', 'output/a')} ${copy('b', 'output/b')} return 0;`, {
    inputFiles: [
      { path: 'a', bytes: half },
      { path: 'b', bytes: half },
    ],
  });
  expect(full.result).toMatchObject({ exitCode: 0, outputIssues: [] });
  expect((full.result.outputFiles ?? []).map((f) => Buffer.compare(f.bytes, half))).toEqual([0, 0]);

  const over = await runMain(
    `FILE *f = fopen("output/big", "wb");
     for (int i = 0; i < 256; i++) fwrite(buf, 1, sizeof buf, f);
     fputc(1, f); fclose(f); return 0;`,
    { inputFiles: [] }
  );
  expect(over.result).toMatchObject({
    exitCode: 0,
    outputFiles: [],
    outputIssues: [{ code: 'file-too-large', path: 'output/big' }],
  });
});

test('c: @nightly 入力ファイルを渡さない実行は、output/ を作らず、結果に生成物の欄も無い (#992)', async () => {
  const ran = await runMain('printf("%s %d", getcwd(buf, sizeof buf), access("output", F_OK)); return 0;', {});

  // 入力を渡した run で明示する作業ディレクトリは、従来の既定と同じ
  expect(ran.io.stdout).toBe('/workspace -1');
  expect(Object.keys(ran.result).sort()).toEqual(['exitCode', 'stderr', 'stdout', 'success']);
});
