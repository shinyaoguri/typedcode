import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { EXPLORER, openExplorer } from './explorer.js';
import { saveDownload } from './scenario.js';

/**
 * 実行で使うファイル (#705) の操作。エクスプローラー (`#explorer`。#1395) の、入力ファイル・配られた教材・生成物の行を使う。
 * 状態は状態契約 (行の `data-explorer-item` / `data-path` / `data-problem-id` / `data-owner-tab-id` と、理由の `data-reason`)
 * で読み、翻訳テキストに依存しない。
 *
 * 操作は入力を入れ替える・数を待つ・一覧と理由を読む・生成物をダウンロードして中身を返す。授業では、アクティブなタブの問題の
 * 教材と、アクティブなタブの生成物だけを数える・読む。
 * `run-files.spec.ts`・`code-execution-c-run-files.spec.ts`・`production-build.spec.ts`・`shots.spec.ts`・
 * `helpers/uiTour.ts` が使う。
 */

/** ファイル選択に渡すもの: ページに渡す中身か、実在するファイルのパス */
export type PickedFile = string | { name: string; bytes: Uint8Array };

export const textFile = (name: string, content: string): PickedFile => ({
  name,
  bytes: new TextEncoder().encode(content),
});

export const openRunFiles = openExplorer;

export async function closeRunFiles(page: Page): Promise<void> {
  await page.locator(`${EXPLORER} [data-action="close"]`).click();
  await expect(page.locator(EXPLORER)).toBeHidden();
}

/** 入力 (自由利用の入力ファイル / 授業の教材) か生成物の行。授業ではアクティブなタブの分だけ */
async function rowSelector(page: Page, list: 'inputs' | 'outputs'): Promise<string> {
  const active = page.locator(`${EXPLORER} [data-explorer-item="source"][aria-selected="true"]`);
  const { problemId, tabId } = await active.evaluate((row) => ({ ...(row as HTMLElement).dataset }));
  if (problemId === undefined) return `${EXPLORER} [data-explorer-item="${list === 'inputs' ? 'input' : 'output'}"]`;
  return list === 'inputs'
    ? `${EXPLORER} [data-explorer-item="material"][data-problem-id="${problemId}"]`
    : `${EXPLORER} [data-explorer-item="output"][data-owner-tab-id="${tabId}"]`;
}

/** 入力ファイルと、実行が書いたファイルを 1 つ、一覧から外す (自由利用)。パネルは開いておく */
export async function removeRunFile(page: Page, path: string): Promise<void> {
  const row = page.locator(`${EXPLORER} [data-explorer-item][data-path="${path}"]`);
  await row.locator('[data-action="remove"]').click();
  await expect(row).toHaveCount(0);
}

/** ファイルを選ぶ (追加されたか断られたかは呼び出し側が見る) */
export async function pickRunFiles(page: Page, files: readonly PickedFile[]): Promise<void> {
  const picker = page.locator(`${EXPLORER} [data-role="picker"]`);
  const paths = files.filter((file) => typeof file === 'string');
  if (paths.length === files.length) return picker.setInputFiles(paths);
  return picker.setInputFiles(
    files.map((file) => {
      if (typeof file === 'string') throw new Error('mixing paths and payloads is not supported');
      return { name: file.name, mimeType: 'application/octet-stream', buffer: Buffer.from(file.bytes) };
    })
  );
}

/** 入力ファイルを入れ替える (前の入力も、前の実行が書いたファイルも外す)。終わったらパネルを閉じる */
export async function setRunFiles(page: Page, files: readonly PickedFile[]): Promise<void> {
  await openRunFiles(page);
  const removes = page.locator(`${EXPLORER} [data-action="remove"]`);
  while ((await removes.count()) > 0) await removes.first().click();
  if (files.length > 0) await pickRunFiles(page, files);
  await expectRunFileCounts(page, { inputs: files.length, outputs: 0 });
  await closeRunFiles(page);
}

/** 入力と生成物の数が揃うまで待つ (パネルを閉じていても読める) */
export async function expectRunFileCounts(page: Page, counts: { inputs?: number; outputs?: number }): Promise<void> {
  for (const list of ['inputs', 'outputs'] as const) {
    if (counts[list] === undefined) continue;
    await expect.poll(async () => (await runFilePaths(page, list)).length, list).toBe(counts[list]);
  }
}

/** 一覧のパス (上から順) */
export async function runFilePaths(page: Page, list: 'inputs' | 'outputs'): Promise<(string | undefined)[]> {
  return page
    .locator(await rowSelector(page, list))
    .evaluateAll((rows) => (rows as HTMLElement[]).map((row) => row.dataset.path));
}

/** 追加を断った理由 (`error`)・回収できなかった理由 (`output-issues`)・次の実行に渡せない理由 (`not-carried`) */
export function runFileIssues(
  page: Page,
  region: 'error' | 'output-issues' | 'not-carried'
): Promise<{ reason: string | undefined; path: string | undefined }[]> {
  return page
    .locator(`${EXPLORER} [data-role="${region}"] li`)
    .evaluateAll((rows) =>
      (rows as HTMLElement[]).map((row) => ({ reason: row.dataset.reason, path: row.dataset.path }))
    );
}

/** 入力 (授業の教材) か生成物を 1 つダウンロードし、保存された名前と中身を返す。パネルは開いておく */
export async function downloadRunFile(page: Page, path: string): Promise<{ name: string; bytes: Buffer }> {
  const list = (await runFilePaths(page, 'outputs')).includes(path) ? 'outputs' : 'inputs';
  const downloading = page.waitForEvent('download');
  await page.locator(`${await rowSelector(page, list)}[data-path="${path}"] [data-action="download"]`).click();
  const download = await downloading;
  return { name: download.suggestedFilename(), bytes: await readFile(await saveDownload(download)) };
}

/** 生成物を全部ダウンロードする (パス → 中身の文字列)。終わったらパネルを閉じる */
export async function readRunOutputs(page: Page): Promise<Record<string, string>> {
  await openRunFiles(page);
  const outputs: Record<string, string> = {};
  for (const path of await runFilePaths(page, 'outputs')) {
    outputs[path!] = (await downloadRunFile(page, path!)).bytes.toString('utf8');
  }
  await closeRunFiles(page);
  return outputs;
}
