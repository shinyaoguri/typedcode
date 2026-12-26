import { expect, test, type Page } from '@playwright/test';
import { EditorApp, listProofEntries, readAllProofEvents } from '../helpers/app.js';
import { closeClosedTabs, openClosedTabsUntilListed, reopenClosedTab } from '../helpers/closedTabs.js';
import { loadExamFixture } from '../helpers/examFixture.js';
import {
  EXPLORER,
  deleteFile,
  explorerSource,
  explorerSources,
  openExplorer,
  openFromExplorer,
  requestDeleteFile,
} from '../helpers/explorer.js';
import { expectRescueMatchesEditor, rescue } from '../helpers/rescue.js';
import { openSelfReviewForExport, waitDialogClosed } from '../helpers/scenario.js';
import { runVerifyCli } from '../helpers/verifyCli.js';

/**
 * #1311 / ADR-1311: タブを閉じても、ファイルは残る。
 *
 * 閉じると確認なしにタブの列から消え、エクスプローラーに残る。選ぶと同じ中身・同じカーソル位置で開き、同じ証明の続きに記録
 * される。閉じたファイルも提出と救出に入り、書き出しの前の一覧で閉じていることが分かる。開いていたかどうかは再読み込みと
 * ブラウザの終了の後も戻る。提出から外すのは、エクスプローラーの「削除」だけ。
 */

const NO_OPEN_FILE = '#no-open-file';

interface TwoFiles {
  app: EditorApp;
  a: string;
  b: string;
}

/** a に 'int a = 1;'、b に 'int b = 2;' を書いた状態 (b を表示中) */
async function writeTwoFiles(page: Page): Promise<TwoFiles> {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int a = 1;');
  await app.addTab();
  await app.typeCode('int b = 2;');
  await app.waitForSynced();
  const [a, b] = (await app.tabs()).map(({ id }) => id) as [string, string];
  return { app, a, b };
}

async function fileState(app: EditorApp, id: string) {
  const file = (await app.snapshot()).tabs.find((tab) => tab.id === id);
  if (!file) throw new Error(`file ${id} is gone`);
  return { open: file.open, content: file.content, totalEvents: file.totalEvents };
}

/** 書き出した ZIP が verify-cli (fast) を通り、`contents` の打鍵を記録した証明が 1 つずつ入っている */
async function expectSubmitted(app: EditorApp, contents: string[]): Promise<void> {
  const zipPath = await app.exportAllTabs();
  const typed = [...(await readAllProofEvents(zipPath)).values()].map((events) =>
    events.flatMap(({ type, data }) => (type === 'contentChange' && typeof data === 'string' ? [data] : [])).join('')
  );
  expect(typed).toEqual(contents);
  const result = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
}

test('closing a tab keeps the file in the explorer without asking, and choosing it opens the same content, cursor and proof (#1311)', async ({
  page,
}) => {
  const { app, a, b } = await writeTwoFiles(page);
  await app.switchToTab(a);
  await app.focusEditor();
  await page.keyboard.press('Home');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await app.waitForSynced();
  const before = await fileState(app, a);

  await app.closeTab(a);

  expect(await app.openDialogs()).toEqual([]);
  expect((await app.tabs()).map(({ id }) => id)).toEqual([b]);
  expect(await fileState(app, a)).toMatchObject({ open: false, content: before.content });
  await openExplorer(page);
  expect((await explorerSources(page)).map(({ tabId, open }) => ({ tabId, open }))).toEqual([
    { tabId: a, open: false },
    { tabId: b, open: true },
  ]);
  await app.expectConsistent();

  await openFromExplorer(app, a);
  expect((await app.tabs()).map(({ id }) => id)).toEqual([a, b]);
  // 本文を押さずにフォーカスだけを移し、閉じたときのカーソル位置 ('int ' の後) に打つ
  await page.locator('.monaco-editor textarea, .monaco-editor .native-edit-context').first().focus();
  await page.keyboard.type('zz');
  await app.expectConsistent();
  const after = await fileState(app, a);
  expect(after.content).toBe('int zza = 1;');
  expect(after.totalEvents).toBeGreaterThan(before.totalEvents);
  await app.waitForSynced();
  await expectSubmitted(app, ['int a = 1;zz', 'int b = 2;']);
});

test('a closed file is listed as closed before the export, and goes into the ZIP and the rescue file (#1311)', async ({
  page,
}) => {
  const { app, a, b } = await writeTwoFiles(page);
  await app.closeTab(a);

  await openSelfReviewForExport(app);
  const files = page.locator('[data-dialog="self-review"] .self-review-files li');
  expect(
    await files.evaluateAll((rows) =>
      (rows as HTMLElement[]).map(({ dataset }) => ({ id: dataset.tabId, name: dataset.filename, open: dataset.open }))
    )
  ).toEqual([
    { id: a, name: 'Untitled-1.c', open: 'false' },
    { id: b, name: 'Untitled-2.c', open: 'true' },
  ]);
  await page.locator('[data-dialog="self-review"] .self-review-btn-cancel').click();
  await waitDialogClosed(app, 'self-review');

  await expectRescueMatchesEditor(app, await rescue(page, 'settingsMenu'), 'casual');
  await expectSubmitted(app, ['int a = 1;', 'int b = 2;']);
});

test('deleting in the explorer asks first, takes the file out of the list and the ZIP, and "closed tabs" brings it back (#1311)', async ({
  page,
}) => {
  const { app, a, b } = await writeTwoFiles(page);
  await app.closeTab(a);
  const before = await fileState(app, a);

  await requestDeleteFile(app, a);
  await page.keyboard.press('Escape');
  await waitDialogClosed(app, 'delete-file');
  expect(await fileState(app, a)).toEqual(before);

  await deleteFile(app, a);
  expect((await app.snapshot()).tabs.map(({ id }) => id)).toEqual([b]);
  await app.expectConsistent();
  await expectSubmitted(app, ['int b = 2;']);

  await openClosedTabsUntilListed(app, a);
  await reopenClosedTab(app, a);
  expect(await fileState(app, a)).toEqual({ ...before, open: true });
  await expect(explorerSource(page, a)).toHaveAttribute('data-open', 'true');
  await expectSubmitted(app, ['int b = 2;', 'int a = 1;']);
});

test('which files were open, and the closed ones, come back after a reload and after the browser is gone (#1311)', async ({
  page,
  context,
}) => {
  const { app, a, b } = await writeTwoFiles(page);
  await app.closeTab(a);
  await app.waitForSynced();
  const closed = await fileState(app, a);
  // 閉じたファイルにも、全ファイルへの記録 (離脱・再開など) は続くので、件数は減らないことだけを見る
  const expectKept = async (editor: EditorApp) => {
    const { totalEvents, ...rest } = await fileState(editor, a);
    expect(rest).toEqual({ open: false, content: 'int a = 1;' });
    expect(totalEvents).toBeGreaterThanOrEqual(closed.totalEvents);
  };

  await app.reloadAndResume();
  expect((await app.tabs()).map(({ id, active }) => ({ id, active }))).toEqual([{ id: b, active: true }]);
  await expectKept(app);
  await app.expectConsistent();

  // ブラウザが落ちた後: sessionStorage は無く、復旧ダイアログから IndexedDB を読む。beforeunload は走らない
  await app.waitForSynced();
  await page.close({ runBeforeUnload: false });
  const next = await context.newPage();
  const resumed = new EditorApp(next);
  await next.goto('/casual');
  await next.locator('#session-resume-btn').click();
  await resumed.waitReady();
  expect((await resumed.tabs()).map(({ id }) => id)).toEqual([b]);
  await expectKept(resumed);
  await openFromExplorer(resumed, a);
  await resumed.expectConsistent();
  await resumed.waitForSynced();
  await expectSubmitted(resumed, ['int a = 1;', 'int b = 2;']);
});

test('with every tab closed the files can still be exported and opened, and a run says there is nothing to run (#1311)', async ({
  page,
}) => {
  const { app, a, b } = await writeTwoFiles(page);
  await app.closeTab(b);
  await app.closeTab(a);
  await expect(page.locator(NO_OPEN_FILE)).toBeVisible();
  await expect(page.locator('#editor')).toBeHidden();
  expect(await app.openDialogs()).toEqual([]);
  await app.expectConsistent();

  await page.locator('#run-code-btn').click();
  await expect(page.locator('#block-notification')).toHaveAttribute('data-notice', 'no-active-tab');
  await expectSubmitted(app, ['int a = 1;', 'int b = 2;']);

  await app.reloadAndResume({ noOpenTab: true });
  await app.expectConsistent();
  await page.locator(`${NO_OPEN_FILE} [data-action="open-explorer"]`).click();
  await expect(explorerSource(page, a)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.locator(NO_OPEN_FILE)).toBeHidden();
  await app.typeCode(' int c;');
  await app.expectConsistent();
  expect(await fileState(app, b)).toMatchObject({ open: true, content: 'int b = 2; int c;' });
});

test('a tab closed before this version stays in "closed tabs" and is not submitted on its own (#1311)', async ({
  page,
}) => {
  const { app, a, b } = await writeTwoFiles(page);
  // 以前の「閉じる」は、今の「削除」と同じ行 (`archived: true`) を残した
  await deleteFile(app, a);
  await openClosedTabsUntilListed(app, a);
  await closeClosedTabs(app);

  await app.reloadAndResume();

  expect((await app.snapshot()).tabs.map(({ id }) => id)).toEqual([b]);
  await openExplorer(page);
  await expect(explorerSource(page, a)).toHaveCount(0);
  await openClosedTabsUntilListed(app, a);
  await closeClosedTabs(app);
  expect(await listProofEntries(await app.exportAllTabs())).toHaveLength(1);
});

test('in the exam the answers can be neither closed nor deleted (#1311)', async ({ page }) => {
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

  await expect(page.locator(`${EXPLORER} [data-explorer-item="source"]`).first()).toBeVisible();
  await expect(page.locator(`${EXPLORER} [data-action="delete"]`)).toHaveCount(0);
  await expect(page.locator('#editor-tabs .tab-close-btn:visible')).toHaveCount(0);
});
