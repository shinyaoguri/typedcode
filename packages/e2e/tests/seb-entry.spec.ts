import { test, expect, type Page, type Response } from '@playwright/test';
import { EditorApp, installTermsAccepted } from './helpers/app.js';
import { replaceCode, runAndWait, terminalText } from './helpers/cExecution.js';
import { loadExamFixture } from './helpers/examFixture.js';
import {
  answerScreenShareIfAsked,
  clickSettingsItem,
  confirmResetAndWaitReload,
  loadClassPackage,
  waitDialogOpen,
  waitResumed,
} from './helpers/scenario.js';

/**
 * Safe Exam Browser (SEB) 用の入口 `/seb/<既存のパス>` (ADR-0064 の Decision 6 / #1049)。
 *
 * - dev サーバの応答のヘッダ: `/seb/…` の文書だけが COEP `require-corp` で、通常の入口の文書は `credentialless` のまま。
 *   両方が読む部品 (runner のページ・Vite が返すソースと依存) は `require-corp` + CORP `cross-origin`。本番の `_headers` の規則は
 *   editor のユニットテスト (`deliveryHeaders.test.ts`) と production-build.spec.ts が見る
 * - Chromium では、どちらの入口でも `crossOriginIsolated` が true で、JavaScript が動く (runner のページが読める)
 * - 配布物の作業スペースへ移る・読み直す・リセットする・知らないパスから戻る、のどれでも接頭辞が残る
 *   (`.tcclass`・`.tcexam` の作業スペースへの移動。`/sebx/…` は not-found で、`/seb/` の下の not-found のリンクは `/seb/` へ戻る)
 *
 * 外部の配信物が要る C と Python の実行と、本物の配信元が `require-corp` の文書に読めるかは、seb-entry-runtime.spec.ts
 * (`@nightly`。WebKit でも回す) が見る。
 */

const COEP = 'cross-origin-embedder-policy';
const CORP = 'cross-origin-resource-policy';

/** CORP を返さない別 origin の画像 (verify の dev サーバの favicon)。`require-corp` の文書だけが読めない */
const IMAGE_WITHOUT_CORP = new URL('/favicon.ico', process.env.E2E_VERIFY_URL).href;

function loadsImage(page: Page, url: string): Promise<boolean> {
  return page.evaluate(
    (src) =>
      new Promise<boolean>((resolve) => {
        const image = new Image();
        image.onload = () => resolve(true);
        image.onerror = () => resolve(false);
        image.src = src;
      }),
    url
  );
}

/** 自分の origin から読んだ script (Worker と、その中の import を含む) の応答を集める */
function collectOwnScripts(page: Page): Response[] {
  const scripts: Response[] = [];
  page.on('response', (response) => {
    const own = new URL(response.url()).origin === new URL(page.url()).origin;
    if (own && response.request().resourceType() === 'script') scripts.push(response);
  });
  return scripts;
}

for (const { path, coep, readsImage } of [
  { path: '/casual', coep: 'credentialless', readsImage: true },
  { path: '/seb/casual', coep: 'require-corp', readsImage: false },
]) {
  test(`${path} の文書は COEP ${coep} で cross-origin isolated になり、JavaScript が動き、読む script はすべて require-corp と CORP を返す`, async ({
    page,
  }) => {
    const app = new EditorApp(page);
    const scripts = collectOwnScripts(page);
    const document = await page.goto(path);
    expect(document?.headers()[COEP]).toBe(coep);
    expect(document?.headers()['cross-origin-opener-policy']).toBe('same-origin');
    await app.waitReady();
    await expect(page.locator('html')).toHaveAttribute('data-mode', 'casual');
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
    // ヘッダの値だけでなく、ブラウザがその COEP を効かせていること
    expect(await loadsImage(page, IMAGE_WITHOUT_CORP)).toBe(readsImage);

    await app.setLanguage('javascript');
    await replaceCode(app, 'console.log("js-" + 6 * 7);\n');
    expect(await runAndWait(page, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
    await expect.poll(() => terminalText(page)).toContain('js-42');

    // Vite の内部の応答 (依存の事前バンドルと `/@fs/…`) まで含めて、付け忘れが 1 つも無い
    const paths = scripts.map((response) => new URL(response.url()).pathname);
    for (const prefix of ['/src/', '/@fs/', '/@vite/', '/runner/js/']) {
      expect(
        paths.some((p) => p.startsWith(prefix)),
        `${prefix} の script を 1 つも読んでいない`
      ).toBe(true);
    }
    const missing = scripts
      .filter((r) => r.headers()[COEP] !== 'require-corp' || r.headers()[CORP] !== 'cross-origin')
      .map((r) => `${r.status()} ${r.url()} ${r.headers()[COEP]} ${r.headers()[CORP]}`);
    expect(missing).toEqual([]);
  });
}

test('runner のページは require-corp と CORP cross-origin を返し、自分の CSP を保つ', async ({ request }) => {
  for (const path of ['/runner/js/?v=0', '/runner/python/']) {
    const headers = (await request.get(path)).headers();
    expect(headers[COEP], path).toBe('require-corp');
    expect(headers[CORP], path).toBe('cross-origin');
    expect(headers['content-security-policy'], path).toContain("default-src 'none'");
  }
});

test('/seb/assignment で .tcclass を読み込むと /seb の下の作業スペースへ移り、読み直してもリセットしても接頭辞が残る', async ({
  page,
}) => {
  const workspace = /^http:\/\/[^/]+\/seb\/w\/class\/2026-algo-week3\/take-home$/;
  const app = new EditorApp(page);
  await installTermsAccepted(page);
  await page.goto('/seb/assignment');
  await waitDialogOpen(app, 'welcome');
  await loadClassPackage(app);
  await expect(page).toHaveURL(workspace);
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await app.typeCode('int kept;');
  await app.waitForSynced();

  const reloaded = await page.reload();
  expect(reloaded?.headers()[COEP]).toBe('require-corp');
  await answerScreenShareIfAsked(app);
  await waitResumed(app);
  await expect(page).toHaveURL(workspace);
  expect((await app.snapshot()).tabs[0]?.content).toContain('int kept;');

  await clickSettingsItem(page, 'reset-btn');
  await waitDialogOpen(app, 'reset');
  await confirmResetAndWaitReload(app, workspace);
});

test('/seb/exam で .tcexam を選ぶと /seb の下の試験の作業スペースへ移り、監督コードを入れる段になる', async ({
  page,
}) => {
  const fixture = loadExamFixture();
  if (!fixture) {
    if (process.env.CI) throw new Error('exam fixture is missing: run `npm run setup -w @typedcode/e2e`');
    test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
    return;
  }
  const app = new EditorApp(page);
  await installTermsAccepted(page);
  await page.goto('/seb/exam');
  await app.waitExamGateStep('file');
  await page.locator('#exam-gate-file').setInputFiles(fixture.packagePath);
  await expect(page).toHaveURL(/^http:\/\/[^/]+\/seb\/w\/exam\/e2e-exam$/, { timeout: 60_000 });
  await app.answerScreenShareChoice('share');
  await app.waitExamGateStep('unlock');
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
});

test('/seb の下の知らないパスはエディタを起動せず、リンクは /seb/ の練習のエディタへ戻す', async ({ page }) => {
  const app = new EditorApp(page);
  await page.goto('/seb/exsm');
  await expect.poll(() => app.appState()).toBe('not-found');
  await page.locator('#not-found-page a').click();
  await expect(page).toHaveURL(/\/seb\/$/);
  await app.waitReady();
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'casual');
});

test('接頭辞に似た別の語 (/sebx/casual) は練習のエディタを開かない', async ({ page }) => {
  const app = new EditorApp(page);
  const response = await page.goto('/sebx/casual');
  expect(response?.headers()[COEP]).toBe('credentialless');
  await expect.poll(() => app.appState()).toBe('not-found');
});
