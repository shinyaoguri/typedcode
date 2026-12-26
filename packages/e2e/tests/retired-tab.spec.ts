import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { EditorApp, NEUTRAL_PATH } from './helpers/app.js';
import { markStoredTabsAsRetired } from './helpers/retiredTab.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * 読むのをやめた `typing-proof@1` のタブが保存に残っていても、書いたコードを失わない (#1403)。
 *
 * beta でだけ使った仕様で、editor は続きを書けず、検証器も「対応していない版」とする。再開すると、そのタブは新しい記録
 * (typing-proof@2) で空から始まり、書いてあったコードは #413 と同じ通知 (`unproven-content`) に `data-reason="retired-spec"` で
 * 出て、ダウンロードできる。続きを書いて export した proof は verify-cli を通る。もう一度開いても、同じ通知は出ない。
 *
 * 保存に残ったタブは、閉じた後に session DB の行を書き換えて作る (`helpers/retiredTab.ts`)。sessionStorage と閉じたタブからの
 * 復元は `TabManager.restorePaths.test.ts` が見る。
 */

const WRITTEN = 'int a = 1;\nint b = 2;\n';

const unprovenDialog = (page: Page) => page.locator('[data-dialog="unproven-content"]');

test('保存に残った typing-proof@1 のタブを開くと、コードを取り出せる通知を出し、新しい記録で始めて export が検証を通る', async ({
  page,
  context,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode(WRITTEN);
  await app.waitForSynced();
  const written = (await app.snapshot()).tabs[0]!;
  expect(written.content).toContain('int b = 2;');
  await page.close();

  const neutral = await context.newPage();
  await neutral.goto(NEUTRAL_PATH);
  await markStoredTabsAsRetired(neutral);
  await neutral.close();

  const resumed = await context.newPage();
  const app2 = new EditorApp(resumed);
  await resumed.goto('/casual');
  await resumed.locator('#session-resume-btn').click({ timeout: 15_000 });
  await app2.waitReady();

  const [tab] = (await app2.snapshot()).tabs;
  expect(tab).toMatchObject({ id: written.id, filename: written.filename, proofSpec: 'typing-proof@2', content: '' });
  const row = unprovenDialog(resumed).locator('.unproven-item');
  await expect(row).toHaveCount(1);
  await expect(row).toHaveAttribute('data-reason', 'retired-spec');
  await expect(row).toHaveAttribute('data-tab-id', written.id);
  await expect(row).toHaveAttribute('data-original-length', String(written.content.length));
  await expect(unprovenDialog(resumed).locator('.unproven-message')).toHaveAttribute('data-reason', 'retired-spec');

  const [download] = await Promise.all([
    resumed.waitForEvent('download'),
    row.locator('[data-action="download"]').click(),
  ]);
  expect(readFileSync(await download.path(), 'utf-8'), 'the downloaded code is what was written').toBe(written.content);

  await unprovenDialog(resumed).locator('.modal-footer .modal-btn-primary').click();
  await expect(unprovenDialog(resumed)).toHaveCount(0);
  await app2.typeCode('int c = 3;\n');
  await app2.waitForSynced();
  const zipPath = await app2.exportAllTabs();
  const { passed, stdout, stderr, verdicts } = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(passed, stdout + stderr).toBe(true);
  expect(verdicts.map((v) => [v.spec, v.valid])).toEqual([['typing-proof@2', true]]);

  await app2.reloadAndResume();
  expect((await app2.snapshot()).tabs[0]!.content).toContain('int c = 3;');
  expect(await app2.openDialogs()).not.toContain('unproven-content');
});
