import { test, expect } from '@playwright/test';
import { EditorApp, listZipEntries, readProofEvents, writeZipVariant } from './helpers/app.js';
import { expectAcceptedWith, expectPassesWithoutFlags, expectRejectedByPolicy } from './helpers/strictPolicy.js';

/**
 * 監視証拠の要件 (#722 / ADR-0061): `--require-screenshots` / `--require-screen-share` が、editor で作った実 proof に
 * 対して受理ポリシーとして効く。判定は shared の `evaluateMonitoringPolicy` で、帰属や空白の細かい場合分けは
 * shared の `monitoringEvidence.test.ts` と verify-cli の `cliMonitoringPolicy.test.ts` が固定している。
 *
 * ここで確かめるのは round-trip:
 * - 画面共有を断っても (optOut) 編集・保存・export は続き、フラグ無しの検証は従来どおり pass する
 *   (要件未達で提出物を拒まない。#300 / ADR-0043)
 * - フラグを立てたときだけ exit 1 になり、落ちた層は整合性ではなく受理ポリシー (`failedCheck: policy`)
 * - 共有して撮影した proof は要件を満たし、ZIP から `screenshots/` を剥ぎ取ると `screenshots-missing` で落ちる
 */

test('画面共有を断った proof は export でき、フラグ無しは pass、監視の要件を立てたときだけ受理ポリシーの違反で exit 1', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openModeFresh('class', { screenShare: 'optOut', waitReady: false });
  await page.locator('#welcome-new-file').click();
  await app.waitReady();
  await app.typeCode('int m = 1;\n');
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();

  const events = await readProofEvents(zipPath);
  expect(
    events.some((e) => e.type === 'screenShareOptOut'),
    'precondition: the opt-out is recorded'
  ).toBe(true);
  expect(
    events.some((e) => e.type === 'screenshotCapture'),
    'precondition: nothing was captured'
  ).toBe(false);

  expectPassesWithoutFlags(zipPath);
  expectRejectedByPolicy(zipPath, ['--require-screen-share'], ['screen-share-opted-out']);
  expectRejectedByPolicy(
    zipPath,
    ['--require-screenshots', '--require-screen-share'],
    ['screenshots-not-recorded', 'screen-share-opted-out']
  );
});

test('共有して撮影した proof は監視の要件を満たし、screenshots/ を剥ぎ取ると screenshots-missing で exit 1', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.enableScreenShare();
  await app.typeCode('int s = 1;\n');
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  expect(
    (await listZipEntries(zipPath)).some((n) => n.startsWith('screenshots/')),
    'precondition: the export carries screenshots'
  ).toBe(true);

  expectAcceptedWith(zipPath, ['--require-screenshots', '--require-screen-share']);

  // 再現 B: 撮影イベントはチェーンに残したまま、ZIP から screenshots/ (manifest と画像) を除く
  const stripped = await writeZipVariant(zipPath, { dropEntry: (name) => name.startsWith('screenshots/') });
  expectPassesWithoutFlags(stripped);
  expectRejectedByPolicy(stripped, ['--require-screenshots'], ['screenshots-missing']);
  expectAcceptedWith(stripped, ['--require-screen-share']);
});
