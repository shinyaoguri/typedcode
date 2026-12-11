import { test, expect, type Page } from '@playwright/test';
import { EditorApp, listZipEntries, readAllProofEvents, readZipEntryText } from './helpers/app.js';
import { loadExamFixture } from './helpers/examFixture.js';
import { showTerminal } from './helpers/runArgs.js';
import {
  closeRunFiles,
  expectRunFileCounts,
  openRunFiles,
  pickRunFiles,
  RUN_FILES_BUTTON as BUTTON,
  RUN_FILES_DIALOG as DIALOG,
  runFileIssues,
  runFilePaths,
  textFile,
} from './helpers/runFiles.js';
import { clickSettingsItem, loadClassPackage, saveDownload, waitDialogOpen } from './helpers/scenario.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * 実行で使うファイル (#705) の画面: ターミナルの見出しの「ファイル」ボタン (`#run-files-btn`) とダイアログ
 * (`[data-dialog="run-files"]`)。C を動かさずに確かめられる範囲 (実行は `@nightly` の code-execution-c-run-files.spec.ts)。
 *
 * - 追加・一覧・削除ができ、同じ一覧をどのタブでも使う。リロードすると消える
 * - 上限の超過・使えない名前・重複は、一覧を変えずに理由 (`data-reason`) を出す
 * - キーボードだけで追加と削除ができる
 * - ファイルの名前と中身は、ブラウザの保存領域・証明・export の ZIP・救出ファイルに入らず、操作は打鍵として残らない
 * - 授業・課題・試験ではボタンが出ない
 */

const MiB = 1024 * 1024;

test('input files are added, listed and removed, are shared by the tabs, and are gone after a reload (#705)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await showTerminal(page);
  await expectRunFileCounts(page, { inputs: 0, outputs: 0 });

  await openRunFiles(page);
  await pickRunFiles(page, [
    textFile('input.txt', '10\n20\n'),
    textFile('日本語.txt', 'こんにちは'),
    textFile('empty', ''),
  ]);
  await expect.poll(() => runFilePaths(page, 'inputs')).toEqual(['input.txt', '日本語.txt', 'empty']);
  await expect(page.locator(`${DIALOG} li[data-path="input.txt"]`)).toHaveAttribute('data-size', '6');
  await page.locator(`${DIALOG} li[data-path="日本語.txt"] [data-action="remove"]`).click();
  expect(await runFilePaths(page, 'inputs')).toEqual(['input.txt', 'empty']);
  await closeRunFiles(page);

  // 別のタブ・C / C++ でない言語でも同じ一覧を開ける。使われない言語ではその旨を出す
  await app.addTab();
  await app.setLanguage('python');
  await expectRunFileCounts(page, { inputs: 2 });
  await openRunFiles(page);
  await expect(page.locator(DIALOG)).toHaveAttribute('data-run-files-supported', 'false');
  await expect(page.locator(`${DIALOG} [data-role="unsupported"]`)).toBeVisible();
  expect(await runFilePaths(page, 'inputs')).toEqual(['input.txt', 'empty']);
  await closeRunFiles(page);

  await app.reloadAndResume();
  await showTerminal(page);
  await expectRunFileCounts(page, { inputs: 0, outputs: 0 });
});

test('a refused selection leaves the list as it was and gives the reason (#705)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await showTerminal(page);
  await openRunFiles(page);
  await pickRunFiles(page, [textFile('input.txt', '1')]);
  await expect.poll(() => runFilePaths(page, 'inputs')).toEqual(['input.txt']);

  const big = new Uint8Array(16 * MiB);
  for (const [files, issues] of [
    [
      [textFile('ok.txt', ''), textFile('main.c', ''), textFile('output', ''), textFile('a\\b', '')],
      [
        { reason: 'reserved-name', path: 'main.c' },
        { reason: 'output-conflict', path: 'output' },
        { reason: 'backslash', path: 'a\\b' },
      ],
    ],
    [[textFile('INPUT.TXT', '2')], [{ reason: 'duplicate-path', path: 'INPUT.TXT' }]],
    [[{ name: 'big', bytes: new Uint8Array(16 * MiB + 1) }], [{ reason: 'file-too-large', path: 'big' }]],
    // 一覧の 1 バイトと合わせて 32 MiB を 1 バイト超える
    [
      [
        { name: 'half-1', bytes: big },
        { name: 'half-2', bytes: big },
      ],
      [{ reason: 'total-too-large', path: undefined }],
    ],
    [Array.from({ length: 32 }, (_, i) => textFile(`f${i}`, '')), [{ reason: 'too-many-files', path: undefined }]],
  ] as const) {
    await pickRunFiles(page, files);
    await expect.poll(() => runFileIssues(page, 'error')).toEqual(issues);
    expect(await runFilePaths(page, 'inputs')).toEqual(['input.txt']);
  }

  // 断られた後も続けて追加でき、理由は消える
  await pickRunFiles(page, [textFile('next.txt', '')]);
  await expect.poll(() => runFilePaths(page, 'inputs')).toEqual(['input.txt', 'next.txt']);
  await expect(page.locator(`${DIALOG} [data-role="error"]`)).toBeHidden();
});

test('files can be added and removed with the keyboard only, and closing returns to the button (#705)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await showTerminal(page);
  await page.locator(BUTTON).focus();

  await page.keyboard.press('Enter');
  await expect(page.locator(`${DIALOG} [data-action="add"]`)).toBeFocused();
  const choosing = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  const chooser = await choosing;
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles([{ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') }]);
  await expect.poll(() => runFilePaths(page, 'inputs')).toEqual(['a.txt']);

  await page.keyboard.press('Shift+Tab');
  await expect(page.locator(`${DIALOG} [data-action="remove"]`)).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await runFilePaths(page, 'inputs')).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(page.locator(DIALOG)).toHaveCount(0);
  await expect(page.locator(BUTTON)).toBeFocused();
});

/** IndexedDB の全ストア・localStorage・sessionStorage の中身を 1 つの文字列にする */
const storedText = (page: Page): Promise<string> =>
  page.evaluate(async () => {
    const request = <T>(req: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    const parts = [JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })];
    for (const { name } of await indexedDB.databases()) {
      const db = await request(indexedDB.open(name!));
      for (const store of db.objectStoreNames) {
        parts.push(store, JSON.stringify(await request(db.transaction(store).objectStore(store).getAll())));
      }
      db.close();
    }
    return parts.join('\n');
  });

test('the name and the content of a file reach neither the browser storage, the proof ZIP nor the rescue file, and using the dialog is not recorded as typing (#705)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int marker_in_code;');
  await app.waitForSynced();
  await showTerminal(page);
  const before = (await app.snapshot()).tabs[0]!.totalEvents;

  await openRunFiles(page);
  await pickRunFiles(page, [textFile('marker-name.txt', 'marker-content')]);
  await expect.poll(() => runFilePaths(page, 'inputs')).toEqual(['marker-name.txt']);
  // ダイアログの中の打鍵・貼り付けと、ダイアログへのドロップ
  await page.evaluate(() => navigator.clipboard.writeText('marker-clipboard'));
  await page.keyboard.type('abc');
  await page.keyboard.press('ControlOrMeta+V');
  const stayed = await page.locator(`${DIALOG} [data-role="inputs"]`).evaluate((target) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['marker-dropped'], 'marker-dropped.txt'));
    // 既定の動作 (ブラウザがファイルを開く) を止めていれば false が返る
    return !target.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  });
  expect(stayed).toBe(true);
  await closeRunFiles(page);

  await app.typeCode('int after;');
  await app.waitForSynced();
  const stored = await storedText(page);
  expect(stored, '保存領域を読めている').toContain('marker_in_code');
  expect(stored).not.toMatch(/marker-(name|content|clipboard|dropped)/);

  const rescuing = page.waitForEvent('download');
  await clickSettingsItem(page, 'rescue-download-btn');
  const zipPaths = [await saveDownload(await rescuing), await app.exportAllTabs()];
  for (const zipPath of zipPaths) {
    const entries = await listZipEntries(zipPath);
    const texts = await Promise.all(entries.map((name) => readZipEntryText(zipPath, name)));
    const all = [...entries, ...texts].join('\n');
    expect(all, 'ZIP を読めている').toContain('marker_in_code');
    expect(all).not.toMatch(/marker-(name|content|clipboard|dropped)/);
  }

  const events = [...(await readAllProofEvents(zipPaths[1]!)).values()][0]!.slice(before);
  const typed = events.filter(({ type }) => type === 'contentChange').map(({ data }) => data);
  expect(typed.join(''), 'ダイアログの後に打った分だけ').toBe('int after;');
  expect(events.filter(({ type }) => ['externalInput', 'copyOperation', 'terminalInput'].includes(type))).toEqual([]);

  const verified = runVerifyCli(zipPaths[1]!, ['--mode', 'fast']);
  expect(verified.passed, verified.stdout + verified.stderr).toBe(true);
});

test('the files button is not offered in the class, assignment and exam modes (#705)', async ({ browser }) => {
  const exam = loadExamFixture();
  if (!exam && process.env.CI) throw new Error('exam fixture is missing: run `npm run setup -w @typedcode/e2e`');

  for (const mode of ['casual', 'class', 'assignment', ...(exam ? (['exam'] as const) : [])] as const) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const app = new EditorApp(page);
    if (mode === 'casual') await app.openCasualFresh();
    else if (mode === 'exam') {
      await app.openModeFresh('exam', { screenShare: 'share', waitReady: false });
      await expect.poll(() => app.appState()).toBe('gate');
      await app.unlockExam(exam!.packagePath, exam!.code);
    } else {
      await app.openModeFresh(mode, { waitReady: false, ...(mode === 'class' ? { screenShare: 'share' } : {}) });
      await waitDialogOpen(app, 'welcome');
      await loadClassPackage(app);
    }

    await showTerminal(page);
    await expect(page.locator('#run-args-btn'), mode).toBeVisible();
    await expect(page.locator(BUTTON), mode).toBeVisible({ visible: mode === 'casual' });
    await context.close();
  }
});
