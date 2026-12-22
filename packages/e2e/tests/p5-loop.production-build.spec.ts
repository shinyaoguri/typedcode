import { expect, test } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { startRun, TERMINAL, terminalText, waitOutcome } from './helpers/cExecution.js';

/**
 * 本番ビルドの配信 (実際の CSP / COOP / COEP) で、p5.js のスケッチが同期の無限ループに入っても、親で編集・保存・停止ができ、
 * 止めた後にすぐ再実行できること (#706 の条件 5 / ADR-0706)。dev サーバでの同じ確認は `p5-sketch.spec.ts`。
 *
 * `production-build.spec.ts` と分けるのは、ブラウザ (`channel`) をファイル単位でしか切り替えられないから。親が止まらないのは
 * Chromium が sandbox の iframe を別プロセスで動かすからで、既定の headless shell はプロセスを分けない (`playwright install
 * chromium` は両方を入れる)。名前の末尾で `playwright.build.config.ts` の対象になる。dist には dev フックが無いので使わない。
 */

// trace の DOM の写しは無限ループの iframe の中でも評価しようとして返らないので、取らない (p5-sketch.spec.ts と同じ)
test.use({ channel: 'chromium', trace: { mode: 'retain-on-failure', snapshots: false } });

test('production build: p5.js の無限ループの最中も編集・保存・停止ができ、止めた後にすぐ再実行できる (#1297)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(true);
  await app.setLanguage('p5js');
  await app.typeCode(
    'function setup() { createCanvas(100, 100); setTimeout(() => { for (;;) {} }, 500); } function draw() {}'
  );
  const looping = await startRun(page);
  await expect(page.frameLocator('#drawing-panel iframe').locator('canvas')).toBeVisible();
  await page.waitForTimeout(1_500);

  const before = await app.eventCount();
  await app.typeCode('// typing');
  await expect.poll(() => app.eventCount()).toBeGreaterThan(before);
  expect(await app.editorValue()).toContain('// typing');
  await app.waitForSynced();
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-state', 'running');
  await page.locator('#stop-code-btn').click();
  expect(await waitOutcome(page, looping, 5_000)).toBe('aborted');

  await app.focusEditor();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await app.typeCode('function draw() { if (frameCount === 5) console.log("AGAIN"); }');
  await startRun(page);
  // 固まったプロセスが残ると、次の iframe が起動せず、runner の準備の上限 (10 秒) で error になる
  await expect.poll(() => terminalText(page), { timeout: 15_000 }).toContain('AGAIN');
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-exec-state', 'running');
});
