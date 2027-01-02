import { expect, type Page, test } from '@playwright/test';
import { CLASS_POLICY_PRESETS } from '@typedcode/shared';
import { EditorApp, readAllProofEvents } from './helpers/app.js';
import { FIRST_RUN_TIMEOUT_MS, startRun, TERMINAL, waitOutcome } from './helpers/cExecution.js';
import {
  capabilityContract,
  classPackageFile,
  contractOf,
  loadClassPackage,
  sampleClassPackage,
  waitDialogOpen,
} from './helpers/scenario.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * C の授業の 1 コマを、本番ビルドで通す (#717 の条件 4): 教室の方針 (`classroom`) の教材を開く → 行の入力を待つプログラムを
 * 実行 → 無限ループを停止 → 直して再実行 → 提出の ZIP → verify-cli。続けて通信を切り、停止と再実行と ZIP の保存が
 * 続けられ、その ZIP も検証を通ること、通信が戻った後の ZIP も通ることを見る。
 *
 * 通信が無いときに ZIP を保存できるのは、教室の方針 (`preExportBestEffort`) だけ。持ち帰りの方針と `/casual` は、書き出しの
 * 前の人間認証を待つ (#444 の決定。`fault-turnstile.spec.ts`)。保存の失敗とコードの救出は `fault-storage*.spec.ts`、コンパイラの
 * 取得の失敗と再試行は `c-runtime-progress.spec.ts` が dev サーバで見るので、ここでは繰り返さない。
 *
 * clang の bundle を外部から取るので `@nightly`。`page.route` はブラウザのキャッシュを切り、停止後の再実行に要る部品 (#1469) を
 * 使い回せなくするので、ここでは使わない。dist に dev フックは無く、コードは打鍵で入れる。
 */

/** 教室の方針。本番ビルドの設定は画面共有の自動の許可を持たないので、撮影だけ外す */
const POLICY = { ...CLASS_POLICY_PRESETS.classroom, screenshots: false };

const terminal = (page: Page) => page.locator(TERMINAL);

/** 数を 1 行読んで 2 倍を出すプログラム。`loop` なら、出した後に止まらない (学生の書き間違い)。1 行なのは自動インデントを避けるため */
const program = (label: string, loop = false) =>
  'char *fgets(char *,int,void *);extern void *const stdin;int atoi(const char *);int printf(const char *,...);' +
  'int main(void){char buf[64];printf("number? ");if(!fgets(buf,sizeof buf,stdin))return 1;' +
  `printf("${label}=%d\\n",atoi(buf)*2);${loop ? 'for(;;);' : ''}return 0;}`;

async function typeProgram(app: EditorApp, code: string): Promise<void> {
  await app.focusEditor();
  await app.page.keyboard.press(`${await app.monacoModifier()}+A`);
  await app.page.keyboard.press('Delete');
  await app.page.keyboard.type(code);
}

/** 入力待ちになってから、ターミナルに 1 行打つ */
async function answer(page: Page, line: string, timeout = 60_000): Promise<void> {
  await expect(terminal(page)).toHaveAttribute('data-stdin-state', 'open', { timeout });
  await terminal(page).click();
  await page.keyboard.type(line);
  await page.keyboard.press('Enter');
}

/** 無限ループのプログラムを動かし、出力が出てから止める */
async function runLoopAndStop(app: EditorApp, label: string, input: string, output: string): Promise<void> {
  const { page } = app;
  await typeProgram(app, program(label, true));
  const run = await startRun(page);
  await answer(page, input, FIRST_RUN_TIMEOUT_MS);
  await expect(terminal(page).locator('.xterm-rows')).toContainText(output);
  await page.locator('#stop-code-btn').click();
  expect(await waitOutcome(page, run, 15_000)).toBe('aborted');
}

/** 直したプログラムを動かし、正常に終わることを見る */
async function runFixed(app: EditorApp, label: string, input: string, output: string): Promise<void> {
  const { page } = app;
  await typeProgram(app, program(label));
  const run = await startRun(page);
  await answer(page, input);
  expect(await waitOutcome(page, run, 60_000)).toBe('success');
  await expect(terminal(page).locator('.xterm-rows')).toContainText(output);
}

/** 提出の ZIP を書き出して verify-cli に通し、記録に残った実行の結果と、打った行を返す */
async function submit(app: EditorApp): Promise<{ outcomes: unknown[]; inputs: string[] }> {
  await app.waitForSynced();
  const zip = await app.exportAllTabs();
  const cli = runVerifyCli(zip, ['--mode', 'fast']);
  expect(cli.exitCode, `${cli.stdout}${cli.stderr}`).toBe(0);
  const events = [...(await readAllProofEvents(zip)).values()].flat();
  return {
    outcomes: events
      .filter((e) => e.type === 'codeExecution')
      .map((e) => (e.data as { outcome?: string }).outcome)
      .filter((outcome) => outcome !== undefined),
    // 行は description の「ラベル: 」の後ろに入る
    inputs: events.filter((e) => e.type === 'terminalInput').map((e) => String(e.description).replace(/^.*?: /, '')),
  };
}

test('production build: @nightly 授業の C で、入力・停止・直して再実行・提出の往復が、通信が切れている間も続く (#717)', async ({
  page,
  context,
}) => {
  test.setTimeout(480_000);
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  const app = new EditorApp(page);
  await app.openModeFresh('class', { screenShare: 'optOut', waitReady: false });
  await waitDialogOpen(app, 'welcome');
  await loadClassPackage(app, classPackageFile({ ...sampleClassPackage(), policy: POLICY }));
  expect(await capabilityContract(page)).toEqual(contractOf(POLICY));

  await runLoopAndStop(app, 'draft', '21', 'draft=42');
  await runFixed(app, 'fixed', '21', 'fixed=42');
  const online = await submit(app);
  expect(online.outcomes).toEqual(['aborted', 'success']);
  expect(online.inputs).toEqual(['21', '21']);

  await context.setOffline(true);
  await runLoopAndStop(app, 'offline', '5', 'offline=10');
  await runFixed(app, 'resumed', '6', 'resumed=12');
  expect((await submit(app)).outcomes).toEqual(['aborted', 'success', 'aborted', 'success']);

  await context.setOffline(false);
  expect(await runAndWaitWithInput(app, '7')).toBe('success');
  const last = await submit(app);
  expect(last.outcomes).toEqual(['aborted', 'success', 'aborted', 'success', 'success']);
  expect(last.inputs).toEqual(['21', '21', '5', '6', '7']);
  expect(pageErrors, pageErrors.join('\n')).toEqual([]);
});

/** いまのプログラムをもう一度動かし、1 行答えて終わりまで待つ */
async function runAndWaitWithInput(app: EditorApp, line: string): Promise<string | null> {
  const run = await startRun(app.page);
  await answer(app.page, line);
  return waitOutcome(app.page, run, 60_000);
}

// 一時的 (#1663)。main には入れない
test.afterEach(async ({ page }, info) => {
  const out = await page.evaluate(() => ({
    term: document.querySelector('#xterm-container .xterm-rows')?.textContent,
    code: [...document.querySelectorAll('.monaco-editor .view-line')].map((l) => l.textContent),
    visible: document.visibilityState,
    focus: document.hasFocus(),
  }));
  console.log(`TMPDBG ${info.status} ${JSON.stringify(out)}`);
});
