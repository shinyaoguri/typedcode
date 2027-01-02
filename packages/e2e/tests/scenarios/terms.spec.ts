import { test, expect, type Page } from '@playwright/test';
import { EditorApp, readAllProofEvents, type ProofEvent } from '../helpers/app.js';
import { runVerifyCli } from '../helpers/verifyCli.js';
import { loadClassPackage, waitDialogClosed, waitDialogOpen } from '../helpers/scenario.js';
import { refetch } from '../helpers/refetch.js';

/**
 * #434-2: 利用規約 (class / assignment / exam で未同意なら出る。ADR-0015)。同意するまでアプリは
 * `initializing` に留まりエディタは無く、チェックを入れるまで同意ボタンは押せない。同意すると次の画面
 * (class なら画面共有の選択) へ進み、問題を読んでできたタブの proof に termsAccepted がちょうど 1 件載る (#405)。
 */
test('class: 規約に同意するまで先へ進めず、同意すると画面共有の選択へ進み proof に termsAccepted が 1 件載る', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openModeFresh('class', { acceptTerms: false, waitReady: false });

  await waitDialogOpen(app, 'terms');
  expect(await app.appState()).toBe('initializing');
  expect(await app.openDialogs()).not.toContain('screen-share-choice');
  // エディタに開くタブがまだ無い (= 打鍵の記録先が無い)。
  expect((await app.snapshot()).tabs).toEqual([]);
  expect(await app.eventCount()).toBe(0);

  const agree = page.locator('#terms-agree-btn');
  await expect(agree).toBeDisabled();
  await page.locator('#terms-agree-checkbox').check();
  await expect(agree).toBeEnabled();
  await agree.click();

  await waitDialogClosed(app, 'terms');
  await waitDialogOpen(app, 'screen-share-choice');
  await page.locator('.screen-share-choice-dialog [data-choice="share"]').click();
  await waitDialogOpen(app, 'welcome');
  await expect.poll(() => app.appState()).toBe('ready');

  await loadClassPackage(app);
  await app.typeCode('int a;');
  await app.expectConsistent();

  const zipPath = await app.exportViaLogButton();
  const proofs = await readAllProofEvents(zipPath);
  expect(proofs.size).toBeGreaterThan(0);
  for (const [entry, events] of proofs) {
    expect(
      events.filter((e) => e.type === 'termsAccepted'),
      `termsAccepted exactly once in ${entry}`
    ).toHaveLength(1);
  }
  const result = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  await app.expectConsistent();
});

// どのモードでも証明しないことの注記 (#240 の D3) は、規約モーダルの冒頭 (terms.intro の直後) に ja / en のどちらでも
// 出る。全モードの初回入場で見える場所。翻訳テキストは読まず、html[lang] でロケールを確かめたうえで、注記が見えて
// 中身が空でないことと、intro の次の要素であることだけを見る。
for (const [locale, lang] of [
  ['ja-JP', 'ja'],
  ['en-US', 'en'],
] as const) {
  test.describe(`規約モーダルの注記 (${lang})`, () => {
    test.use({ locale });

    test(`規約モーダルの冒頭に、証明しないことの注記が ${lang} で出る`, async ({ page }) => {
      const app = new EditorApp(page);
      await app.openModeFresh('class', { acceptTerms: false, waitReady: false });
      await waitDialogOpen(app, 'terms');
      await expect(page.locator('html')).toHaveAttribute('lang', lang);
      const note = page.locator('[data-dialog="terms"] [data-note="scope"]');
      await expect(note).toBeVisible();
      await expect(note).not.toHaveText(/^\s*$/);
      const followsIntro = await note.evaluate(
        (el) => el.previousElementSibling?.getAttribute('data-i18n') === 'terms.intro'
      );
      expect(followsIntro).toBe(true);
    });
  });
}

/*
 * 規約の版を上げたとき (#1386 で 1.0 → 1.1、#1602 で 1.1 → 1.2、#1051 で 1.2 → 1.3、#1674 で 1.3 → 1.4) の再同意。前の版の editor は、配信される `app/TermsHandler.ts` の版の定数を
 * 1.3 に書き戻して作る (版の比較も記録も本物の経路を通る)。
 */
const TERMS_HANDLER_SCRIPT = /\/src\/app\/TermsHandler\.ts/;

async function servePreviousTermsVersion(page: Page): Promise<{ stop: () => Promise<void> }> {
  await page.route(TERMS_HANDLER_SCRIPT, async (route) => {
    const response = await refetch(route);
    const source = await response.text();
    const previous = source.replace(/TERMS_VERSION = (['"])1\.4\1/, 'TERMS_VERSION = "1.3"');
    expect(previous, 'the version constant was rewritten').not.toBe(source);
    // 版を戻したものをブラウザに残さない (残ると、開き直したときも前の版のまま動く)
    const { etag: _etag, ...headers } = response.headers();
    await route.fulfill({ response, headers: { ...headers, 'cache-control': 'no-store' }, body: previous });
  });
  return { stop: () => page.unroute(TERMS_HANDLER_SCRIPT) };
}

const storedTermsVersion = (page: Page): Promise<string | null> =>
  page.evaluate(() => {
    const raw = window.localStorage.getItem('typedcode-terms-accepted');
    return raw === null ? null : (JSON.parse(raw) as { version: string }).version;
  });

const termsVersions = (events: ProofEvent[]): string[] =>
  events.filter((e) => e.type === 'termsAccepted').map((e) => (e.data as { version: string }).version);

/** 版 1.1 への同意だけが保存されている状態にする (開き直しても、同意し直した値を上書きしない) */
async function installPreviousTermsAcceptance(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const KEY = 'typedcode-terms-accepted';
    if (window.localStorage.getItem(KEY) !== null) return;
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ version: '1.3', timestamp: 0, agreedAt: '2026-01-01T00:00:00.000Z' })
    );
  });
}

for (const mode of ['class', 'assignment', 'exam'] as const) {
  test(`${mode}: 前の版の規約にだけ同意している利用者には、規約モーダルがもう一度出て、同意すると新しい版が保存される (#1386)`, async ({
    page,
  }) => {
    const app = new EditorApp(page);
    await installPreviousTermsAcceptance(page);
    await app.openModeFresh(mode, { acceptTerms: false, waitReady: false });

    await waitDialogOpen(app, 'terms');
    expect(await app.appState()).toBe('initializing');
    await page.locator('#terms-agree-checkbox').check();
    await page.locator('#terms-agree-btn').click();
    await waitDialogClosed(app, 'terms');
    expect(await storedTermsVersion(page)).toBe('1.4');
  });
}

test('casual: 前の版の規約にだけ同意している利用者には通知が出て、証明には同意し直した版だけが載る (#1386)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await installPreviousTermsAcceptance(page);
  await app.openCasualFresh();
  await expect(page.locator('[data-banner="terms"]')).toBeVisible();
  // 同意し直す前に作ったタブ
  await app.addTab();

  // 書き始めると同意になり (#908)、通知が閉じる
  await app.typeCode('int a;');
  await expect(page.locator('[data-banner="terms"]')).toHaveCount(0);
  expect(await storedTermsVersion(page)).toBe('1.4');
  await app.waitForSynced();

  const proofs = await readAllProofEvents(await app.exportAllTabs());
  expect(proofs.size).toBe(2);
  for (const [entry, events] of proofs) expect(termsVersions(events), entry).toEqual(['1.4']);
});

test('class: 前の版に同意して書いたタブを開き直すと、規約モーダルで同意し直した版が同じ証明に続けて載る (#1386)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  const previous = await servePreviousTermsVersion(page);
  await app.openModeFresh('class', { acceptTerms: false, waitReady: false });
  await waitDialogOpen(app, 'terms');
  await page.locator('#terms-agree-checkbox').check();
  await page.locator('#terms-agree-btn').click();
  await app.answerScreenShareChoice('share');
  await loadClassPackage(app);
  await app.typeCode('int a;');
  await app.waitForSynced();
  expect(await storedTermsVersion(page)).toBe('1.3');

  // 版を上げた editor で開き直す
  await previous.stop();
  await page.reload();
  await waitDialogOpen(app, 'terms');
  await page.locator('#terms-agree-checkbox').check();
  await page.locator('#terms-agree-btn').click();
  await app.answerScreenShareChoice('share');
  await app.waitReady();
  await app.typeCode('int b;');
  await app.waitForSynced();

  const zipPath = await app.exportViaLogButton();
  const proofs = await readAllProofEvents(zipPath);
  expect(proofs.size).toBeGreaterThan(0);
  for (const [entry, events] of proofs) expect(termsVersions(events), entry).toEqual(['1.3', '1.4']);
  const result = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
});
