import { test, expect } from '@playwright/test';
import { EditorApp, readProofEvents, listZipEntries } from './helpers/app.js';
import { allPassed, runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * 画面共有: casual のバナーから画面共有を有効化すると getDisplayMedia で本物の
 * MediaStream を取得し、screenShareStart と初期キャプチャ (screenshotCapture) が
 * チェーンに記録され、export ZIP に screenshots/ が含まれ、検証が pass する。
 *
 * headless では fake-media フラグ (playwright.config) で getDisplayMedia が monitor の
 * fake ストリームを返すため、ピッカー UI 無しでキャプチャ経路を end-to-end 検証できる。
 */
test('画面共有を有効化すると screenShareStart とスクショがチェーンに記録される', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();

  await app.enableScreenShare();
  await app.typeCode('int s = 1;\n');
  // 画面共有開始時の初期キャプチャがチェーンと IndexedDB に載るのを待つ。
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  const events = await readProofEvents(zipPath);

  // 画面共有開始とスクショキャプチャが記録されている。
  expect(
    events.some((e) => e.type === 'screenShareStart'),
    'screenShareStart recorded'
  ).toBe(true);
  expect(events.filter((e) => e.type === 'screenshotCapture').length, 'screenshotCapture recorded').toBeGreaterThan(0);

  // export ZIP に screenshots/ が含まれる (実画像が同梱される)。
  const entries = await listZipEntries(zipPath);
  expect(
    entries.some((n) => /screenshots?\//i.test(n)),
    'zip should contain screenshots/'
  ).toBe(true);

  // チェーンは valid。
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(allPassed(result.results)).toBe(true);
});

/**
 * WebKit (macOS の Safe Exam Browser) は、押した操作からタイマーや IndexedDB の待ちを挟んだ getDisplayMedia を
 * 拒否する (#1588)。Chromium は数秒の猶予があって落ちないので、クリックの処理の外からの要求を、ページの側で
 * 同じ文のエラーにして確かめる。
 */
test('class: 画面共有の要求は、「開始」と「再試行」のクリックの中で始まる', async ({ page }) => {
  await page.addInitScript(() => {
    const log = { calls: 0 };
    (window as unknown as { __tcShare: typeof log }).__tcShare = log;
    const original = MediaDevices.prototype.getDisplayMedia;
    MediaDevices.prototype.getDisplayMedia = function (this: MediaDevices, options?: DisplayMediaStreamOptions) {
      if (window.event?.type !== 'click') {
        const message = 'getDisplayMedia must be called from a user gesture handler.';
        return Promise.reject(new DOMException(message, 'InvalidAccessError'));
      }
      log.calls++;
      // 1 回目は利用者が断った扱いにして、再試行の経路も通す
      return log.calls === 1
        ? Promise.reject(new DOMException('denied', 'NotAllowedError'))
        : original.call(this, options);
    };
  });
  const calls = (): Promise<number> =>
    page.evaluate(() => (window as unknown as { __tcShare: { calls: number } }).__tcShare.calls);
  const app = new EditorApp(page);
  await app.openModeFresh('class', { screenShare: 'share', waitReady: false });

  const retry = page.locator('[data-dialog="screen-share-error"] .btn-primary');
  await retry.waitFor({ state: 'visible' });
  expect(await calls()).toBe(1);
  await retry.click();

  // 共有が始まって起動が先へ進む
  await expect.poll(() => app.openDialogs()).toEqual(['welcome']);
  expect(await calls()).toBe(2);
});
