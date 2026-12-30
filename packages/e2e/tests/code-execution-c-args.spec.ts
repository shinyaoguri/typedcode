import { test, expect, type Page } from '@playwright/test';
import { EditorApp, readAllProofEvents } from './helpers/app.js';
import {
  FIRST_RUN_TIMEOUT_MS,
  TERMINAL,
  replaceLines,
  runAndWait,
  startRun,
  terminalText,
  waitOutcome,
} from './helpers/cExecution.js';
import { saveRunArgs } from './helpers/runArgs.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * プログラムの引数 (#712) を実物の C (Wasmer + clang) に渡す nightly 検査。
 *
 * - 引数は `argv[1]` 以降にそのまま渡る (空白・日本語・空文字列も 1 つの引数。シェルの解釈はしない)。`argv[0]` はプログラムの名前 (`Untitled-1.c` なら `Untitled-1`)
 * - 引数が無ければ従来どおり argc = 1
 * - 引数はタブごとで、2 つのタブを交互に実行しても混ざらない
 * - 実行中に引数を編集しても、その run には効かない (次の run から効く)
 * - 引数は proof に記録せず、引数を渡した実行を含む export も verify-cli (fast) を通る
 *
 * 実行系を外部の配信物から取るので `@nightly` (code-execution-c-stdout.spec.ts と同じ扱い)。実行の状態は
 * 状態契約 (`data-exec-*` / `data-stdin-state` / `data-run-args-count`) で読み、ターミナルからは利用者のコードが
 * 出した文字列だけを読む。ダイアログの操作は `helpers/runArgs.ts`。
 */

test.describe.configure({ timeout: 360_000 });

const PRINT_ARGS = [
  '#include <stdio.h>',
  'int main(int argc, char **argv) {',
  '    printf("argc=%d\\n", argc);',
  '    for (int i = 0; i < argc; i++) printf("[%s]\\n", argv[i]);',
  '}',
];

/** stdin の EOF まで待ってから引数を出す (実行中に引数を編集するため) */
const PRINT_ARGS_AFTER_EOF = [
  '#include <stdio.h>',
  'int main(int argc, char **argv) {',
  '    while (getchar() != EOF) {}',
  '    printf("argc=%d\\n", argc);',
  '    for (int i = 0; i < argc; i++) printf("[%s]\\n", argv[i]);',
  '}',
];

const terminalLines = async (page: Page) => (await terminalText(page)).split('\n').map((l) => l.trim());

/** ターミナルの `argc=` 以降の、プログラムが出した行 */
async function programOutput(page: Page): Promise<string[]> {
  const lines = await terminalLines(page);
  // Run はターミナルを消さないので、最後の run の行を選ぶ
  const start = lines.map((l) => l.startsWith('argc=')).lastIndexOf(true);
  if (start < 0) return [];
  const argc = Number(lines[start]!.slice('argc='.length));
  return lines.slice(start, start + 1 + argc);
}

async function activeTabId(app: EditorApp): Promise<string> {
  return (await app.tabs()).find((t) => t.active)!.id;
}

test('c: @nightly 引数は argv[1] 以降にそのまま渡り、無ければ argc = 1。proof に記録せず export は verify-cli (fast) を通る (#712)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await replaceLines(app, PRINT_ARGS);

  expect(await runAndWait(page), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(() => programOutput(page)).toEqual(['argc=1', '[Untitled-1]']);

  await saveRunArgs(page, ['hello world', '日本語', '']);
  expect(await runAndWait(page, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(() => programOutput(page)).toEqual(['argc=4', '[Untitled-1]', '[hello world]', '[日本語]', '[]']);

  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const events = [...(await readAllProofEvents(zipPath)).values()].flat();
  expect(JSON.stringify(events)).not.toContain('hello world');
  const result = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
});

test('c: @nightly 2 つのタブの引数は、交互に実行しても混ざらない (#712)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const tabA = await activeTabId(app);
  await replaceLines(app, PRINT_ARGS);
  await saveRunArgs(page, ['A']);

  await app.addTab();
  const tabB = await activeTabId(app);
  await replaceLines(app, PRINT_ARGS);
  await saveRunArgs(page, ['B1', 'B2']);

  await app.switchToTab(tabA);
  expect(await runAndWait(page), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(() => programOutput(page)).toEqual(['argc=2', '[Untitled-1]', '[A]']);

  await app.switchToTab(tabB);
  expect(await runAndWait(page, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(() => programOutput(page)).toEqual(['argc=3', '[Untitled-2]', '[B1]', '[B2]']);

  await app.switchToTab(tabA);
  expect(await runAndWait(page, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(() => programOutput(page)).toEqual(['argc=2', '[Untitled-1]', '[A]']);
});

test('c: @nightly 実行中に引数を編集しても、その run には効かず、次の run から効く (#712)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await replaceLines(app, PRINT_ARGS_AFTER_EOF);
  await saveRunArgs(page, ['before']);

  const run = await startRun(page);
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: FIRST_RUN_TIMEOUT_MS });
  await saveRunArgs(page, ['after', 'x']);
  await page.locator('#stdin-eof-btn').click();
  expect(await waitOutcome(page, run, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(() => programOutput(page)).toEqual(['argc=2', '[Untitled-1]', '[before]']);

  const next = await startRun(page);
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-stdin-state', 'open', { timeout: 60_000 });
  await page.locator('#stdin-eof-btn').click();
  expect(await waitOutcome(page, next, 60_000), `terminal:\n${await terminalText(page)}`).toBe('success');
  await expect.poll(() => programOutput(page)).toEqual(['argc=3', '[Untitled-1]', '[after]', '[x]']);
});
