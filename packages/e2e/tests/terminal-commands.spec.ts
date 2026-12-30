import { test, expect } from '@playwright/test';
import { CLASS_POLICY_PRESETS, encodeClassPackage } from '@typedcode/shared';
import { EditorApp, readAllProofEvents, readProofEvents } from './helpers/app.js';
import { TERMINAL } from './helpers/cExecution.js';
import { failClangFetch, runUntilClangFetchFails } from './helpers/clangFetchFailure.js';
import { deleteFile } from './helpers/explorer.js';
import { activeTabId, addNamedTab, nameActiveTab, saveProgramSources } from './helpers/programSources.js';
import { saveRunArgs, showTerminal } from './helpers/runArgs.js';
import { expectRunFileCounts, setRunFiles, textFile } from './helpers/runFiles.js';
import { classPackageFile, loadClassPackage, waitDialogOpen } from './helpers/scenario.js';
import {
  recordedRuns,
  runTerminalCommand,
  terminalInputs,
  terminalRows,
  waitForPrompt,
} from './helpers/terminalCommands.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';

/**
 * C のタブのターミナルでコマンドを打つ (#1619) うち、実行系 (clang) を取らずに確かめられる部分。
 *
 * コマンド行が出る場面 (C のタブだけ)・作業フォルダの中身 (自由利用は開いているファイルの全部、授業は表示中の問題の
 * ファイルと教材だけ)・タブのソースを書き換えない / 消さないこと・打った行の記録・実行ボタンの打つ行 (#1628) を見る。試験で出ないことは
 * `exam-language.spec.ts`、`gcc` と `./main` は `code-execution-c-terminal-commands.spec.ts` (`@nightly`)。
 */

const MAIN = 'int main(void) { return 0; }\n';

test('C のタブにだけコマンド行が出て、ほかの言語のタブから戻ると、また打てる (#1619)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await showTerminal(page);
  await waitForPrompt(page);
  expect(await runTerminalCommand(page, 'echo hello')).toEqual(['hello']);

  const c = await activeTabId(app);
  await app.addTab();
  await app.setLanguage('python');
  await expect(page.locator(TERMINAL)).not.toHaveAttribute('data-shell-state', /.*/);

  await app.switchToTab(c);
  await waitForPrompt(page);
  expect(await runTerminalCommand(page, 'pwd')).toEqual(['/workspace']);
});

test('ls は開いているファイルと入力ファイルを出し、rm は入力ファイルを消して、タブのソースは消さない (#1619)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await nameActiveTab(app, await activeTabId(app), 'main.c', MAIN);
  const add = await addNamedTab(app, 'add.h', 'int add(int a, int b);\n');
  await setRunFiles(page, [textFile('in.txt', '1 2\n')]);
  await showTerminal(page);

  expect(await runTerminalCommand(page, 'ls -1')).toEqual(['add.h', 'in.txt', 'main.c']);
  expect(await runTerminalCommand(page, 'cat add.h in.txt')).toEqual(['int add(int a, int b);', '1 2']);

  // タブのソースは消えず、理由が出て、失敗の値が $? に入る
  expect((await runTerminalCommand(page, 'rm main.c')).join('')).toContain('main.c');
  expect(await runTerminalCommand(page, 'echo $?')).toEqual(['1']);
  expect((await app.tabs()).map(({ filename }) => filename)).toEqual(['main.c', 'add.h']);

  expect(await runTerminalCommand(page, 'rm in.txt')).toEqual([]);
  await expectRunFileCounts(page, { inputs: 0 });
  // タブを消すと、作業フォルダからも消える
  await deleteFile(app, add);
  expect(await runTerminalCommand(page, 'ls -1')).toEqual(['main.c']);
});

test('打ったコマンドは terminalInput として残り、実行もソースの編集も記録されず、Pure Typing のまま (#1619)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int x;');
  await showTerminal(page);
  await runTerminalCommand(page, 'ls');
  await runTerminalCommand(page, './main');
  expect(await runTerminalCommand(page, 'echo $?')).toEqual(['127']);

  const zip = await app.exportAllTabs();
  const events = await readProofEvents(zip);
  expect(terminalInputs(events)).toEqual(['ls', './main', 'echo $?']);
  expect(recordedRuns(events)).toEqual([]);
  expect((await app.snapshot()).tabs.map(({ content }) => content)).toEqual(['int x;']);

  const result = runVerifyCliWithVerdicts(zip, ['--mode', 'fast']);
  expect(result.exitCode, result.stdout + result.stderr).toBe(0);
  expect(result.verdicts.map(({ assurance }) => assurance.provenance.pureTyping)).toEqual([true]);
});

test('実行ボタンは、選んだソースと引数を並べた gcc と ./main の 1 行を打つ。打った入力としては記録しない (#1628)', async ({
  page,
}) => {
  // 実行系は取らず、gcc が始まって失敗するところまでを見る
  const delivery = await failClangFetch(page);
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const main = await activeTabId(app);
  await nameActiveTab(app, main, 'main.c', MAIN);
  const add = await addNamedTab(app, 'add.c', 'int add(int a, int b) { return a + b; }\n');
  await app.switchToTab(main);
  await saveProgramSources(page, [add]);
  await saveRunArgs(page, ['10', "it's a pen"]);

  await runUntilClangFetchFails(app, main);
  await waitForPrompt(page);
  const line = `gcc -Wall main.c add.c -o main && ./main 10 'it'\\''s a pen'`;
  expect(await terminalRows(page)).toContain(`$ ${line}`);

  // ↑ で呼び出した行を Enter で動かすと、打った入力として残る
  await page.locator('#xterm-container .xterm-helper-textarea').focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(async () => (await terminalRows(page)).at(-1)).toBe(`$ ${line}`);
  await page.keyboard.press('Enter');
  await expect.poll(() => delivery.requests).toBe(2);
  await page.locator('#clang-loading-overlay [data-action="back"]').click();
  await waitForPrompt(page);

  await app.waitForSynced();
  const [events = []] = (await readAllProofEvents(await app.exportAllTabs())).values();
  expect(terminalInputs(events)).toEqual([line]);
  const sources = [{ path: 'main.c' }, { path: 'add.c' }].map((source) => expect.objectContaining(source));
  expect(recordedRuns(events)).toEqual([
    expect.objectContaining({ phase: 'start', sources }),
    expect.objectContaining({ phase: 'result', outcome: 'error' }),
    expect.objectContaining({ phase: 'start', sources }),
    expect.objectContaining({ phase: 'result', outcome: 'error' }),
  ]);
  await delivery.close();
});

test('授業では、表示中の問題のファイルと教材だけが見え、教材は消せない (#1619)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openModeFresh('assignment', { waitReady: false });
  await waitDialogOpen(app, 'welcome');
  const problem = (problemId: string) => ({
    problemId,
    statement: `# ${problemId}`,
    starter: { filename: `${problemId}.c`, language: 'c', content: `/* ${problemId} */\n` },
  });
  const pack = encodeClassPackage({
    classId: 'e2e-terminal-1619',
    allowed: { languages: ['c'] },
    policy: CLASS_POLICY_PRESETS['take-home'],
    bundle: { schema: 'tcexam-exam/1', problems: [problem('p1'), problem('p2')] },
    materials: [{ problemId: 'p1', path: 'input.txt', bytes: new TextEncoder().encode('10\n') }],
  });
  await loadClassPackage(app, { ...classPackageFile(), buffer: Buffer.from(pack) });
  await showTerminal(page);
  const tabOf = async (name: string) => (await app.tabs()).find(({ filename }) => filename === name)!.id;

  await app.switchToTab(await tabOf('p1.c'));
  expect(await runTerminalCommand(page, 'ls -1')).toEqual(['input.txt', 'p1.c']);
  expect((await runTerminalCommand(page, 'rm input.txt')).join('')).toContain('input.txt');
  expect(await runTerminalCommand(page, 'cat input.txt p1.c')).toEqual(['10', '/* p1 */']);
  await app.switchToTab(await tabOf('p2.c'));
  expect(await runTerminalCommand(page, 'ls -1')).toEqual(['p2.c']);
});
