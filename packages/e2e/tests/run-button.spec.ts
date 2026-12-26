import { expect, test, type Page } from '@playwright/test';
import { EditorApp, readAllProofEvents } from './helpers/app.js';
import { startRun, waitOutcome } from './helpers/cExecution.js';

/**
 * 実行 (`#run-code-btn`) と停止 (`#stop-code-btn`) の置き場 (#1397): タブの列の右端。
 *
 * - タブが多くて列がスクロールする状態でも、広い画面と狭い画面 (480) の両方で、画面の中・タブの右にあって押せる
 * - 停止は実行中だけ右に並び、押すと止まる (実行の終わり方ごとの表示は code-execution.spec.ts)
 * - ボタンの上で Space と Ctrl+Enter を押すと 1 回ずつ実行し、そこでのキー操作は証明に入らない
 *   (エディタの中の Ctrl+Enter は #1309)
 */

const RUN = '#run-code-btn';
const STOP = '#stop-code-btn';

async function openJavaScript(page: Page, code: string): Promise<EditorApp> {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.setLanguage('javascript');
  await app.focusEditor();
  await app.injectCodeBlock(code);
  return app;
}

/** selector が画面の中にあり、タブの列 (スクロールする範囲) の右にある */
async function expectRightOfTabs(page: Page, selector: string): Promise<void> {
  const button = page.locator(selector);
  await expect(button).toBeInViewport({ ratio: 1 });
  const [box, tabs] = [await button.boundingBox(), await page.locator('#editor-tabs').boundingBox()];
  expect(box!.x).toBeGreaterThanOrEqual(tabs!.x + tabs!.width);
  expect(Math.abs(box!.y + box!.height / 2 - (tabs!.y + tabs!.height / 2))).toBeLessThan(4);
}

for (const width of [1280, 480]) {
  test(`run and stop stay right of the tabs and work while the tab bar scrolls, at ${width}px (#1397)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 });
    const app = await openJavaScript(page, 'for (;;) {}');
    const [first] = (await app.tabs()).map(({ id }) => id) as [string];
    for (let i = 0; i < 9; i++) await app.addTab();
    const overflow = await page.locator('#editor-tabs').evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow, 'タブの列がスクロールする').toBeGreaterThan(0);
    await expectRightOfTabs(page, RUN);
    await expect(page.locator(STOP)).toBeHidden();

    await app.switchToTab(first);
    const run = await startRun(page);
    await expectRightOfTabs(page, STOP);
    await expectRightOfTabs(page, RUN);
    await page.locator(STOP).click();
    expect(await waitOutcome(page, run, 30_000)).toBe('aborted');
    await expect(page.locator(STOP)).toBeHidden();
  });
}

test('the run button runs once per Space or Ctrl+Enter, and keys pressed on it are not recorded (#1397)', async ({
  page,
}) => {
  const app = await openJavaScript(page, 'console.log(1);');
  for (const [index, key] of ['Space', 'Control+Enter'].entries()) {
    await page.locator(RUN).focus();
    await page.keyboard.press(key);
    await expect(page.locator('#xterm-container')).toHaveAttribute('data-exec-run', String(index + 1));
    expect(await waitOutcome(page, index + 1, 30_000)).toBe('success');
  }
  await page.locator(RUN).focus();
  await page.keyboard.type('xyz');

  await app.waitForSynced();
  const events = [...(await readAllProofEvents(await app.exportAllTabs())).values()][0]!;
  expect(events.filter(({ type }) => type === 'codeExecution').length, '実行を読めている').toBeGreaterThan(0);
  const keys = events.flatMap(({ type, data }) =>
    type === 'keyDown' || type === 'keyUp' ? [(data as unknown as { key: string }).key] : []
  );
  expect(keys.filter((key) => /^(x|y|z| |Enter|Control)$/.test(key))).toEqual([]);
});
