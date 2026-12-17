import { test, expect } from '@playwright/test';
import { compareProofVerdicts } from '../scripts/proof-verdicts.mjs';
import { EditorApp, listProofEntries } from './helpers/app.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * シナリオ9: 複数タブで打鍵 → 全タブ ZIP export → verify-cli が ZIP 内の
 * 全 proof を検証。マルチタブのエクスポート結線と CLI の ZIP 一括検証を担保する。
 *
 * 「全 proof」は ZIP 内の proof のパスと `--result-json` の filename を多重集合で突き合わせて確かめる (#1076)。
 * `allPassed` は返った判定しか見ないので、CLI が 1 件しか判定しなくても、同じ proof の判定を重ねても通ってしまう。
 */
test('casual: 複数タブを ZIP export → CLI が全 proof を検証', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();

  await app.typeCode('let first = 1;\n');
  await app.addTab();
  await app.typeCode('let second = 2;\n');

  const zipPath = await app.exportAllTabs();

  // ZIP に 2 つの proof が入っている。
  const entries = await listProofEntries(zipPath);
  expect(entries.length).toBe(2);

  // CLI は ZIP を直接受け取り、全 proof を検証して exit 0。
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  const output = result.stdout + result.stderr;
  expect(result.passed, output).toBe(true);
  // ZIP 内の各 proof にちょうど 1 つずつ判定が返り、どれも有効 (欠落・重複・ZIP に無い名前・無効の判定が無い)。
  expect(
    compareProofVerdicts(entries, result.results),
    `every proof in the ZIP gets exactly one passing verdict\n${output}`
  ).toEqual({ missing: [], unexpected: [], failed: [] });
});
