import { test, expect } from '@playwright/test';

/**
 * SEB の調査ページ `/seb-probe.html` (dev サーバだけ。#1043) の配線。
 *
 * 実物の SEB は動かさず、Chromium に `window.SafeExamBrowser` の偽物を差し込む。偽物の `updateKeys` は
 * SEB と同じく、表示中の URL (fragment を除く) と鍵から SHA-256 を計算して `security.configKey` に入れる。
 * - 調査ページが dev の workers の `/api/dev/seb-probe` を cross-origin で読めること (echo の節が ok)
 * - 入れた Config Key と JS API の値の照合が match になり、pushState で nonce を付けた後も
 *   `updateKeys` を呼び直して新しい URL で match のままであること (別の鍵なら mismatch = 負の対照)
 * - 結果の POST が workers に受け付けられること (送信の節が ok)
 * - `?coep=require-corp` で開くと文書の COEP だけが `require-corp` になり (クエリ無しは `credentialless` のまま)、
 *   Chromium ではどちらでも `crossOriginIsolated` が true で echo も読めること (WebKit の SEB で切り替えて比べるための口)
 * を、`[data-probe-section]` / `[data-probe-hash]` の `data-probe-status` と `data-probe-coep` で確かめる (docs/state-contract.md)。
 * ハッシュの定義そのものは editor のユニット `dev/__tests__/sebProbeCore.test.ts` が固定する。
 */

const CONFIG_KEY = 'ab'.repeat(32);

test.describe('SEB 調査ページ', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript((configKey) => {
      const hex = (buf: ArrayBuffer) =>
        Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
      const security = {
        configKey: '',
        browserExamKey: '',
        async updateKeys(cb: () => void) {
          const url = location.href.split('#')[0];
          security.configKey = hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url + configKey)));
          cb();
        },
      };
      (window as unknown as { SafeExamBrowser: unknown }).SafeExamBrowser = { version: 'fake', security };
    }, CONFIG_KEY);
  });

  test('echo を cross-origin で読み、JS API の Config Key を nonce の前後で照合し、結果を送信できる', async ({
    page,
  }) => {
    await page.goto('/seb-probe.html');
    const section = (name: string) => page.locator(`[data-probe-section="${name}"]`);
    const jsConfigKey = page.locator('[data-probe-hash="jsConfigKey"]');

    await expect(section('environment')).toHaveAttribute('data-probe-status', 'ok');
    await expect(section('echo')).toHaveAttribute('data-probe-status', 'ok');
    await expect(section('hashes')).toHaveAttribute('data-probe-status', 'ok');
    // 鍵を入れる前は計算できないので値なし
    await expect(jsConfigKey).toHaveAttribute('data-probe-status', 'no-value');

    await page.locator('#probe-config-key').fill(CONFIG_KEY.toUpperCase());
    await page.locator('#probe-hash-run').click();
    await expect(jsConfigKey).toHaveAttribute('data-probe-status', 'match');
    // Chromium は SEB の要求ヘッダを付けないので、ヘッダ側は値なし
    await expect(page.locator('[data-probe-hash="headerConfigKeyHash"]')).toHaveAttribute(
      'data-probe-status',
      'no-value'
    );

    await page.locator('#probe-nonce-push').click();
    await expect(page).toHaveURL(/[?&]nonce=[0-9a-f]+/);
    // 照合し直すまで待つ (前の match を読んで通らないように、照合に使った URL が新しい URL になるのを見る)
    await expect(section('hashes')).toHaveAttribute('data-probe-url', page.url());
    await expect(section('nonce')).toHaveAttribute('data-probe-status', 'ok');
    await expect(jsConfigKey).toHaveAttribute('data-probe-status', 'match');

    await page.locator('#probe-config-key').fill('cd'.repeat(32));
    await page.locator('#probe-hash-run').click();
    await expect(jsConfigKey).toHaveAttribute('data-probe-status', 'mismatch');

    await page.locator('#probe-report-send').click();
    await expect(section('report')).toHaveAttribute('data-probe-status', 'ok');
  });

  test('?coep=require-corp で開くと文書の COEP だけが require-corp になり、既定の URL は credentialless のまま', async ({
    page,
  }) => {
    const features = page.locator('[data-probe-section="features"]');

    const strict = await page.goto('/seb-probe.html?coep=require-corp');
    expect(strict?.headers()['cross-origin-embedder-policy']).toBe('require-corp');
    expect(strict?.headers()['cross-origin-opener-policy']).toBe('same-origin');
    await expect(features).toHaveAttribute('data-probe-status', 'ok');
    await expect(features).toHaveAttribute('data-probe-coep', 'require-corp');
    // Chromium は require-corp でも分離でき、workers への echo (CORS の fetch) も読める
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    await expect(page.locator('[data-probe-section="echo"]')).toHaveAttribute('data-probe-status', 'ok');

    // 切り替えのリンクで既定に戻ると、COEP も既定に戻る
    await expect(page.locator('#probe-coep-switch')).toHaveAttribute('href', /\/seb-probe\.html$/);
    const [fallback] = await Promise.all([
      page.waitForResponse((res) => new URL(res.url()).pathname === '/seb-probe.html'),
      page.locator('#probe-coep-switch').click(),
    ]);
    expect(fallback.headers()['cross-origin-embedder-policy']).toBe('credentialless');
    await expect(features).toHaveAttribute('data-probe-coep', 'credentialless');
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  });
});
