import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';
import type { ProofEvent } from './app.js';
import { TERMINAL, terminalText } from './cExecution.js';

/**
 * C のタブのターミナルにコマンドを打つ手順 (#1619)。コマンド行の状態は状態契約 (ターミナルのコンテナの
 * `data-shell-state` = `ready` / `busy`) で読み、翻訳テキストに依存しない。
 *
 * `terminal-commands.spec.ts`・`code-execution-c-terminal-commands.spec.ts`・`shots.spec.ts` が使う。
 */

/** 次のコマンドを打てるようになるまで待つ */
export async function waitForPrompt(page: Page, timeout = 15_000): Promise<void> {
  await expect(page.locator(TERMINAL)).toHaveAttribute('data-shell-state', 'ready', { timeout });
}

/** ターミナルに 1 行打って Enter を押す (終わりは待たない) */
export async function typeTerminalLine(page: Page, line: string): Promise<void> {
  await page.locator(`${TERMINAL} .xterm-helper-textarea`).focus();
  await page.keyboard.type(line);
  await page.keyboard.press('Enter');
}

/**
 * コマンドを 1 行打ち、終わるまで待って、画面に出た行 (行末の空白を除く。打った行と次の `$` は除く) を返す。
 * 先に Ctrl+L で画面を消すので、前のコマンドの出力は混ざらない。見えている行しか読めないので、出力が 10 行を超える
 * コマンドは、先に `enlargeTerminal` で広げる
 */
export async function runTerminalCommand(page: Page, line: string, timeout = 15_000): Promise<string[]> {
  await waitForPrompt(page, timeout);
  await page.locator(`${TERMINAL} .xterm-helper-textarea`).focus();
  await page.keyboard.press('Control+L');
  await expect.poll(() => terminalRows(page)).toEqual(['$']);
  await typeTerminalLine(page, line);
  // 打った行の下に、次の `$` が出るまで
  await expect
    .poll(
      async () => {
        const rows = await terminalRows(page);
        return rows.length > 1 && rows.at(-1) === '$' ? rows[0] : rows;
      },
      { timeout }
    )
    .toBe(`$ ${line}`);
  await waitForPrompt(page, timeout);
  return (await terminalRows(page)).slice(1, -1);
}

/** 見えている行 (行末の空白と、最後の空行を除く) */
export async function terminalRows(page: Page): Promise<string[]> {
  return (await terminalText(page))
    .trimEnd()
    .split('\n')
    .map((row) => row.trimEnd());
}

/** 記録したターミナルの入力 (`terminalInput`)。打った文字列は description の `: ` の後ろにある */
export function terminalInputs(events: readonly ProofEvent[]): string[] {
  return events
    .filter(({ type }) => type === 'terminalInput')
    .map((event) => (event as { description?: string }).description ?? '')
    .map((description) => description.slice(description.indexOf(': ') + 2));
}

export interface RecordedRun {
  phase?: string;
  outcome?: string;
  sources?: { path: string }[];
}

/** 記録した実行 (`codeExecution`) の、記録順の一覧 */
export function recordedRuns(events: readonly ProofEvent[]): RecordedRun[] {
  return events.filter(({ type }) => type === 'codeExecution').map(({ data }) => (data ?? {}) as RecordedRun);
}
