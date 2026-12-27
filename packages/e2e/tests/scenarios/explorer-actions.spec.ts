import { test, expect } from '@playwright/test';
import { EditorApp } from '../helpers/app.js';
import { closedTabRows, openClosedTabsUntilListed, reopenClosedTab } from '../helpers/closedTabs.js';
import { clickExplorerAction, deleteFile } from '../helpers/explorer.js';
import { templateFile, waitDialogClosed, waitDialogOpen } from '../helpers/scenario.js';
import { VerifyWebApp } from '../helpers/verifyWeb.js';

/**
 * 左端のバーのメニューをなくし、その項目をエクスプローラーの見出しへ移した (#1513)。
 *
 * - エディタにも検証ページにも、メニュー (`#main-menu-btn`) が無い
 * - 見出しの「新規ファイル」と「…」で、ファイルを作る・テンプレートを読み込む・削除したファイルを戻す。ファイルが 1 つも無い画面
 *   (`data-dialog="welcome"`) からでも、その画面を閉じてエディタに戻る。試験で出ないことは explorer.spec.ts、
 *   既にファイルがあるときの取り込みと戻し方は template.spec.ts と closed-tabs.spec.ts が見る
 *
 * 「新規ウィンドウ」は撤去済み (#442): モードごとに 1 インスタンスの不変条件 (#237) の下では、同じモードを新しい
 * ウィンドウで開いても使えなかったので、ボタンも `?fresh=1` の処理も無い。
 */

test('エディタにも検証ページにも、左端のメニューは無い (#1513)', async ({ page }) => {
  await new EditorApp(page).openCasualFresh();
  await expect(page.locator('#toggle-explorer-btn')).toBeVisible();
  await expect(page.locator('#main-menu-btn, #main-menu-dropdown')).toHaveCount(0);

  await new VerifyWebApp(page).open('fast');
  await expect(page.locator('#explorer-toggle-btn')).toBeVisible();
  await expect(page.locator('#main-menu-btn, #main-menu-dropdown')).toHaveCount(0);
});

/** ファイルを全部削除して、ファイルが 1 つも無い画面にする。削除したファイルの ID を返す */
async function deleteOnlyFile(app: EditorApp): Promise<string> {
  const only = (await app.tabs())[0]!.id;
  await deleteFile(app, only);
  await expect.poll(() => app.openDialogs()).toContain('welcome');
  return only;
}

/** ファイルが 1 つも無い画面が閉じて、打鍵を記録できる */
async function expectEditing(app: EditorApp): Promise<void> {
  await expect.poll(() => app.openDialogs()).not.toContain('welcome');
  await app.typeCode('x');
  await app.waitForSynced();
  await app.expectConsistent();
}

test('エクスプローラーの「新規ファイル」で、いまのファイルを残してファイルを足せ、1 つも無い画面からも作れる (#1513)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const first = (await app.tabs())[0]!.id;
  await clickExplorerAction(page, 'new-file-btn');
  await expect.poll(async () => (await app.tabs()).map(({ active }) => active)).toEqual([false, true]);
  await app.waitReady();

  await deleteFile(app, first);
  await deleteOnlyFile(app);
  await clickExplorerAction(page, 'new-file-btn');
  await expect.poll(async () => (await app.tabs()).length).toBe(1);
  await expectEditing(app);
});

test('ファイルが 1 つも無い画面から、エクスプローラーでテンプレートを読み込め、削除したファイルも戻せる (#1513)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const first = await deleteOnlyFile(app);

  await openClosedTabsUntilListed(app, first);
  expect((await closedTabRows(app)).map(({ id }) => id)).toEqual([first]);
  await reopenClosedTab(app, first);
  await expectEditing(app);

  await deleteOnlyFile(app);
  const chooser = page.waitForEvent('filechooser');
  await clickExplorerAction(page, 'import-template-btn');
  await (await chooser).setFiles(
    templateFile('explorer', [{ filename: 'main.c', language: 'c', content: 'int main(void) { return 0; }\n' }])
  );
  await waitDialogOpen(app, 'template-import');
  await page.locator('#template-confirm-btn').click();
  await waitDialogClosed(app, 'template-import');
  await waitDialogClosed(app, 'template-progress');
  await expect.poll(async () => (await app.tabs()).map(({ filename }) => filename)).toEqual(['main.c']);
  await expectEditing(app);
});

test('/casual?fresh=1 を開き直しても、/casual と同じく sessionStorage から復元され、URL の fresh=1 も消えない (#442)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('int keep = 1;');
  await app.waitForSynced();
  const tabsBefore = (await app.snapshot()).tabs.map((t) => ({ id: t.id, content: t.content }));

  await page.goto('/casual?fresh=1');
  // 旧実装は ?fresh=1 でタブ状態を消して復旧ダイアログで止まっていた。いまは通常のリロードと同じで、そのまま起動する。
  await expect.poll(() => app.appState(), { timeout: 30_000 }).toBe('ready');
  await app.waitReady();
  expect(await app.openDialogs()).not.toContain('session-recovery');
  expect((await app.snapshot()).tabs.map((t) => ({ id: t.id, content: t.content }))).toEqual(tabsBefore);
  expect(new URL(page.url()).searchParams.get('fresh')).toBe('1');
  await app.expectConsistent();
});
