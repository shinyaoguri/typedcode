import { test, expect, devices, type Page } from '@playwright/test';
import { EditorApp, readProofEvents, readProofJson } from './helpers/app.js';
import { ClipboardEditor } from './helpers/clipboardEditor.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * macOS の Safe Exam Browser (SEB) の中で editor を開けること (ADR-0064 の Decision 1 / #1048)。
 *
 * 実物の SEB は動かさない。Playwright の WebKit に SEB の UA (`playwright.config.ts` の project `webkit-seb`) と
 * 偽の `window.SafeExamBrowser` を与え、打鍵 → export → verify-cli が通ることを見る。負の対照は、同じ WebKit で
 * SEB の UA だけを外したもの。project は WEBKIT=1 のときだけあるので、通常の E2E (Chromium) では走らない。
 *
 * project `webkit-seb` (`npm run test:webkit`) だけで走る。JavaScript の打鍵 → export → verify-cli (fast) が pass し、
 * 打鍵が合成打鍵として残らない。負の対照では UA に `SEB/` が無ければ `unsupported-browser` で止まり、
 * タブ・イベント・セッション DB が無い。
 */

/** このページの origin にある、セッション DB (`typedcode-session*`) の名前。 */
function sessionDatabases(page: Page): Promise<string[]> {
  return page.evaluate(async () =>
    (await indexedDB.databases()).map((db) => db.name ?? '').filter((name) => name.startsWith('typedcode-session'))
  );
}

/**
 * SEB の JS API の偽物 (modern WebView の形)。鍵の値は、表示中の URL と鍵から SEB が計算するハッシュの代わりの固定値。
 * 実機では `updateKeys` の callback が返らなかった (ADR-0064) ので、ここでも呼ばない。
 */
async function installFakeSeb(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { SafeExamBrowser: unknown }).SafeExamBrowser = {
      version: '3.7.2',
      security: { configKey: 'ab'.repeat(32), browserExamKey: 'cd'.repeat(32), updateKeys: () => {} },
    };
  });
}

test.beforeEach(({ page }) => installFakeSeb(page));

test('SEB の中の WebKit で JavaScript を打鍵して export した証明が、verify-cli で pass する', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  expect(await app.appState()).toBe('ready');
  expect(await app.openDialogs()).not.toContain('unsupported-browser');
  await app.setLanguage('javascript');

  const code = 'const total = [1, 2].length;';
  await app.typeCode(code);
  await app.expectConsistent();
  const [tab] = (await app.snapshot()).tabs;
  expect(tab!.language).toBe('javascript');
  expect(tab!.content).toBe(code);

  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  expect((await readProofJson(zipPath)).content).toBe(code);
  // Playwright の打鍵は WebKit でも本物 (isTrusted=true) として届き、合成打鍵としては残らない
  const keyDowns = (await readProofEvents(zipPath)).filter((e) => e.type === 'keyDown');
  expect(keyDowns.length).toBeGreaterThanOrEqual(code.length);
  expect(keyDowns.filter((e) => (e.data as { isTrusted?: boolean }).isTrusted === false)).toEqual([]);

  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.verdicts).toHaveLength(1);
  expect(result.verdicts[0]!.valid).toBe(true);
  expect(result.verdicts[0]!.assurance.provenance.pureTyping).toBe(true);
  expect(result.verdicts[0]!.processSummary.externalInputCount).toBe(0);
});

// WebKit の Monaco は textarea で入力を受け、`cut` イベントが終わってから本文を消す。Chromium (EditContext) はイベントの中で消す
// ので、切り取りの記録が本文から消す編集より前に並ぶことを、こちらの順でも見る (#1210。Chromium は copied-text-recording.spec.ts)。
test('SEB の中の WebKit で切り取って貼り戻しても、内部の貼り付けになり、Pure Typing のまま', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const code = 'int a;';
  await app.typeCode(code);
  const content = async () => (await app.snapshot()).tabs[0]!.content;
  await page.keyboard.press(`${await app.monacoModifier()}+A`);
  // 切り取りと貼り付けはブラウザが処理するので、動かしている OS のキー
  const clipboard = process.platform === 'darwin' ? 'Meta' : 'Control';
  await page.keyboard.press(`${clipboard}+X`);
  await expect.poll(content).toBe('');
  await page.keyboard.press(`${clipboard}+V`);
  await expect.poll(content).toBe(code);
  await app.waitForSynced();

  const zipPath = await app.exportAllTabs();
  const recorded = (await readProofEvents(zipPath))
    .filter(
      (e) => e.type === 'copyOperation' || e.inputType === 'insertFromInternalPaste' || e.type === 'externalInput'
    )
    .map((e) => [e.type, e.data]);
  expect(recorded).toEqual([
    ['copyOperation', code],
    ['contentChange', code],
  ]);
  const result = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.verdicts[0]!.assurance.provenance.pureTyping).toBe(true);
  expect(result.verdicts[0]!.processSummary.externalInputCount).toBe(0);
});

// メニューからの貼り付けは、読んだ文字列の `paste` イベントを自分で起こす (#1219)。WebKit の Monaco は textarea で受けるので、
// こちらの受け口でも記録と編集が入ることを見る (Chromium は menu-paste-recording.spec.ts)。
test('SEB の中の WebKit でメニューから外部の 1 行を貼ると、外部入力が 1 件残る', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const editor = await ClipboardEditor.of(app);
  await app.typeCode('int a;');
  // WebKit は、スクリプトからの読み取りに利用者の確認 (「ペースト」の吹き出し) を求め、Playwright からは応えられないので代用する
  await page.evaluate(() => {
    navigator.clipboard.readText = async () => 'OUTSIDE';
  });
  await editor.press('Shift+F10');
  await editor.chooseFromContextMenu('Paste');
  await editor.expectCode('int a;OUTSIDE');

  const proof = await editor.export();
  expect(proof.pastes).toEqual([['insertFromPaste', 'OUTSIDE']]);
  expect(proof.externalInputCount).toBe(1);
  expect(proof.pureTyping).toBe(false);
});

// 負の対照: 通すのは UA の `SEB/<版>` だけで、`window.SafeExamBrowser` があっても WebKit は止まる。
test.describe('SEB を名乗らない WebKit', () => {
  test.use({ userAgent: devices['Desktop Safari'].userAgent });

  test('SEB を名乗らない WebKit では unsupported-browser で止まり、タブも記録も始まらない', async ({ page }) => {
    const app = new EditorApp(page);
    await page.goto('/casual');

    await expect.poll(() => app.openDialogs(), { timeout: 30_000 }).toEqual(['unsupported-browser']);
    expect(await app.appState()).toBe('initializing');
    expect(await app.tabs()).toEqual([]);
    expect(await app.eventCount()).toBe(0);
    expect(await sessionDatabases(page)).toEqual([]);
  });
});
