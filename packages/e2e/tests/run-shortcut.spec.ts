import { devices, expect, test, type Page } from '@playwright/test';
import { readProofEvents } from './helpers/app.js';
import { ClipboardEditor } from './helpers/clipboardEditor.js';

/**
 * Ctrl+Enter の実行が、コードと編集の記録を変えない (#1309)。
 *
 * Windows / Linux の Monaco は Ctrl+Enter を「下に行を挿入」に割り当てていて、実行のたびに空行が入っていた。Monaco は OS を
 * UA で決めるので、Windows (既定の `Desktop Chrome`) と macOS の両方の UA で見る。
 */

const CODE = 'var a = 1;';
const TERMINAL = '#xterm-container';

const MACOS_USER_AGENT = devices['Desktop Chrome'].userAgent.replace(/\(.*?\)/, '(Macintosh; Intel Mac OS X 10_15_7)');

/** Ctrl+Enter を 1 回押し、`run` 回目の実行が終わるのを待つ */
async function pressRunShortcut(page: Page, run: number): Promise<void> {
  await page.keyboard.press('Control+Enter');
  const terminal = page.locator(TERMINAL);
  await expect(terminal).toHaveAttribute('data-exec-run', String(run));
  await expect(terminal).toHaveAttribute('data-exec-state', 'idle', { timeout: 30_000 });
  await expect(terminal).toHaveAttribute('data-exec-outcome', 'success');
}

for (const [os, userAgent] of [
  ['Windows', devices['Desktop Chrome'].userAgent],
  ['macOS', MACOS_USER_AGENT],
] as const) {
  test.describe(`${os} の UA`, () => {
    test.use({ userAgent });

    test('Ctrl+Enter は本文を変えずに 1 回だけ実行し、打鍵は記録に残る (#1309)', async ({ page }) => {
      const editor = await ClipboardEditor.open(page, 'typing-proof@2');
      const { app } = editor;
      await app.setLanguage('javascript');
      await app.typeCode(CODE);
      await editor.expectCode(CODE);

      await pressRunShortcut(page, 1);
      await editor.expectCode(CODE);

      // エディタの外。ボタンは Enter でも押されるので、実行が 2 回にならないことも分かる
      await page.locator('#run-code-btn').focus();
      await pressRunShortcut(page, 2);
      await editor.expectCode(CODE);

      await app.focusEditor();
      await app.waitForSynced();
      const events = await readProofEvents(await app.exportAllTabs());
      expect(events.filter(({ type }) => type === 'contentChange').map(({ data }) => data)).toEqual([...CODE]);
      const starts = events.filter(
        ({ type, data }) => type === 'codeExecution' && (data as { phase?: string }).phase === 'start'
      );
      expect(starts).toHaveLength(2);
      const shortcuts = events.filter(({ type, data }) => {
        const key = data as { key?: string; modifiers?: { ctrl?: boolean } } | null;
        return type === 'keyDown' && key?.key === 'Enter' && key.modifiers?.ctrl === true;
      });
      expect(shortcuts, 'the shortcut pressed in the code stays in the proof').toHaveLength(1);
    });
  });
}
