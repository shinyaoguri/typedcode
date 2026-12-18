import { readFile } from 'node:fs/promises';
import { test, expect, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { isProofExportFilename } from '@typedcode/shared';
import { EditorApp, listZipEntries, readAllProofEvents } from './helpers/app.js';
import { startRun, waitOutcome } from './helpers/cExecution.js';
import { ClangDelivery } from './helpers/clangDelivery.js';
import {
  activeTabId,
  addNamedTab,
  closeProgramSourcesDialog,
  nameActiveTab,
  openProgramSourcesDialog,
  PROGRAM_SOURCES_BUTTON as BUTTON,
  PROGRAM_SOURCES_DIALOG as DIALOG,
  programSourceCandidates,
  runSourcesInZip,
  saveProgramSources,
} from './helpers/programSources.js';
import { showTerminal } from './helpers/runArgs.js';
import { loadClassPackage, waitDialogOpen } from './helpers/scenario.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * 一緒にコンパイルするファイル (#713 / ADR-0066) の画面: ターミナルの見出しの「ソース」ボタン (`#program-sources-btn`) と
 * ダイアログ (`[data-dialog="program-sources"]`)、C のヘッダのタブの名前。実物の C を動かさずに確かめられる範囲
 * (実行は `@nightly` の code-execution-c-multi-source.spec.ts)。
 *
 * - ボタンは自由利用でだけ出て、授業・課題では `hidden` のまま
 * - 入口になれるのは C の `.c` のタブだけ (Python のタブと `.h` のタブでは押せない)。候補はほかの C のタブだけ
 * - 選んだタブは入口のタブごとにタブの ID で保存され、数がボタンに出て、リロードしても同じタブの集合が残る
 * - C のタブを `add.h` と改名するとヘッダとして `data-filename` が `add.h` になり、export の ZIP のソースも `add.h`
 *   (`add.h.c` にならない) で、verify-cli が全 proof を通し、提出物の照合も一致する
 * - 名前の検査に引っかかる集合の実行は、始めずに断る (通知 `program-sources-rejected`。run の番号は進まない)
 * - 実行の start の `sources` は各ファイルのタブの proof のチェーンの根を持ち、同じ名前の集合 (`main.c`・`add.c`・
 *   `add.h`) を 2 組実行して export しても (ZIP では 2 組目が `main_1.c`・`add_1.c`・`add_1.h`)、根と ZIP の proof の
 *   `typingProofData.initialEventChainHash` を突き合わせて対のソース (#293 の照合) を引くと、それぞれの組のソースになる
 * - 選択を保存した入口を `.h` に改名すると、ボタンの数は 0 になり、実行は選択を無視してそのタブだけで始まる (断らない。
 *   start に `sources` は無い)。選択は消さないので、`.c` に戻すとまた数える
 *
 * 実行を見るテストは clang の bundle の取得を `helpers/clangDelivery.ts` で 503 にする (外部の配信に出ない)。start は
 * 実行系の初期化 (取得) の前に記録されるので、run は取得の失敗 (`error`) で終わっても start は proof に残る。
 *
 * 状態は状態契約 (`data-program-sources-*`・ダイアログの `data-entry-tab-id` / `data-tab-id`・タブの `data-filename`・
 * `data-exec-*`・読み込みの表示の `data-clang-failure`) で読み、翻訳テキストに依存しない。
 */

const MAIN = '#include "add.h"\nint main(void) { return add(2, 3) == 5 ? 0 : 1; }\n';
const ADD_C = '#include "add.h"\nint add(int a, int b) { return a + b; }\n';
const ADD_H = 'int add(int a, int b);\n';

/** casual で、最初のタブを main.c にし、add.c と add.h のタブを足す。ID を返す (アクティブは add.h) */
async function openWithAddExample(app: EditorApp): Promise<{ main: string; addC: string; addH: string }> {
  await app.openCasualFresh();
  await showTerminal(app.page);
  const main = await activeTabId(app);
  await nameActiveTab(app, main, 'main.c', MAIN);
  const addC = await addNamedTab(app, 'add.c', ADD_C);
  const addH = await addNamedTab(app, 'add.h', ADD_H);
  return { main, addC, addH };
}

const CLANG_OVERLAY = '#clang-loading-overlay';

/**
 * clang の bundle の取得を 503 にする (`ClangDelivery`)。C の run は取得の失敗で `error` に終わるが、start は取得の前に
 * 記録される。ページを開く前に呼ぶ
 */
async function failClangFetch(page: Page): Promise<ClangDelivery> {
  const delivery = await ClangDelivery.start(page);
  delivery.respondWith({ status: 503 });
  return delivery;
}

/**
 * タブ `entry` で実行し、run が clang の取得の失敗で `error` に終わるまで待って、失敗の表示を「編集に戻る」で閉じる。
 * run の番号を返す
 */
async function runUntilClangFetchFails(app: EditorApp, entry: string): Promise<number> {
  await app.switchToTab(entry);
  const run = await startRun(app.page);
  expect(await waitOutcome(app.page, run, 60_000)).toBe('error');
  await expect(app.page.locator(CLANG_OVERLAY)).toHaveAttribute('data-clang-failure', 'http');
  await app.page.locator(`${CLANG_OVERLAY} [data-action="back"]`).click();
  await expect(app.page.locator(CLANG_OVERLAY)).toBeHidden();
  return run;
}

test('the sources button is offered only in casual, and stays hidden in the class and assignment modes (#713)', async ({
  browser,
}) => {
  for (const mode of ['casual', 'class', 'assignment'] as const) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const app = new EditorApp(page);
    if (mode === 'casual') await app.openCasualFresh();
    else {
      await app.openModeFresh(mode, { waitReady: false, ...(mode === 'class' ? { screenShare: 'share' } : {}) });
      await waitDialogOpen(app, 'welcome');
      await loadClassPackage(app);
    }

    await showTerminal(page);
    await expect(page.locator('#run-files-btn'), mode).toBeVisible({ visible: mode === 'casual' });
    await expect(page.locator(BUTTON), mode).toBeVisible({ visible: mode === 'casual' });
    if (mode !== 'casual') await expect(page.locator(BUTTON), mode).toHaveAttribute('hidden', '');
    await context.close();
  }
});

test('the sources button is enabled only on a C source tab, and the dialog lists only the other C tabs (#713)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  const { main, addC, addH } = await openWithAddExample(app);
  await app.addTab();
  const python = await activeTabId(app);
  await app.setLanguage('python');

  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-supported', 'false');
  await expect(page.locator(BUTTON)).toBeDisabled();
  await app.switchToTab(addH);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-supported', 'false');
  await expect(page.locator(BUTTON)).toBeDisabled();

  await app.switchToTab(main);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-supported', 'true');
  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-count', '0');
  await openProgramSourcesDialog(page);
  await expect(page.locator(DIALOG)).toHaveAttribute('data-entry-tab-id', main);
  expect(await programSourceCandidates(page)).toEqual([
    { tabId: addC, name: 'add.c', checked: false },
    { tabId: addH, name: 'add.h', checked: false },
  ]);
  expect((await programSourceCandidates(page)).map((c) => c.tabId)).not.toContain(python);
  await closeProgramSourcesDialog(page, 'cancel');
  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-count', '0');
});

test('the chosen tabs are kept per entry tab by tab id, counted on the button, and survive a reload (#713)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  const { main, addC, addH } = await openWithAddExample(app);

  await app.switchToTab(main);
  await saveProgramSources(page, [addC, addH]);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-count', '2');
  // 集合は入口ごと: add.c を入口にすると、何も選んでいない
  await app.switchToTab(addC);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-count', '0');
  // 選んだタブの言語を C 以外にすると数から外れ、戻すとまた数える (集合は ID で持ち、実行の時点で引き直す)
  await app.switchToTab(addH);
  await app.setLanguage('cpp');
  await app.switchToTab(main);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-count', '1');
  await app.switchToTab(addH);
  await app.setLanguage('c');

  await app.reloadAndResume();
  await showTerminal(page);
  await app.switchToTab(main);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-count', '2');
  await openProgramSourcesDialog(page);
  expect(await programSourceCandidates(page)).toEqual([
    { tabId: addC, name: 'add.c', checked: true },
    { tabId: addH, name: 'add.h', checked: true },
  ]);
  await closeProgramSourcesDialog(page, 'cancel');
});

test('a C tab renamed to add.h is a header: data-filename and the export ZIP keep add.h, and verify-cli passes with matching sources (#713)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  const { addH } = await openWithAddExample(app);

  expect((await app.tabs()).find((tab) => tab.id === addH)).toMatchObject({ filename: 'add.h', language: 'c' });
  expect(await app.visibleTabNames()).toEqual(['main.c', 'add.c', 'add.h']);
  await app.expectConsistent();

  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const entries = await listZipEntries(zipPath);
  const sources = entries.filter((name) => !isProofExportFilename(name) && /\.[ch](\.c)?$/.test(name));
  expect(sources.sort()).toEqual(['add.c', 'add.h', 'main.c']);
  expect(entries).not.toContain('add.h.c');
  // ZIP の add.h はヘッダのタブの中身 (行末の空白はエディタの自動インデントが足しうるので比べない)
  const zip = await JSZip.loadAsync(await readFile(zipPath));
  expect((await zip.file('add.h')?.async('string'))?.trim()).toBe(ADD_H.trim());
  expect(entries.filter(isProofExportFilename)).toHaveLength(3);

  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  const output = result.stdout + result.stderr;
  expect(result.passed, output).toBe(true);
  expect(result.results.map((r) => r.valid)).toEqual([true, true, true]);
  // 提出物の照合 (#293): 3 つのソースがそれぞれの proof の期待名に当たって一致する。孤立ソースの警告も無い
  for (const name of ['main.c', 'add.c', 'add.h']) {
    expect(result.stdout, name).toMatch(new RegExp(`^Source:\\s+${name.replace('.', '\\.')}\\s+MATCH`, 'm'));
  }
  expect(result.stdout).not.toContain('Source file not matched to any proof');
});

test('a run whose chosen names collide is refused before it starts and is not recorded (#713)', async ({ page }) => {
  const app = new EditorApp(page);
  const { main } = await openWithAddExample(app);
  // 入口と大文字・小文字だけが違う名前は、sandbox で同じファイルになるので断る (duplicate-path)
  const twin = await addNamedTab(app, 'MAIN.c', ADD_C);
  await app.switchToTab(main);
  await saveProgramSources(page, [twin]);

  await page.locator('#run-code-btn').click();
  await expect(page.locator('#block-notification')).toHaveAttribute('data-notice', 'program-sources-rejected');

  // 実行の記録 (start / result) はどのタブの proof にも無く、run の番号も付かない (run が始まっていない)
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const executions = [...(await readAllProofEvents(zipPath)).values()].flat().filter((e) => e.type === 'codeExecution');
  expect(executions).toEqual([]);
  expect(await page.locator('#xterm-container').getAttribute('data-exec-run')).toBeNull();
});

test('the sources of a run carry the chain roots of their tabs, which pick its own set out of an export ZIP that numbers duplicate names (#713)', async ({
  page,
}) => {
  const delivery = await failClangFetch(page);
  const app = new EditorApp(page);
  const first = await openWithAddExample(app);
  const second = {
    main: await addNamedTab(app, 'main.c', MAIN),
    addC: await addNamedTab(app, 'add.c', ADD_C),
    addH: await addNamedTab(app, 'add.h', ADD_H),
  };
  for (const { main, addC, addH } of [first, second]) {
    await app.switchToTab(main);
    await saveProgramSources(page, [addC, addH]);
    await runUntilClangFetchFails(app, main);
  }
  expect(delivery.requests).toBe(2);

  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const entries = await listZipEntries(zipPath);
  expect(entries.filter((name) => !isProofExportFilename(name) && /\.[ch]$/.test(name)).sort()).toEqual([
    'add.c',
    'add.h',
    'add_1.c',
    'add_1.h',
    'main.c',
    'main_1.c',
  ]);
  const result = runVerifyCliWithResult(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  expect(result.results.map((r) => r.valid)).toEqual([true, true, true, true, true, true]);

  // 記録された名前は 2 つの実行で同じ (名前だけでは ZIP のどちらの組かが決まらない)。根で引くと、それぞれの組になる
  expect(await runSourcesInZip(zipPath)).toEqual({
    'main.c': [{ paths: ['main.c', 'add.c', 'add.h'], zipSources: ['main.c', 'add.c', 'add.h'] }],
    'main_1.c': [{ paths: ['main.c', 'add.c', 'add.h'], zipSources: ['main_1.c', 'add_1.c', 'add_1.h'] }],
  });
  await delivery.close();
});

test('an entry renamed to a header runs alone, ignoring but keeping the tabs chosen for it (#713)', async ({
  page,
}) => {
  const delivery = await failClangFetch(page);
  const app = new EditorApp(page);
  const { main, addC, addH } = await openWithAddExample(app);
  await app.switchToTab(main);
  await saveProgramSources(page, [addC, addH]);

  await nameActiveTab(app, main, 'main.h', MAIN);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-supported', 'false');
  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-count', '0');

  // 断らずに run が始まる (番号が進み、取得の失敗で終わる)
  const run = await runUntilClangFetchFails(app, main);
  expect(run).toBe(1);
  await expect(page.locator('#block-notification')).not.toHaveAttribute('data-notice', 'program-sources-rejected');

  // 選択は消えていない: .c に戻すとまた数える
  await nameActiveTab(app, main, 'main.c', MAIN);
  await expect(page.locator(BUTTON)).toHaveAttribute('data-program-sources-count', '2');

  // start は入口の proof にだけあり、sources を持たない (単一ファイルの実行)
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  const starts = [...(await readAllProofEvents(zipPath)).entries()].map(([name, events]) => [
    name,
    events
      .filter((e) => e.type === 'codeExecution' && (e.data as { phase?: string }).phase === 'start')
      .map((e) => e.data),
  ]);
  expect(starts).toEqual([
    ['main_proof.json', [{ phase: 'start', filename: 'main.h', language: 'c' }]],
    ['add_proof.json', []],
    ['add_proof_1.json', []],
  ]);
  await delivery.close();
});
