import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { saveDownload } from './scenario.js';

/**
 * 実行で使うファイル (#705) のボタン (`#run-files-btn`) とダイアログ (`[data-dialog="run-files"]`) の操作。
 * 状態は状態契約 (`data-run-files-input-count` / `data-run-files-output-count` と、一覧の行の `data-path` / `data-reason`)
 * で読み、翻訳テキストに依存しない。
 *
 * 操作は入力を入れ替える・数を待つ・一覧と理由を読む・生成物をダウンロードして中身を返す。
 * `run-files.spec.ts`・`code-execution-c-run-files.spec.ts`・`production-build.spec.ts`・`shots.spec.ts`・
 * `helpers/uiTour.ts` が使う。
 */

export const RUN_FILES_BUTTON = '#run-files-btn';
export const RUN_FILES_DIALOG = '[data-dialog="run-files"]:not(.hidden)';

/** ファイル選択に渡すもの: ページに渡す中身か、実在するファイルのパス */
export type PickedFile = string | { name: string; bytes: Uint8Array };

export const textFile = (name: string, content: string): PickedFile => ({
  name,
  bytes: new TextEncoder().encode(content),
});

export async function openRunFiles(page: Page): Promise<void> {
  await page.locator(RUN_FILES_BUTTON).click();
  await expect(page.locator(RUN_FILES_DIALOG)).toBeVisible();
}

export async function closeRunFiles(page: Page): Promise<void> {
  await page.locator(`${RUN_FILES_DIALOG} [data-action="close"]`).click();
  await expect(page.locator(RUN_FILES_DIALOG)).toHaveCount(0);
}

/** 開いているダイアログでファイルを選ぶ (追加されたか断られたかは呼び出し側が見る) */
export async function pickRunFiles(page: Page, files: readonly PickedFile[]): Promise<void> {
  const picker = page.locator(`${RUN_FILES_DIALOG} input[type="file"]`);
  const paths = files.filter((file) => typeof file === 'string');
  if (paths.length === files.length) return picker.setInputFiles(paths);
  return picker.setInputFiles(
    files.map((file) => {
      if (typeof file === 'string') throw new Error('mixing paths and payloads is not supported');
      return { name: file.name, mimeType: 'application/octet-stream', buffer: Buffer.from(file.bytes) };
    })
  );
}

/** ダイアログを開いて入力ファイルを入れ替える (前の一覧は外す) */
export async function setRunFiles(page: Page, files: readonly PickedFile[]): Promise<void> {
  await openRunFiles(page);
  const removes = page.locator(`${RUN_FILES_DIALOG} [data-action="remove"]`);
  while ((await removes.count()) > 0) await removes.first().click();
  if (files.length > 0) await pickRunFiles(page, files);
  await expectRunFileCounts(page, { inputs: files.length });
  await closeRunFiles(page);
}

/** ボタンの数 (`data-run-files-*-count`) が揃うまで待つ */
export async function expectRunFileCounts(page: Page, counts: { inputs?: number; outputs?: number }): Promise<void> {
  const button = page.locator(RUN_FILES_BUTTON);
  if (counts.inputs !== undefined) {
    await expect(button).toHaveAttribute('data-run-files-input-count', String(counts.inputs));
  }
  if (counts.outputs !== undefined) {
    await expect(button).toHaveAttribute('data-run-files-output-count', String(counts.outputs));
  }
}

/** 開いているダイアログの一覧のパス (上から順) */
export function runFilePaths(page: Page, list: 'inputs' | 'outputs'): Promise<(string | undefined)[]> {
  return page
    .locator(`${RUN_FILES_DIALOG} [data-role="${list}"] li`)
    .evaluateAll((rows) => (rows as HTMLElement[]).map((row) => row.dataset.path));
}

/** 開いているダイアログの、追加を断った理由 (`error`) か回収できなかった理由 (`output-issues`) */
export function runFileIssues(
  page: Page,
  region: 'error' | 'output-issues'
): Promise<{ reason: string | undefined; path: string | undefined }[]> {
  return page
    .locator(`${RUN_FILES_DIALOG} [data-role="${region}"] li`)
    .evaluateAll((rows) =>
      (rows as HTMLElement[]).map((row) => ({ reason: row.dataset.reason, path: row.dataset.path }))
    );
}

/** 開いているダイアログの生成物を 1 つダウンロードし、保存された名前と中身を返す */
export async function downloadRunFile(page: Page, path: string): Promise<{ name: string; bytes: Buffer }> {
  const downloading = page.waitForEvent('download');
  await page.locator(`${RUN_FILES_DIALOG} li[data-path="${path}"] [data-action="download"]`).click();
  const download = await downloading;
  return { name: download.suggestedFilename(), bytes: await readFile(await saveDownload(download)) };
}

/** ダイアログを開いて生成物を全部ダウンロードする (パス → 中身の文字列) */
export async function readRunOutputs(page: Page): Promise<Record<string, string>> {
  await openRunFiles(page);
  const outputs: Record<string, string> = {};
  for (const path of await runFilePaths(page, 'outputs')) {
    outputs[path!] = (await downloadRunFile(page, path!)).bytes.toString('utf8');
  }
  await closeRunFiles(page);
  return outputs;
}
