import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import { EditorApp, readAllProofEvents } from './helpers/app.js';
import { loadExamFixture } from './helpers/examFixture.js';
import { EXPLORER, deleteFile, explorerSource, explorerSources, openExplorer } from './helpers/explorer.js';
import { centerOf, externalTextDrag } from './helpers/externalTextDrag.js';
import { dragTabTo } from './helpers/scenario.js';
import { runFilePaths } from './helpers/runFiles.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * エクスプローラー (#1394): 左のバーのボタンで開くファイルの一覧。
 *
 * - 開いているソースがタブの列と同じ順・同じ名前で並び、選ぶとそのタブへ移る。追加・改名・言語の変更・並べ替え・削除に追従する
 * - キーボードだけで移動・選択でき、その打鍵は証明に入らない
 * - ここへ落としたファイル (自由利用では入力ファイルになる。#1395) と文字列は、コードにも証明にも入らず、取り込みの覆いも出ない
 * - 開閉は再読み込みの後も残る。試験ではソースだけが並ぶ
 * - 右の境目を引くと幅が変わり、再読み込みの後も残る。狭く引けば閉じる (#1608)
 */

const SASH = '#explorer-sash';

/** 一覧がタブの列 (状態契約) と同じになるまで待つ (閉じたファイルが無いとき。閉じたファイルは kept-files.spec.ts) */
async function expectSameAsTabs(app: EditorApp): Promise<void> {
  await expect
    .poll(() => explorerSources(app.page))
    .toEqual(
      (await app.tabs()).map(({ id, filename, active }) => ({ tabId: id, filename, open: true, selected: active }))
    );
}

test('the open sources are listed as in the tab bar, follow every change of the tabs, and choosing one switches to it (#1394)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await expect(page.locator(EXPLORER)).toHaveAttribute('data-open', 'false');
  await expect(page.locator(EXPLORER)).toBeHidden();
  await openExplorer(page);
  await expectSameAsTabs(app);

  await app.addTab();
  await app.addTab();
  await expectSameAsTabs(app);
  const [first, second, third] = (await app.tabs()).map(({ id }) => id) as [string, string, string];
  expect((await explorerSources(page)).map(({ selected }) => selected)).toEqual([false, false, true]);

  await explorerSource(page, first).click();
  await expect.poll(async () => (await app.tabs()).find(({ active }) => active)?.id).toBe(first);
  await expectSameAsTabs(app);

  await app.renameTab(first, 'main');
  await expect(explorerSource(page, first)).toHaveAttribute('data-filename', 'main.c');
  await app.setLanguage('python');
  await expect(explorerSource(page, first)).toHaveAttribute('data-filename', 'main.py');

  const target = await page.locator(`#editor-tabs .editor-tab[data-tab-id="${third}"]`).boundingBox();
  await dragTabTo(page, first, target!.x + target!.width - 4);
  await expect.poll(async () => (await app.tabs()).map(({ id }) => id)).toEqual([second, third, first]);
  await expectSameAsTabs(app);

  await deleteFile(app, second);
  await expectSameAsTabs(app);
  await app.expectConsistent();

  await page.locator(`${EXPLORER} [data-action="close"]`).click();
  await expect(page.locator(EXPLORER)).toBeHidden();
});

test('the list works with the keyboard only and what is typed there does not reach the code or the proof (#1394)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int a;');
  await app.addTab();
  await app.typeCode('int b;');
  const [first, second] = (await app.tabs()).map(({ id }) => id) as [string, string];
  await app.waitForSynced();

  await page.locator('#toggle-explorer-btn').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator(EXPLORER)).toBeVisible();
  await explorerSource(page, second).focus();
  await page.keyboard.press('ArrowUp');
  await expect(explorerSource(page, first)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(explorerSource(page, first)).toHaveAttribute('aria-selected', 'true');
  await expect(explorerSource(page, first)).toBeFocused();
  await page.keyboard.type('xyz');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Space');
  await expect(explorerSource(page, second)).toHaveAttribute('aria-selected', 'true');
  expect((await app.snapshot()).tabs.map(({ content }) => content)).toEqual(['int a;', 'int b;']);

  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  for (const events of (await readAllProofEvents(zipPath)).values()) {
    const keys = events.flatMap(({ type, data }) =>
      type === 'keyDown' || type === 'keyUp' ? [(data as unknown as { key: string }).key] : []
    );
    expect(keys.length, '打鍵を読めている').toBeGreaterThan(0);
    expect(keys.filter((key) => /^(x|y|z|Enter|ArrowUp|ArrowDown)$/.test(key))).toEqual([]);
  }
  const verified = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(verified.passed, verified.stdout + verified.stderr).toBe(true);
});

test('a file dropped on the explorer becomes an input file, and neither it nor a dropped text is inserted or recorded (#1394, #1395)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int a;');
  await openExplorer(page);
  await app.waitForSynced();
  const url = page.url();

  const at = await centerOf(page.locator(EXPLORER));
  const editorAt = await centerOf(page.locator('#editor'));
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: [fileURLToPath(import.meta.url)], dragOperationsMask: 1 };
  const overlay = page.locator('.template-drop-overlay:not(.hidden)');
  // エディタの上を通ってから、エクスプローラーで離す。エディタの上では取り込みの覆いが出る
  await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', ...editorAt, data });
  await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', ...editorAt, data });
  await expect(overlay).toHaveCount(1);
  await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', ...at, data });
  await expect(overlay).toHaveCount(0);
  await expect(page.locator(EXPLORER)).toHaveAttribute('data-drop-target', 'true');
  await cdp.send('Input.dispatchDragEvent', { type: 'drop', ...at, data });
  await expect(overlay).toHaveCount(0);
  await expect.poll(() => runFilePaths(page, 'inputs')).toEqual([basename(fileURLToPath(import.meta.url))]);

  const drag = await externalTextDrag(page, 'DROPPED');
  await drag(at, 'dragEnter', 'dragOver', 'drop');

  await app.typeCode(' int b;');
  expect(page.url()).toBe(url);
  expect((await app.snapshot()).tabs.map(({ content }) => content)).toEqual(['int a; int b;']);
  await app.waitForSynced();
  const events = [...(await readAllProofEvents(await app.exportAllTabs())).values()][0]!;
  expect(events.filter(({ type }) => type === 'externalInput')).toEqual([]);
});

test('the explorer is still open after a reload (#1394)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await openExplorer(page);
  await app.reloadAndResume();
  await expect(page.locator(EXPLORER)).toBeVisible();
  await expectSameAsTabs(app);
});

/** エクスプローラーと、その右のエディタの幅 */
const widths = async (page: Page) => ({
  explorer: await page.locator(EXPLORER).evaluate((el: HTMLElement) => el.offsetWidth),
  editor: await page.locator('main.workbench').evaluate((el: HTMLElement) => el.offsetWidth),
});

/** 境目を押し、`by` を順に通って (押した所からの距離) 離す */
async function dragSash(page: Page, ...by: number[]): Promise<void> {
  const { x, y } = await centerOf(page.locator(SASH));
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (const dx of by) await page.mouse.move(x + dx, y, { steps: 5 });
  await page.mouse.up();
}

test('dragging the right border changes the width, within the limits, and the width is kept (#1608)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await openExplorer(page);
  const before = await widths(page);
  expect(before.explorer).toBe(240);
  const total = before.explorer + before.editor;

  await dragSash(page, 100);
  expect(await widths(page)).toEqual({ explorer: 340, editor: total - 340 });
  await app.reloadAndResume();
  await expect.poll(() => widths(page)).toEqual({ explorer: 340, editor: total - 340 });

  // エディタの側にも幅を残す。画面を狭めても同じ
  await dragSash(page, 1200);
  expect(await widths(page)).toEqual({ explorer: total - 220, editor: 220 });
  await page.setViewportSize({ width: 900, height: 800 });
  await expect.poll(() => widths(page)).toEqual({ explorer: total - 220 - 380, editor: 220 });

  await page.locator(SASH).dblclick();
  expect((await widths(page)).explorer).toBe(240);
  await dragSash(page, -100);
  expect((await widths(page)).explorer).toBe(170);
});

test('dragging the border far to the left closes the explorer, and dragging it out opens it again (#1608)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await openExplorer(page);
  await dragSash(page, 60);
  await dragSash(page, -280);
  await expect(page.locator(EXPLORER)).toHaveAttribute('data-open', 'false');
  await expect(page.locator(EXPLORER)).toBeHidden();
  await openExplorer(page);
  expect((await widths(page)).explorer, '引き始めの幅で開く').toBe(300);

  // 引いたまま戻すと、同じドラッグの中で開く
  await dragSash(page, -280, -50);
  await expect(page.locator(EXPLORER)).toHaveAttribute('data-open', 'true');
  expect((await widths(page)).explorer).toBe(250);

  await page.locator(`${EXPLORER} [data-action="close"]`).click();
  await dragSash(page, 200);
  await expect(page.locator(EXPLORER)).toHaveAttribute('data-open', 'true');
  expect((await widths(page)).explorer).toBe(200);
});

test('the border works with the arrow keys, and dragging it neither takes the focus nor reaches the proof (#1608)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await openExplorer(page);
  await app.typeCode('int a;');
  // エディタの上まで引いても、マウスの動き・フォーカス・コードのどれも記録されない
  await page.locator(SASH).hover();
  await app.waitForSynced();
  const recorded = await app.eventCount();
  await dragSash(page, 150);
  await app.waitForSynced();
  expect(await app.eventCount()).toBe(recorded);
  await page.keyboard.type(' int b;');
  expect((await app.snapshot()).tabs.map(({ content }) => content)).toEqual(['int a; int b;']);

  const sash = page.locator(SASH);
  await expect(sash).toHaveAttribute('aria-valuenow', '390');
  await sash.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowLeft');
  await expect(sash).toHaveAttribute('aria-valuenow', '400');
  expect((await widths(page)).explorer).toBe(400);
});

test('in the exam the explorer lists only the answers (#1394)', async ({ page }) => {
  const exam = loadExamFixture();
  if (!exam) {
    if (process.env.CI) throw new Error('exam fixture is missing: run `npm run setup -w @typedcode/e2e`');
    test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
    return;
  }
  const app = new EditorApp(page);
  await app.openExam(exam.packagePath);
  await app.unlockExam(exam.code);
  await openExplorer(page);
  await expectSameAsTabs(app);
  const rows = page.locator(`${EXPLORER} [role="treeitem"]`);
  expect(await rows.count()).toBe((await app.tabs()).length);
  // ファイルを足す・戻す操作は出さない (#1513)。見出しに残るのは「閉じる」だけ
  await expect(page.locator(`${EXPLORER} .pane-header button`)).toHaveCount(1);

  // 落としたファイルは足されず、ブラウザもそれを開かない
  const url = page.url();
  const cdp = await page.context().newCDPSession(page);
  const at = await centerOf(page.locator(EXPLORER));
  const data = { items: [], files: [fileURLToPath(import.meta.url)], dragOperationsMask: 1 };
  for (const type of ['dragEnter', 'dragOver', 'drop'] as const) {
    await cdp.send('Input.dispatchDragEvent', { type, ...at, data });
  }
  await app.typeCode('x');
  expect(page.url()).toBe(url);
  expect(await rows.count()).toBe((await app.tabs()).length);
});
