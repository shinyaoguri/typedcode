import { test, expect } from '@playwright/test';
import { EditorApp, listProofEntries } from './helpers/app.js';
import { deleteFile } from './helpers/explorer.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * editor の状態契約 (#433): タブ・カウンタ・言語・ダイアログの操作を一通り行い、各操作の後で
 * DOM の data-* と内部状態 (dev フック `__tcTestSnapshot`) が一致することを `expectConsistent()` で確かめる。
 * 後続の利用シーン網羅・障害注入・model-based E2E (#434〜#436) はこの契約と `expectConsistent()` を土台にする。
 *
 * 証明の妥当性は従来どおり verify-cli の結論で見る (途中で export して `--mode fast` で pass)。
 *
 * export のダウンロードの瞬間 (自己検証より前) にも件数とハッシュが揃っていることを見る (#521)。
 * ダウンロードの瞬間に読むときは、`a[download]` の追加を MutationObserver で捕まえる (export-during-verify.spec.ts も同じ)。
 */
test('casual: タブ操作の各段階で DOM の状態契約と内部状態が一致し、全部削除するとウェルカムになる', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();

  // 起動直後: 既定タブ 1 本 (ADR-0015) が active で、ダイアログは開いていない。
  await expect.poll(() => app.appState()).toBe('ready');
  await app.expectConsistent();
  const [first] = await app.tabs();
  expect(first).toMatchObject({ filename: 'Untitled-1.c', language: 'c', active: true });
  expect(await app.openDialogs()).toEqual([]);

  // 打鍵: 件数・ハッシュがアクティブなタブの proof に追従する。
  await app.typeCode('int a = 1;\n');
  await app.expectConsistent();
  const afterTyping = await app.snapshot();
  expect(afterTyping.tabs[0]!.content).toContain('int a = 1;');

  // タブ追加: 新しいタブが末尾に並んで active になる。
  await app.addTab();
  await app.expectConsistent();
  const tabsAfterAdd = await app.tabs();
  expect(tabsAfterAdd.map((t) => t.id)[0]).toBe(first!.id);
  const second = tabsAfterAdd[1]!;
  expect(second).toMatchObject({ filename: 'Untitled-2.c', active: true });
  await app.typeCode('int b = 2;\n');
  await app.expectConsistent();

  // 改名: 確定後に DOM の data-filename と snapshot の filename が新しい名前 (拡張子込み) になる。
  await app.renameTab(second.id, 'renamed');
  await app.expectConsistent();
  expect((await app.tabs()).find((t) => t.id === second.id)?.filename).toBe('renamed.c');
  expect((await app.snapshot()).tabs.find((t) => t.id === second.id)?.filename).toBe('renamed.c');

  // タブ切替: 先頭のタブに戻る。
  await app.switchToTab(first!.id);
  await app.expectConsistent();
  expect((await app.snapshot()).activeTabId).toBe(first!.id);

  // 言語変更: アクティブなタブの language と、言語で決まる拡張子が変わる。
  await app.setLanguage('python');
  await app.expectConsistent();
  expect((await app.tabs()).find((t) => t.id === first!.id)).toMatchObject({
    language: 'python',
    filename: 'Untitled-1.py',
  });

  // export → verify-cli (fast) が全 proof を pass させる。セルフレビューが閉じたあとはダイアログが残らない。
  await app.waitForSynced();
  const zipPath = await app.exportAllTabs();
  expect(await listProofEntries(zipPath)).toHaveLength(2);
  const result = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
  await expect.poll(() => app.openDialogs()).toEqual([]);
  await app.expectConsistent();

  // 閉じる (#1311): 確認なしに列から消え、ファイルは残る。アクティブなタブを閉じると、残ったタブが active になる。
  await app.closeTab(first!.id);
  expect(await app.openDialogs()).toEqual([]);
  await app.expectConsistent();
  expect(await app.tabs()).toEqual([expect.objectContaining({ id: second.id, active: true })]);
  expect((await app.snapshot()).tabs.map(({ id, open }) => ({ id, open }))).toEqual([
    { id: first!.id, open: false },
    { id: second.id, open: true },
  ]);

  // すべて閉じる: 開いているファイルが無い表示になり、カウンタはリセット。
  await app.closeTab(second.id);
  await app.expectConsistent();
  expect(await app.snapshot()).toMatchObject({ activeTabId: null, tabs: [{ open: false }, { open: false }] });

  // すべて削除する: ウェルカム画面になり、ファイル 0 本・active 無し。
  await deleteFile(app, first!.id);
  await app.expectConsistent();
  await deleteFile(app, second.id);
  await expect.poll(() => app.openDialogs()).toContain('welcome');
  await app.expectConsistent();
  expect(await app.tabs()).toEqual([]);
  const finalSnapshot = await app.snapshot();
  expect(finalSnapshot).toMatchObject({ appState: 'ready', activeTabId: null, tabs: [] });
});

/** ダウンロードのアンカー (`a[download]`) が DOM に入った瞬間に読んだ表示と内部状態。 */
interface AtDownload {
  domCount: string | undefined;
  domHash: string | undefined;
  totalEvents: number | undefined;
  currentHash: string | null | undefined;
}

/**
 * #521: 2 本目のタブを閉じた後に現在のタブを export すると、export が EventRecorder を通さずに記録する
 * `preExportAttestation` の分だけ、ステータスバーの件数とハッシュが内部の値より 1 件遅れていた。
 * 表示の追従が export の最後 (全イベントの PoSW を検証し直す `verify()` の後) にしか無く、ダウンロードは
 * その前に起きるので、件数の多いセッションでは `expectConsistent()` の待ちを超えて取り残される。
 * タブを閉じる手は原因ではない (閉じない列でも同じく 1 件遅れた) が、nightly で落ちた列の形を残す。
 *
 * verify の長さに頼らず決定的に見るため、ダウンロードのアンカーが DOM に入った瞬間 (= verify より前) の
 * 表示と `__tcTestSnapshot` を MutationObserver で写し取り、その時点で一致していることを確かめる。
 */
test('casual: 2 本目のタブを閉じた後の export で、ダウンロードの時点の件数とハッシュが内部の値と一致する (#521)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const [first] = await app.tabs();

  await app.addTab();
  const second = (await app.tabs())[1]!;
  await app.switchToTab(first!.id);
  await app.typeCode('int a = 1;\n');
  await app.closeTab(second.id);
  await app.expectConsistent();
  await app.waitForSynced();

  await page.evaluate(() => {
    const w = window as unknown as {
      __tc521AtDownload?: unknown;
      __tcTestSnapshot?: () => {
        activeTabId: string | null;
        tabs: Array<{ id: string; totalEvents: number; currentHash: string | null }>;
      };
    };
    const observer = new MutationObserver((records) => {
      const added = records.some((r) =>
        [...r.addedNodes].some((n) => n instanceof HTMLAnchorElement && n.hasAttribute('download'))
      );
      if (!added || w.__tc521AtDownload) return;
      const snap = w.__tcTestSnapshot?.();
      const active = snap?.tabs.find((t) => t.id === snap.activeTabId);
      w.__tc521AtDownload = {
        domCount: document.getElementById('event-count')?.dataset.count,
        domHash: document.getElementById('current-hash')?.dataset.hash,
        totalEvents: active?.totalEvents,
        currentHash: active?.currentHash,
      };
      observer.disconnect();
    });
    observer.observe(document.body, { childList: true });
  });

  const zipPath = await app.exportAllTabs();
  const atDownload = await page.evaluate(
    () => (window as unknown as { __tc521AtDownload?: AtDownload }).__tc521AtDownload
  );
  expect(atDownload, 'the download anchor must have been observed').toBeDefined();
  expect(atDownload!.domCount).toBe(String(atDownload!.totalEvents));
  expect(atDownload!.domHash).toBe(atDownload!.currentHash);
  await app.expectConsistent();

  const result = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
});

/**
 * ブラウザのタイトルは、アクティブなタブに見える名前 (`data-filename` = `tabFullFilename`) と揃う (#831)。
 * 保存される `tab.filename` は拡張子なし (`Untitled-1`) でも拡張子込み (改名で入れた `p1.c`) でもあるので、
 * それを直に使うと拡張子の有無がタブの表示と食い違う。切替と改名の後で、タイトルを `data-filename` と突き合わせる。
 */
test('casual: タブの切替と改名の後で、document.title がアクティブなタブの data-filename と揃う (#831)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const [first] = await app.tabs();
  await app.addTab();
  const second = (await app.tabs())[1]!;

  const expectTitleOf = async (tabId: string, filename: string): Promise<void> => {
    await expect(page.locator(`#editor-tabs .editor-tab[data-tab-id="${tabId}"]`)).toHaveAttribute(
      'data-filename',
      filename
    );
    await expect(page).toHaveTitle(`${filename} - TypedCode`);
  };

  // 切替: 拡張子なしで保存されている既定のタブ
  await app.switchToTab(first!.id);
  await expectTitleOf(first!.id, 'Untitled-1.c');

  // 改名 (拡張子込みの名前 / 拡張子なしの名前)
  await app.switchToTab(second.id);
  await expectTitleOf(second.id, 'Untitled-2.c');
  await app.renameTab(second.id, 'p1.c');
  await expectTitleOf(second.id, 'p1.c');
  await app.renameTab(second.id, 'q');
  await expectTitleOf(second.id, 'q.c');

  // 切替で戻る
  await app.switchToTab(first!.id);
  await expectTitleOf(first!.id, 'Untitled-1.c');
});

/**
 * 通知はタブの並びに重なり、長い文なら数秒出る。出ている間も、その下のタブを押して切り替えられる (#1229)。
 * 通知とタブが重なる所を座標で押す (要素を指定した click は、通知が消えるまで待ってしまう)。
 */
test('casual: 通知が出ている間も、その下にあるタブを押すと切り替わる (#1229)', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const notification = page.locator('#block-notification');
  /** 通知にいちばん広く隠れているタブと、重なりの真ん中の座標。重なるタブが無ければ null */
  const tabUnderNotification = () =>
    page.evaluate(() => {
      const box = document.getElementById('block-notification')!.getBoundingClientRect();
      const overlaps = [...document.querySelectorAll<HTMLElement>('#editor-tabs .editor-tab')].map((tab) => {
        const rect = tab.getBoundingClientRect();
        const [left, right] = [Math.max(box.left, rect.left), Math.min(box.right, rect.right)];
        const [top, bottom] = [Math.max(box.top, rect.top), Math.min(box.bottom, rect.bottom)];
        const area = Math.max(0, right - left) * Math.max(0, bottom - top);
        return { id: tab.dataset.tabId!, area, x: (left + right) / 2, y: (top + bottom) / 2 };
      });
      const widest = overlaps.sort((a, b) => b.area - a.area)[0];
      return widest && widest.area > 0 ? widest : null;
    });

  // 通知は画面の横の真ん中に出るので、タブの並びがそこを越えるまで足す
  for (let i = 0; i < 5; i++) await app.addTab();
  // タブを足した通知は、タブが増えた後に出る。次の通知を上書きしないよう、消えるまで待つ
  await expect(notification).toHaveClass(/hidden/);
  // 新しく選べない言語を断る通知 (3 秒ほど出る)
  await page.locator('#language-selector').evaluate((el: HTMLSelectElement) => {
    el.value = 'html';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(notification).toHaveAttribute('data-notice', 'language-not-allowed');
  // 上から滑り込む間は位置が動く
  await notification.evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
  const target = await tabUnderNotification();
  expect(target, 'a tab lies under the notification').not.toBeNull();
  const activeBefore = (await app.tabs()).find((tab) => tab.active)!.id;
  expect(target!.id).not.toBe(activeBefore);

  await page.mouse.click(target!.x, target!.y);

  await expect(page.locator(`#editor-tabs .editor-tab[data-tab-id="${target!.id}"]`)).toHaveAttribute(
    'data-active',
    'true'
  );
  // 押したのは通知が消えた後ではない
  await expect(notification).toBeVisible();
});

/**
 * 目に見える通知は隠れている間アクセシビリティツリーから外れるので、読み上げは、いつもツリーにある別の領域が担う (#1232)。
 * `getByRole` は Playwright がページの中で計算するので使わず、Chromium が支援技術に渡すツリーを CDP で読む。
 */
test('casual: 通知の文が、いつもアクセシビリティツリーにある status の領域に 1 回だけ現れる (#1232)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  const cdp = await page.context().newCDPSession(page);
  const region = page.locator('#notification-announce');
  /** ツリーにある、通知の領域の数と、`text` を読み上げる要素の数 */
  const inAccessibilityTree = async (text: string) => {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const { node } = await cdp.send('DOM.describeNode', {
      objectId: (await cdp.send('Runtime.evaluate', { expression: "document.getElementById('notification-announce')" }))
        .result.objectId!,
    });
    const exposed = nodes.filter((each) => !each.ignored);
    return {
      region: exposed.filter((each) => each.role?.value === 'status' && each.backendDOMNodeId === node.backendNodeId)
        .length,
      text: exposed.filter((each) => each.role?.value === 'StaticText' && each.name?.value === text).length,
    };
  };

  // タブを作った通知が消えて、何も出ていない間
  await expect(page.locator('#block-notification')).toHaveClass(/hidden/);
  await expect(region).toBeEmpty();
  expect((await inAccessibilityTree('')).region).toBe(1);

  // 新しく選べない言語を断る通知 (3 秒ほど出る)
  await page.locator('#language-selector').evaluate((el: HTMLSelectElement) => {
    el.value = 'html';
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#block-notification')).toHaveAttribute('data-notice', 'language-not-allowed');
  const message = (await page.locator('#block-message').textContent())!;

  await expect(region).toHaveText(message);
  expect(await inAccessibilityTree(message)).toEqual({ region: 1, text: 1 });
});
