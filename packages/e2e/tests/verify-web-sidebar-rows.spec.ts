import { mkdtempSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * 検証 Web の一括の読み込み (ZIP・フォルダ・フォルダ内の ZIP。#1079) と、選択ダイアログで一度に選んだ複数の
 * ファイル (#1089) で、ファイル行を 1 回ずつだけ作る。
 *
 * 旧実装はファイルを 1 件足すたびにサイドバーの一覧全体を作り直していたので、200 ファイルの ZIP で行を延べ
 * 20,100 行作っていた。いまは読み込みの間の描き直しを溜めて終わりに 1 回描く。行の作り直しは Issue の計測と同じく
 * `#file-list` の childList を MutationObserver で数え、最終の行 (状態契約の `data-filename` / `data-status`) と
 * 突き合わせる。時間は測らない (前後の時間は PR に手で記録した)。
 *
 * 中身は平文だけ (proof を入れない) なので検証は走らず、行の状態の付け直し (検証の完了) による描き直しも混ざらない。
 * editor の export を要さない。フォルダは `showDirectoryPicker` だけを OPFS のハンドルに差し替える (`openFolder`)。
 *
 * 見る入口は 3 つ: `#file-input` で入れた 200 ファイルの ZIP、`#file-input` で一度に選んだ単体のファイル 200 件、
 * 「フォルダを開く」で開いた ZIP 入りのフォルダ (ZIP と同名の実フォルダが並ぶ)。いずれも `#file-list` の childList に
 * 足されたファイル行の数 (MutationObserver) が最終の行数と同じ (1 件ずつ描き直すと 200 ファイルで 20,100 行)。
 */

/** Issue の再現と同じ形の中身: `code0.ts` 〜 `code{n-1}.ts` (各 `let a = 1;`) */
function codeEntries(count: number, prefix = ''): Record<string, string> {
  return Object.fromEntries(Array.from({ length: count }, (_, i) => [`${prefix}code${i}.ts`, 'let a = 1;']));
}

/** `entries` を詰めた ZIP を一時ディレクトリに書き、そのパスを返す */
async function writeZip(name: string, entries: Record<string, string>): Promise<string> {
  const zip = new JSZip();
  for (const [path, content] of Object.entries(entries)) zip.file(path, content);
  const path = join(mkdtempSync(join(tmpdir(), 'tc-e2e-rows-')), name);
  await writeFile(path, await zip.generateAsync({ type: 'nodebuffer' }));
  return path;
}

/** `entries` をそれぞれ単体のファイルとして 1 つの一時ディレクトリに書き、パスを名前の順で返す */
async function writeFiles(entries: Record<string, string>): Promise<string[]> {
  const dir = mkdtempSync(join(tmpdir(), 'tc-e2e-rows-'));
  const names = Object.keys(entries).sort();
  await Promise.all(names.map((name) => writeFile(join(dir, name), entries[name]!)));
  return names.map((name) => join(dir, name));
}

/** 平文のファイルを一時ディレクトリに書き、そのパスを返す */
async function writeText(name: string, content: string): Promise<string> {
  const path = join(mkdtempSync(join(tmpdir(), 'tc-e2e-rows-')), name);
  await writeFile(path, content);
  return path;
}

/** `#file-list` の直下に足されたファイル行を数え始める (読み込みの前に呼ぶ) */
async function startCountingRows(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __tcRowsAdded: number };
    w.__tcRowsAdded = 0;
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.classList.contains('file-item')) w.__tcRowsAdded++;
        }
      }
    }).observe(document.getElementById('file-list')!, { childList: true });
  });
}

async function rowsAdded(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __tcRowsAdded: number }).__tcRowsAdded);
}

test.describe('verify Web sidebar rows on bulk loads (#1079, #1089)', () => {
  test('a ZIP of 200 files from the file input creates each of its 200 rows once', async ({ page }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    const zip = await writeZip('codes.zip', codeEntries(200));
    await startCountingRows(page);

    await web.addFiles([zip]);
    const rows = await web.waitSettled(200);

    expect(rows.map((r) => r.filename).sort()).toEqual(Object.keys(codeEntries(200)).sort());
    expect(rows.every((r) => r.status === 'success')).toBe(true);
    // 1 件ずつ描き直すと 1 + 2 + … + 200 = 20,100 行
    expect(await rowsAdded(page)).toBe(200);
  });

  test('200 files chosen at once in the file input create each of their 200 rows once', async ({ page }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    // 検証の走らない通常の JSON (proof の名前でも proof 構造でもない) にして、検証の完了による描き直しを混ぜない
    const entries = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`data${i}.json`, `{"n":${i}}`]));
    const paths = await writeFiles(entries);
    await startCountingRows(page);

    await web.addFiles(paths);
    const rows = await web.waitSettled(200);

    expect(rows.map((r) => r.filename).sort()).toEqual(Object.keys(entries).sort());
    expect(rows.every((r) => r.status === 'success')).toBe(true);
    // 1 件ずつ描き直すと 1 + 2 + … + 200 = 20,100 行
    expect(await rowsAdded(page)).toBe(200);
  });

  test('opening a folder with a ZIP beside a same-named folder creates each row once', async ({ page }) => {
    const web = new VerifyWebApp(page);
    await web.open('fast');
    const zip = await writeZip('sub.zip', { ...codeEntries(40), 'src/inner.txt': 'inner' });
    const real = await writeText('real.txt', 'real folder');
    const files = Object.keys(codeEntries(40));
    const code = await writeText('code.ts', 'let a = 1;');
    await startCountingRows(page);

    await web.openFolder('class', [
      ...files.map((path) => ({ path, from: code })),
      { path: 'sub/real.txt', from: real },
      { path: 'sub.zip', from: zip },
    ]);
    // ルートの 40 行・実フォルダ sub/ の 1 行・ZIP の 41 行 (src/ も展開して入る)
    const rows = await web.waitSettled(82);

    expect(rows).toHaveLength(82);
    expect(rows.filter((r) => r.filename === 'real.txt' || r.filename === 'inner.txt')).toHaveLength(2);
    expect(await rowsAdded(page)).toBe(rows.length);
  });
});
