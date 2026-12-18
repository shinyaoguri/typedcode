import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { CLANG_BUNDLE_URL, PYODIDE_CDN_URL, PYPI_ORIGINS } from '../../code-runtime/src/origins.js';
import { FONT_AWESOME_ORIGIN, TURNSTILE_ORIGIN } from '../../editor/src/config/deliveryHeaders.js';
import { FONT_AWESOME_CSS_PATH, PYPI_PROBE_PACKAGE } from '../../editor/src/dev/sebProbeCore.js';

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
 * ハッシュの定義そのものとサイトキーの分類は editor のユニット `dev/__tests__/sebProbeCore.test.ts` が固定する。
 *
 * 別 origin の部品と Turnstile の節 (#1046) は、外部の配信元に繋がない: 各部品と Turnstile の api.js を `page.route` で
 * 差し替え、それ以外の localhost でない要求は止めて数える (0 件であることを見る)。確かめるのは配線
 * (要求が出て、結果が `[data-probe-part]` と Turnstile の節と送信する JSON に出て、token の文字列がどこにも出ない) と、
 * `?coep=require-corp` の文書でも節が動くこと。差し替えた応答には本物の配信元と同じく CORS と CORP を付けるが、
 * `route.fulfill` の応答は CORS / CORP の検査に掛からない (両方を外しても、どちらの COEP でも読めた) ので、
 * 本物の配信元が require-corp の文書に読めるかはここでは分からない。それは実機の SEB で見る (docs/seb-probe.md)。
 */

/** 差し替えた cross-origin の応答に付けるヘッダ (本物の配信元に合わせる。上のとおり、fulfill では検査されない) */
const CROSS_ORIGIN_OK = {
  'access-control-allow-origin': '*',
  'access-control-expose-headers': 'content-length',
  'cross-origin-resource-policy': 'cross-origin',
};

/** Font Awesome の CSS が指す font の差し替え先 (中身は Monaco の codicon。font として読めれば何でもよい) */
const STUB_FONT_URL = `${FONT_AWESOME_ORIGIN}/seb-probe-stub/fa-solid-900.ttf`;
const STUB_TOKEN = 'stub-token';

/**
 * editor が依存する Monaco の codicon の font のパス。monaco-editor の `exports` は package の中のファイルを出さないので、
 * editor から解決した入口のパスからパッケージの root を切り出す
 */
function codiconFontPath(): string {
  const entry = createRequire(new URL('../../editor/package.json', import.meta.url)).resolve('monaco-editor');
  const marker = `${sep}node_modules${sep}monaco-editor${sep}`;
  const root = entry.slice(0, entry.lastIndexOf(marker) + marker.length);
  return join(root, 'esm', 'vs', 'base', 'browser', 'ui', 'codicons', 'codicon', 'codicon.ttf');
}

/**
 * 部品と Turnstile の外部の要求を差し替える。返す配列には、差し替えなかった外部への要求 (止めたもの) が入る。
 * Playwright は後から登録した route を先に見るので、止める route を先に登録する
 */
async function stubExternalParts(page: Page): Promise<string[]> {
  const escaped: string[] = [];
  await page.route(
    (url) => url.hostname !== 'localhost' && url.hostname !== '127.0.0.1',
    (route) => {
      escaped.push(route.request().url());
      return route.abort('blockedbyclient');
    }
  );
  const font = readFileSync(codiconFontPath());
  await page.route(`${FONT_AWESOME_ORIGIN}${FONT_AWESOME_CSS_PATH}`, (route) =>
    route.fulfill({
      headers: { ...CROSS_ORIGIN_OK, 'content-type': 'text/css' },
      body: `@font-face { font-family: "Font Awesome 6 Free"; font-style: normal; font-weight: 900; src: url("${STUB_FONT_URL}") format("truetype"); }`,
    })
  );
  await page.route(STUB_FONT_URL, (route) =>
    route.fulfill({ headers: { ...CROSS_ORIGIN_OK, 'content-type': 'font/ttf' }, body: font })
  );
  await page.route(CLANG_BUNDLE_URL, (route) =>
    route.fulfill({ headers: { ...CROSS_ORIGIN_OK, 'content-type': 'application/octet-stream' }, body: '' })
  );
  await page.route(`${PYODIDE_CDN_URL}pyodide.js`, (route) =>
    route.fulfill({
      headers: { ...CROSS_ORIGIN_OK, 'content-type': 'text/javascript' },
      body: 'window.loadPyodide = async () => ({ runPython: () => 42 });',
    })
  );
  await page.route(`${PYPI_ORIGINS[0]}/pypi/${PYPI_PROBE_PACKAGE}/json`, (route) =>
    route.fulfill({ headers: { ...CROSS_ORIGIN_OK, 'content-type': 'application/json' }, body: '{}' })
  );
  await page.route(`${TURNSTILE_ORIGIN}/turnstile/v0/api.js*`, (route) =>
    route.fulfill({
      headers: { ...CROSS_ORIGIN_OK, 'content-type': 'text/javascript' },
      body: `window.turnstile = {
        render(el, opts) { setTimeout(() => opts.callback(${JSON.stringify(STUB_TOKEN)}), 10); return 'w1'; },
        remove() {},
      };`,
    })
  );
  return escaped;
}

const PARTS = ['fontAwesome', 'clang', 'pyodide', 'pypi'] as const;
const TEST_SITE_KEY = '1x00000000000000000000AA';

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
  test('別 origin の部品と Turnstile を差し替えた応答で確かめ、結果が画面と送信する JSON に出て token は出ない (#1046)', async ({
    page,
  }) => {
    const escaped = await stubExternalParts(page);
    await page.goto('/seb-probe.html');
    const section = (name: string) => page.locator(`[data-probe-section="${name}"]`);
    // ボタンを押すまで何も読まない
    await expect(section('features')).toHaveAttribute('data-probe-status', 'ok');
    await expect(section('parts')).toHaveAttribute('data-probe-status', 'pending');
    await expect(section('turnstile')).toHaveAttribute('data-probe-status', 'pending');

    await page.locator('#probe-parts-run').click();
    await expect(section('parts')).toHaveAttribute('data-probe-status', 'ok');
    for (const id of PARTS) {
      await expect(page.locator(`[data-probe-part="${id}"]`)).toHaveAttribute('data-probe-status', 'ok');
    }
    await page.locator('#probe-python-run').click();
    await expect(page.locator('[data-probe-part="python"]')).toHaveAttribute('data-probe-status', 'ok');
    await expect(section('parts')).toHaveAttribute('data-probe-status', 'ok');

    await page.locator('#probe-turnstile-sitekey').fill(TEST_SITE_KEY);
    await page.locator('#probe-turnstile-run').click();
    await expect(section('turnstile')).toHaveAttribute('data-probe-status', 'ok');
    await expect(section('turnstile')).toHaveAttribute('data-probe-site-key-kind', 'test-always-pass');
    expect(await page.content()).not.toContain(STUB_TOKEN);

    const [request] = await Promise.all([
      page.waitForRequest((req) => req.method() === 'POST' && new URL(req.url()).pathname === '/api/dev/seb-probe'),
      page.locator('#probe-report-send').click(),
    ]);
    await expect(section('report')).toHaveAttribute('data-probe-status', 'ok');
    expect(request.postData() ?? '').not.toContain(STUB_TOKEN);
    const report = request.postDataJSON() as {
      sections: {
        parts: { coep: string; results: Record<string, { status: string; httpStatus: number | null; detail: string }> };
        turnstile: Record<string, unknown>;
      };
    };
    expect(report.sections.parts.coep).toBe('credentialless');
    for (const id of [...PARTS, 'python']) expect(report.sections.parts.results[id]?.status).toBe('ok');
    expect(report.sections.parts.results.clang?.httpStatus).toBe(200);
    expect(report.sections.parts.results.python?.detail).toContain('42');
    expect(report.sections.turnstile).toMatchObject({
      siteKey: TEST_SITE_KEY,
      kind: 'test-always-pass',
      isTestKey: true,
      script: 'loaded',
      rendered: true,
      tokenIssued: true,
      errorCode: null,
    });
    expect(escaped).toEqual([]);
  });

  test('?coep=require-corp の文書でも、別 origin の部品と Turnstile の節が動く (#1046)', async ({ page }) => {
    const escaped = await stubExternalParts(page);
    await page.goto('/seb-probe.html?coep=require-corp');
    const section = (name: string) => page.locator(`[data-probe-section="${name}"]`);
    await expect(section('features')).toHaveAttribute('data-probe-coep', 'require-corp');

    await page.locator('#probe-parts-run').click();
    await expect(section('parts')).toHaveAttribute('data-probe-status', 'ok');
    for (const id of PARTS) {
      await expect(page.locator(`[data-probe-part="${id}"]`)).toHaveAttribute('data-probe-status', 'ok');
    }
    await page.locator('#probe-turnstile-sitekey').fill(TEST_SITE_KEY);
    await page.locator('#probe-turnstile-run').click();
    await expect(section('turnstile')).toHaveAttribute('data-probe-status', 'ok');
    expect(escaped).toEqual([]);
  });
});
