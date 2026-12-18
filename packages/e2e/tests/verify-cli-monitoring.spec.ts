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
 *
 * 画面共有を断った proof は、フラグ無しは pass、`--require-screen-share` / `--require-screenshots` を立てたときだけ
 * `failedCheck: policy` で exit 1 (`screen-share-opted-out` / `screenshots-not-recorded`)。共有して撮影した proof は
 * 両フラグで pass する。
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

test('class の起動時に画面共有を始めた proof は screenShareStart を持ち、--require-screen-share で exit 0 (#978)', async ({
  page,
}) => {
  // class / exam は起動時の選択ダイアログで共有を始め、その後でタブを作る。開始は記録先の callback より前に起きるので、
  // Phase 5.5 で記録し、後から作ったタブへ流し直す。載らないと #722 の要件が正直な提出を落とす
  const app = new EditorApp(page);
  await app.openModeFresh('class', { screenShare: 'share', waitReady: false });
  await page.locator('#welcome-new-file').click();
  await app.waitReady();
  await app.typeCode('int c = 1;\n');
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();

  const events = await readProofEvents(zipPath);
  expect(events.filter((e) => e.type === 'screenShareStart').length, 'the boot-time share start is replayed').toBe(1);
  expect(
    events.some((e) => e.type === 'screenShareOptOut'),
    'no opt-out for a shared session'
  ).toBe(false);

  expectAcceptedWith(zipPath, ['--require-screen-share']);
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
