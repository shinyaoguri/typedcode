import { test, expect, type Page } from '@playwright/test';
import { CLASS_POLICY_PRESETS, encodeClassPackage } from '@typedcode/shared';
import { EditorApp, listZipEntries, readAllProofEvents, readZipEntryText } from './helpers/app.js';
import { loadExamFixture } from './helpers/examFixture.js';
import { EXPLORER, explorerSource, OTHER_THAN_SOURCES, openExplorer } from './helpers/explorer.js';
import {
  closeRunFiles,
  downloadRunFile,
  expectRunFileCounts,
  openRunFiles,
  pickRunFiles,
  runFileIssues,
  runFilePaths,
  textFile,
} from './helpers/runFiles.js';
import {
  classPackageFile,
  clickSettingsItem,
  loadClassPackage,
  saveDownload,
  waitDialogOpen,
} from './helpers/scenario.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * 実行で使うファイル (#705) の画面: エクスプローラー (#1395) の入力ファイルと、配られた教材。C を動かさずに確かめられる範囲
 * (実行と生成物は `@nightly` の code-execution-c-run-files.spec.ts と code-execution-c-class-materials.spec.ts)。
 *
 * - 追加・一覧・削除ができ、同じ一覧をどのタブでも使う。リロードすると消える
 * - 上限の超過・使えない名前・重複は、一覧を変えずに理由 (`data-reason`) を出す
 * - キーボードだけで追加と削除ができる
 * - ファイルの名前と中身は、ブラウザの保存領域・証明・export の ZIP・救出ファイルに入らず、操作は打鍵として残らない
 * - 授業では問題ごとに教材が並び、選んだ問題のものがダウンロードされる。追加と削除の操作は出ない
 * - 教材の無い授業・課題と試験では、ソースのほかは何も並ばない
 */

const MiB = 1024 * 1024;

test('input files are added, listed and removed, are shared by the tabs, and are gone after a reload (#705)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await expectRunFileCounts(page, { inputs: 0, outputs: 0 });

  await openRunFiles(page);
  await pickRunFiles(page, [
    textFile('input.txt', '10\n20\n'),
    textFile('日本語.txt', 'こんにちは'),
    textFile('empty', ''),
  ]);
  await expect.poll(() => runFilePaths(page, 'inputs')).toEqual(['input.txt', '日本語.txt', 'empty']);
  await expect(page.locator(`${EXPLORER} [data-explorer-item="input"][data-path="input.txt"]`)).toHaveAttribute(
    'data-size',
    '6'
  );
  await page.locator(`${EXPLORER} [data-path="日本語.txt"] [data-action="remove"]`).click();
  expect(await runFilePaths(page, 'inputs')).toEqual(['input.txt', 'empty']);
  await closeRunFiles(page);

  // 別のタブ・C / C++ でない言語でも同じ一覧を開ける。使われない言語ではその旨を出す
  await app.addTab();
  await app.setLanguage('python');
  await expectRunFileCounts(page, { inputs: 2 });
  await openRunFiles(page);
  await expect(page.locator(EXPLORER)).toHaveAttribute('data-run-files-supported', 'false');
  await expect(page.locator(`${EXPLORER} [data-role="unsupported"]`)).toBeVisible();
  expect(await runFilePaths(page, 'inputs')).toEqual(['input.txt', 'empty']);
  await closeRunFiles(page);

  await app.reloadAndResume();
  await expectRunFileCounts(page, { inputs: 0, outputs: 0 });
});

test('a refused selection leaves the list as it was and gives the reason (#705)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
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
  await expect(page.locator(`${EXPLORER} [data-role="error"]`)).toBeHidden();
});

test('files can be added and removed with the keyboard only (#705, #1395)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const folder = page.locator(`${EXPLORER} [data-folder="inputs"]`);
  const focusedInside = (selector: string) => page.locator(`${EXPLORER} ${selector}`);
  await page.locator('#toggle-explorer-btn').focus();
  await page.keyboard.press('Enter');
  await explorerSource(page, (await app.tabs())[0]!.id).focus();

  await page.keyboard.press('ArrowDown');
  await expect(folder).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(focusedInside('[data-action="add"]')).toBeFocused();
  const choosing = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  const chooser = await choosing;
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles([{ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') }]);
  await expect.poll(() => runFilePaths(page, 'inputs')).toEqual(['a.txt']);

  await page.keyboard.press('Shift+Tab');
  await expect(folder).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await expect(focusedInside('[data-action="remove"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => runFilePaths(page, 'inputs')).toEqual([]);
  await expect(folder).toBeFocused();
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

test('the name and the content of a file reach neither the browser storage, the proof ZIP nor the rescue file, and using the explorer is not recorded as typing (#705)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int marker_in_code;');
  await app.waitForSynced();
  const before = (await app.snapshot()).tabs[0]!.totalEvents;

  await openRunFiles(page);
  await pickRunFiles(page, [textFile('marker-name.txt', 'marker-content')]);
  await expect.poll(() => runFilePaths(page, 'inputs')).toEqual(['marker-name.txt']);
  // 一覧の中の打鍵・貼り付けと、一覧へのドロップ
  await page.locator(`${EXPLORER} [data-explorer-item="input"]`).focus();
  await page.evaluate(() => navigator.clipboard.writeText('marker-clipboard'));
  await page.keyboard.type('abc');
  await page.keyboard.press('ControlOrMeta+V');
  const stayed = await page.locator(`${EXPLORER} [data-role="tree"]`).evaluate((target) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['marker-dropped'], 'marker-dropped.txt'));
    // 既定の動作 (ブラウザがファイルを開く) を止めていれば false が返る
    return !target.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  });
  expect(stayed).toBe(true);
  await expect.poll(() => runFilePaths(page, 'inputs')).toEqual(['marker-name.txt', 'marker-dropped.txt']);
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
  expect(typed.join(''), 'パネルを閉じた後に打った分だけ').toBe('int after;');
  expect(events.filter(({ type }) => ['externalInput', 'copyOperation', 'terminalInput'].includes(type))).toEqual([]);

  const verified = runVerifyCli(zipPaths[1]!, ['--mode', 'fast']);
  expect(verified.passed, verified.stdout + verified.stderr).toBe(true);
});

test('in a class every problem lists its own materials, which can be downloaded but not changed (#1395)', async ({
  page,
}) => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const pkg = encodeClassPackage({
    classId: 'e2e-explorer-1395',
    allowed: { languages: ['c'] },
    policy: CLASS_POLICY_PRESETS['take-home'],
    bundle: {
      schema: 'tcexam-exam/1',
      problems: [
        { problemId: 'p1', statement: '# 1' },
        { problemId: 'p2', statement: '# 2' },
      ],
    },
    materials: [
      { problemId: 'p1', path: 'input.txt', bytes: encode('one') },
      { problemId: 'p2', path: 'input.txt', bytes: encode('two') },
    ],
  });
  const app = new EditorApp(page);
  await app.openModeFresh('assignment', { waitReady: false });
  await waitDialogOpen(app, 'welcome');
  await loadClassPackage(app, { ...classPackageFile(), buffer: Buffer.from(pkg) });
  await openExplorer(page);

  const inFolder = (problemId: string) =>
    page
      .locator(`${EXPLORER} [data-problem-id="${problemId}"]`)
      .evaluateAll((rows) => (rows as HTMLElement[]).map(({ dataset: d }) => d.folder ?? d.filename ?? d.path));
  expect(await inFolder('p1')).toEqual(['problem', 'p1.c', 'input.txt']);
  expect(await inFolder('p2')).toEqual(['problem', 'p2.c', 'input.txt']);
  await expect(page.locator(`${EXPLORER} :is([data-action="add"], [data-action="remove"])`)).toHaveCount(0);

  for (const [problemId, content] of [
    ['p2', 'two'],
    ['p1', 'one'],
  ] as const) {
    const tab = (await app.tabs()).find(({ filename }) => filename === `${problemId}.c`)!;
    await explorerSource(page, tab.id).click();
    await expect(explorerSource(page, tab.id)).toHaveAttribute('aria-selected', 'true');
    expect((await downloadRunFile(page, 'input.txt')).bytes.toString()).toBe(content);
  }

  // 保存した中身が配布時と違うときは、ダウンロードせずに理由を出す
  await page.evaluate(async () => {
    const request = <T>(req: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    for (const { name } of await indexedDB.databases()) {
      const db = await request(indexedDB.open(name!));
      for (const store of [...db.objectStoreNames].filter((store) => store === 'contents')) {
        await request(db.transaction(store, 'readwrite').objectStore(store).clear());
      }
      db.close();
    }
  });
  await page.locator(`${EXPLORER} [data-explorer-item="material"] [data-action="download"]`).first().click();
  await expect.poll(() => runFileIssues(page, 'error')).toEqual([{ reason: 'unreadable', path: 'input.txt' }]);
});

test('only the sources are listed in a class without materials and in the exam (#705, #1395)', async ({ browser }) => {
  const exam = loadExamFixture();
  if (!exam && process.env.CI) throw new Error('exam fixture is missing: run `npm run setup -w @typedcode/e2e`');

  for (const mode of ['casual', 'class', 'assignment', ...(exam ? (['exam'] as const) : [])] as const) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const app = new EditorApp(page);
    if (mode === 'casual') await app.openCasualFresh();
    else if (mode === 'exam') {
      // 試験は入口でファイルを選び、その試験の作業スペースで解錠する (#889)
      await app.openExam(exam!.packagePath);
      await app.unlockExam(exam!.code);
    } else {
      await app.openModeFresh(mode, { waitReady: false, ...(mode === 'class' ? { screenShare: 'share' } : {}) });
      await waitDialogOpen(app, 'welcome');
      await loadClassPackage(app);
    }

    await openExplorer(page);
    await expect(page.locator(`${EXPLORER} [data-explorer-item="source"]`), mode).not.toHaveCount(0);
    await expect(page.locator(OTHER_THAN_SOURCES), mode).toHaveCount(mode === 'casual' ? 1 : 0);
    await context.close();
  }
});
