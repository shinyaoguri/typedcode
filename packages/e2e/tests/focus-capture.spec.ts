import { basename } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import {
  EditorApp,
  listProofEntries,
  listZipEntries,
  readProofEvents,
  readZipEntryText,
  type ProofEvent,
} from './helpers/app.js';
import { captureDisplayStreams, displayStreamCount, endLastScreenShare } from './helpers/faults.js';
import { expectAcceptedWith, expectPassesWithoutFlags } from './helpers/strictPolicy.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * 離脱・復帰の撮影 (#724): 5 秒より短い往復でも、離脱の直後と復帰時に撮影を要求して記録が残る。
 *
 * 撮影の契機・上限・合流・世代の細かい場合分けは editor の `ScreenCaptureService.focus.test.ts` が固定している。
 * ここで確かめるのは実ブラウザの round-trip:
 * - 5 秒未満の往復で `focusLost` / `focusRegained` が残り、verify-cli の監視の要件を通る。連打は 1 枚に畳まれる
 * - 画像とチェーンの記録が 1 対 1 で対になり (片方だけが残らない)、verify-cli の `--require-screenshots` を通る
 * - 離脱と撮影の数値が verify-cli と検証 Web で一致する
 * - 共有の停止・フレームの未更新・ページの凍結・撮影の失敗 (`toBlob` を失敗させる) があっても、対が崩れず、編集と export が続く
 *   (離脱中に共有を止めると、その後の撮影は無い)
 * - typing-proof@2 のタブでは、失敗した撮影が理由つきで残り、次の撮影は続く (#1143)
 *
 * headless では本物の blur / focus が出ないので window に投げる (idle.spec.ts と同じ)。
 */

async function leave(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
}

async function comeBack(page: Page): Promise<void> {
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

async function roundTrip(page: Page, awayMs: number): Promise<void> {
  await leave(page);
  await page.waitForTimeout(awayMs);
  await comeBack(page);
}

async function shareAndType(page: Page, entry = '/casual'): Promise<EditorApp> {
  await captureDisplayStreams(page);
  const app = new EditorApp(page);
  await page.goto(entry);
  await app.waitReady();
  await app.enableScreenShare();
  await expect.poll(() => displayStreamCount(page)).toBe(1);
  await app.typeCode('int f = 1;\n');
  await app.waitForSynced();
  return app;
}

type CaptureEvent = ProofEvent & { data: { imageHash: string; captureType: string } };

function capturesOf(events: ProofEvent[]): CaptureEvent[] {
  return events.filter((e): e is CaptureEvent => e.type === 'screenshotCapture');
}

/** ZIP の画像・manifest の entry・チェーンの記録が 1 対 1 で対になっていることを確かめ、チェーンの記録を返す */
async function expectPairedCaptures(zipPath: string): Promise<CaptureEvent[]> {
  const captures = capturesOf(await readProofEvents(zipPath));
  const manifest = JSON.parse(await readZipEntryText(zipPath, 'screenshots/manifest.json')) as {
    screenshots: Array<{ filename: string; imageHash: string }>;
  };
  const images = (await listZipEntries(zipPath)).filter((name) => /^screenshots\/.+\.jpg$/.test(name));
  expect(images.sort(), 'every manifest entry has its image').toEqual(
    manifest.screenshots.map((s) => `screenshots/${s.filename}`).sort()
  );
  expect(manifest.screenshots.map((s) => s.imageHash).sort(), 'every image has its chain record').toEqual(
    captures.map((e) => e.data.imageHash).sort()
  );
  return captures;
}

test('5 秒より短い往復でも離脱の直後と復帰時の撮影が記録され、画像と対になって verify-cli を通る', async ({ page }) => {
  const app = await shareAndType(page);

  // 復帰時の 1 枚は、離脱の直後の 1 枚から 2 秒 (最小間隔) 空けて撮られる
  await roundTrip(page, 1_000);
  await page.waitForTimeout(4_500);
  // 最小間隔より速い連打。待ちは溜まらず、最後の復帰までが 1 枚に畳まれる (間隔を実行の遅さに依らせないよう、ページの中で一度に投げる)
  await page.evaluate(() => {
    for (let i = 0; i < 4; i++) {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('focus'));
    }
  });
  await page.waitForTimeout(3_000);
  await app.typeCode('int g = 2;\n');
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  const types = (await expectPairedCaptures(zipPath)).map((e) => e.data.captureType);
  // 定期撮影 (共有開始時と 30 秒ごと) が混ざる位置は実行の速さで変わるので除く
  expect(types.filter((type) => type !== 'periodic')).toEqual([
    'focusLost',
    'focusRegained',
    'focusLost',
    'focusRegained',
  ]);
  expectAcceptedWith(zipPath, ['--require-screenshots', '--require-screen-share']);

  // 離脱と撮影の数値: verify-cli の --result-json と検証 Web の行が同じ値を出す。
  // 連打の 4 回は 1 回ごとには撮れないので、最後の 1 回を除く 3 回が「撮影の記録が付いていない」に数えられる
  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast', '--require-screen-share']);
  const observed = cli.results[0]?.monitoring?.observation;
  expect(observed).toMatchObject({ absences: 5, shortAbsences: 5, absencesWithoutCapture: 3 });
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  const [proofEntry] = await listProofEntries(zipPath);
  await web.readVerdict(basename(proofEntry!));
  expect(await web.monitoringObservation()).toEqual(observed);
});

test('離脱中に共有が止まると撮影の要求も止まり、止まった後の画像が残らない', async ({ page }) => {
  const app = await shareAndType(page);

  await leave(page);
  await page.waitForTimeout(1_000);
  expect(await endLastScreenShare(page)).toBeGreaterThan(0);
  // 離脱中の繰り返し撮影 (5 秒後から) が残っていれば、ここで撮られる
  await page.waitForTimeout(7_000);
  await comeBack(page);
  await page.locator('[data-dialog="screen-capture-lock"] .btn-secondary').click();
  await page.locator('[data-dialog="screen-share-optout-confirm"] [data-action="confirm"]').click();
  await expect.poll(() => app.openDialogs()).toEqual([]);
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  await expectPairedCaptures(zipPath);
  const types = (await readProofEvents(zipPath)).map((e) => e.type);
  expect(types).toContain('screenShareStop');
  expect(types.lastIndexOf('screenshotCapture')).toBeLessThan(types.indexOf('screenShareStop'));
  expectPassesWithoutFlags(zipPath);
});

test('ページが凍結している間の離脱中の撮影は溜まらず、フレームが更新されなくても画像と記録が対のまま', async ({
  page,
}) => {
  const app = await shareAndType(page);
  // 更新されないフレーム: 何枚撮っても同じ画像 (同じハッシュ) になる
  await page.evaluate(() => {
    CanvasRenderingContext2D.prototype.drawImage = () => undefined;
  });
  const cdp = await page.context().newCDPSession(page);

  await leave(page);
  await cdp.send('Page.setWebLifecycleState', { state: 'frozen' });
  await new Promise((resolve) => setTimeout(resolve, 12_000));
  await cdp.send('Page.setWebLifecycleState', { state: 'active' });
  await page.waitForTimeout(500);
  await comeBack(page);
  await page.waitForTimeout(2_500);
  await app.typeCode('int h = 3;\n');
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  const captures = await expectPairedCaptures(zipPath);
  const focusTypes = captures.map((e) => e.data.captureType).filter((type) => type !== 'periodic');
  expect(focusTypes.filter((type) => type === 'focusRegained')).toHaveLength(1);
  // 離脱の直後の 1 枚と、解けたときに遅れて来る繰り返しが多くても 2 枚 (凍結中の分がまとめて撮られない)
  expect(focusTypes.filter((type) => type === 'focusLost').length).toBeLessThanOrEqual(3);
  expect(new Set(captures.slice(-2).map((e) => e.data.imageHash)).size, 'precondition: the frame did not change').toBe(
    1
  );
  expectAcceptedWith(zipPath, ['--require-screenshots']);
});

test('撮影に失敗しても画像だけ・記録だけを残さず、編集と export が続く', async ({ page }) => {
  const app = await shareAndType(page);
  await page.evaluate(() => {
    let calls = 0;
    HTMLCanvasElement.prototype.toBlob = function toBlob(callback: BlobCallback) {
      calls++;
      if (calls % 2 === 0) throw new Error('E2E: encoder failed');
      callback(null);
    };
  });

  await roundTrip(page, 2_500);
  await page.waitForTimeout(500);
  await app.typeCode('int k = 4;\n');
  await app.waitForSynced();
  expect(await app.editorValue()).toContain('int k = 4;');

  const zipPath = await app.exportAllTabs();
  const types = (await expectPairedCaptures(zipPath)).map((e) => e.data.captureType);
  expect(new Set(types), 'only the captures taken before the encoder broke').toEqual(new Set(['periodic']));
  expectAcceptedWith(zipPath, ['--require-screenshots', '--require-screen-share']);
});

test('typing-proof@2 のタブでは、失敗した撮影が理由つきで残り、次の撮影は続いて画像と対になる', async ({ page }) => {
  const app = await shareAndType(page, '/casual?tcProofSpec=typing-proof@2');
  // 離脱の撮影だけ、フレームの描画を失敗させる
  await page.evaluate(() => {
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = () => {
      throw new Error('E2E: no frame');
    };
    window.addEventListener('focus', () => {
      CanvasRenderingContext2D.prototype.drawImage = draw;
    });
  });

  await roundTrip(page, 500);
  await page.waitForTimeout(3_000);
  await app.typeCode('int m = 5;\n');
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  const failed = (await readProofEvents(zipPath)).filter((e) => e.type === 'screenshotFailed').map((e) => e.data);
  expect(failed).toContainEqual({ captureType: 'focusLost', reason: 'frame-unavailable' });
  const types = (await expectPairedCaptures(zipPath)).map((e) => e.data.captureType);
  expect(types, 'the capture after the failed one').toContain('focusRegained');
  expect(types).not.toContain('focusLost');
  expectAcceptedWith(zipPath, ['--require-screenshots', '--require-screen-share']);
});
