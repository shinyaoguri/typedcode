import { test, expect, type Page } from '@playwright/test';
import { NOT_ISOLATED_ERROR } from '../../code-runtime/src/executors/python/PythonRunner.js';
import { EditorApp } from './helpers/app.js';
import { blockBlobWorkersInRunners } from './helpers/blockedBlobWorkers.js';
import { replaceLines, runAndWait, terminalText } from './helpers/cExecution.js';

/**
 * runner (opaque origin の iframe) の中で `blob:` の Worker が起きないブラウザでも、コードを実行できること (#1574)。
 *
 * macOS 27 の WebKit は、COEP `require-corp` の opaque origin の iframe が起こす `blob:` の Worker を読み込みの段階で
 * `error` にする。この WebKit は CI に無いので、SEB 用の入口 (`/seb/casual`) で、runner の中の `blob:` の Worker だけを
 * 同じ形で失敗させる (helpers/blockedBlobWorkers.ts)。
 *
 * - JavaScript: data URL の Worker に切り替わって動く。エラーの位置は変わらず、スタックを表示しても data URL の本文は出ない
 * - Python: Chromium は data URL の Worker に SharedArrayBuffer を持たせないので、実行せずに終わる (fail closed)。WebKit で
 *   data URL の Worker に切り替わって動くことは python-isolation.spec.ts (`@nightly`) が見る
 */

/** 開いてから起きた Worker の URL の先頭 */
function collectWorkerSchemes(page: Page): string[] {
  const schemes: string[] = [];
  page.on('worker', (worker) => schemes.push(new URL(worker.url()).protocol));
  return schemes;
}

async function openSebEntry(page: Page): Promise<EditorApp> {
  await blockBlobWorkersInRunners(page);
  const app = new EditorApp(page);
  await page.goto('/seb/casual');
  await app.waitReady();
  return app;
}

test('javascript: runner の blob: の Worker が起きなくても data URL の Worker で動き、スタックを表示しても data URL の本文を出さない (#1574)', async ({
  page,
  browserName,
}) => {
  const schemes = collectWorkerSchemes(page);
  const app = await openSebEntry(page);
  await app.setLanguage('javascript');
  await replaceLines(app, ['console.log("fallback-" + 6 * 7 + "-日本語");', 'console.log(new Error("shown").stack);']);
  expect(await runAndWait(page, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
  // data URL の本文 (約 2 万文字) が出ると、1 行目は画面の外へ流れる
  await expect.poll(() => terminalText(page)).toContain('fallback-42-日本語');
  if (browserName === 'chromium') expect(await terminalText(page)).toContain('runner.js:');
  // 本物の経路 (data URL の Worker) を通った
  expect(schemes).toContain('data:');
});

test('javascript: data URL の Worker でも、投げた例外は failure になり、位置は利用者のコードの行と列を指す (#1574)', async ({
  page,
  browserName,
}) => {
  const app = await openSebEntry(page);
  await app.setLanguage('javascript');
  await replaceLines(app, ['const ok = 1;', 'throw new TypeError("boom");']);
  expect(await runAndWait(page, 60_000)).toBe('failure');
  await expect.poll(() => terminalText(page)).toContain('TypeError: boom');
  // 位置を読めるスタックの書式はエンジンで違う (workerSource.ts の locate)。V8 の書式だけを見る
  if (browserName === 'chromium') await expect.poll(() => terminalText(page)).toContain('(at line 2, column 7)');
});

test('python: data URL の Worker でも SharedArrayBuffer を共有できなければ、runner を捨てて実行しない (#1574)', async ({
  page,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'WebKit の data URL の Worker には SharedArrayBuffer がある');
  const app = await openSebEntry(page);
  await app.setLanguage('python');
  await replaceLines(app, ['print("never")']);
  expect(await runAndWait(page, 60_000)).toBe('error');
  // 長い行は折り返される
  const text = (await terminalText(page)).replaceAll('\n', '');
  expect(text).toContain(NOT_ISOLATED_ERROR);
  expect(text).not.toContain('never');
  await expect(page.locator('iframe[data-python-runner]')).toHaveCount(0);
});
