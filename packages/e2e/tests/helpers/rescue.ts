import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { isProofExportFilename } from '@typedcode/shared';
import { type EditorApp, listZipEntries, readZipEntryText } from './app.js';

/** 救出 (#544 / ADR-0042) の操作と、救出 ZIP の中身の確かめ。 */

interface RescueManifest {
  schema: string;
  notAProof: boolean;
  mode: string;
  tabs: { id: string; source: string | null; error: string | null }[];
}

/** 救出ボタンを押してダウンロードを保存し、そのパスを返す */
export function rescue(page: Page, route: 'settingsMenu' | 'problemPanel'): Promise<string> {
  return saveRescue(page, async () => {
    if (route === 'settingsMenu') {
      await page.locator('#settings-btn').click();
      await page.locator('#rescue-download-btn').click();
    } else {
      await page.locator('#problem-rescue-btn').click();
    }
  });
}

/** `press` で始まる救出のダウンロードを保存し、そのパスを返す */
export async function saveRescue(page: Page, press: () => Promise<void>): Promise<string> {
  const download = page.waitForEvent('download', { timeout: 30_000 });
  await press();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^RESCUE_TC\d{10}\.zip$/);
  const dest = join(mkdtempSync(join(tmpdir(), 'tc-e2e-rescue-')), file.suggestedFilename());
  await file.saveAs(dest);
  return dest;
}

/** 救出 ZIP が証明を含まず、`src/` がエディタの各ファイル (タブを閉じたものも。#1311) の内容と一致することを確かめる */
export async function expectRescueMatchesEditor(app: EditorApp, zipPath: string, mode: string): Promise<void> {
  const entries = await listZipEntries(zipPath);
  // 番号付きの名前 (同名のタブの `_proof_<N>.json`) も proof として拒む (#1108)
  expect(entries.filter(isProofExportFilename)).toEqual([]);

  const manifest = JSON.parse(await readZipEntryText(zipPath, 'rescue-manifest.json')) as RescueManifest;
  expect(manifest).toMatchObject({ schema: 'typedcode-rescue/2', notAProof: true, mode });

  const snapshot = await app.snapshot();
  expect(manifest.tabs.map((t) => t.id)).toEqual(snapshot.tabs.map((t) => t.id));
  for (const tab of snapshot.tabs) {
    const rescued = manifest.tabs.find((t) => t.id === tab.id);
    expect(rescued?.error ?? null, `tab ${tab.filename} was read without errors`).toBeNull();
    expect(rescued?.source, `tab ${tab.filename} has a source in the rescue ZIP`).toMatch(/^src\//);
    expect(await readZipEntryText(zipPath, rescued!.source!), `src of ${tab.filename}`).toBe(tab.content);
  }
}
