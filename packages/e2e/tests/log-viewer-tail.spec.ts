import { expect, test, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { captureDisplayStreams, displayStreamCount } from './helpers/faults.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * 操作ログ (`#log-viewer`) を全件描き直す経路で、アクティブなタブの最後の記録の行まで末尾に流れていること (#1078)。
 *
 * 描き直し (`LogViewer.refreshLogs`) は末尾へのスクロールを最後の 1 回にまとめた。その 1 回が、描き直しを呼ぶ
 * 実際の経路 (ログを開く・表示中のタブ切り替え・フォーカスの復帰・閉じている間に記録してから開き直す) のそれぞれで
 * 効いていることを、状態契約 (行の `data-last-index` と `#event-count[data-count]`) とスクロール位置で見る。
 * スクロールの回数・逐次追加との DOM の一致は editor のユニット `LogViewer.rebuildScroll.test.ts` が固定している。
 * 撮影の行のプレビューの開閉 (`data-expanded`) も、描き直しの後に保たれていることを見る。
 *
 * 画面共有 (共有開始の撮影で撮影の行ができる) と改行を混ぜた打鍵の後、`.log-content` が溢れたうえで末尾まで流れていることを見る。
 * 署名を受け取った記録 (`checkpointReceived`) は EventRecorder を通らず、いつ届くかが通信で決まる。操作が無い間に届いても、
 * 開いているログの行になる (#1386)。
 *
 * 撮影の行を押すと `data-expanded` が `true` になって画像が読み込まれ、もう一度押すと `false`。export は verify-cli (fast) を通る。
 */

/** 末尾まで見えるか。最後の行がアクティブなタブの最後の記録で、`.log-content` が溢れていて末尾まで流れている */
async function logTail(page: Page): Promise<{ lastRowIsLastEvent: boolean; overflowing: boolean; atBottom: boolean }> {
  return page.evaluate(() => {
    const content = document.querySelector<HTMLElement>('#log-viewer .log-content')!;
    const rows = document.querySelectorAll<HTMLElement>('#log-entries > .log-entry');
    const last = rows[rows.length - 1];
    const count = Number(document.querySelector<HTMLElement>('#event-count')?.dataset.count ?? '0');
    return {
      lastRowIsLastEvent: last !== undefined && Number(last.dataset.lastIndex) === count - 1,
      // 溢れていなければ scrollTop は 0 のままで「末尾」の判定が素通りになるので、溢れていることも見る
      overflowing: content.scrollHeight > content.clientHeight,
      atBottom: content.scrollHeight - content.clientHeight - content.scrollTop <= 1,
    };
  });
}

async function expectLogShowsTail(page: Page, when: string): Promise<void> {
  await expect
    .poll(() => logTail(page), { message: `${when}: ログが末尾 (最後の記録の行) まで流れていない` })
    .toEqual({ lastRowIsLastEvent: true, overflowing: true, atBottom: true });
}

/** ログの行が `.log-content` の高さを超えるだけの記録を作る (1 行の打鍵と改行で、ログに 2 行) */
async function typeManyLines(app: EditorApp, prefix: string): Promise<void> {
  await app.typeCode(Array.from({ length: 14 }, (_, i) => `${prefix}${i}\n`).join(''));
  await app.waitForSynced();
}

test('操作ログは開く・表示中のタブ切り替え・復帰・閉じている間の記録の後の開き直しで、そのタブの末尾まで見え、撮影のプレビューを開閉できる (#1078)', async ({
  page,
}) => {
  await captureDisplayStreams(page);
  const app = new EditorApp(page);
  await app.openCasualFresh();
  // 共有を始めると定期撮影の 1 枚目が撮られ、ログに撮影の行ができる
  await app.enableScreenShare();
  await expect.poll(() => displayStreamCount(page)).toBe(1);
  await typeManyLines(app, 'a');
  const [first] = await app.tabs();

  // ログを開く
  await page.locator('#toggle-log-btn').click();
  await expect(page.locator('#log-viewer')).toHaveAttribute('data-open', 'true');
  await expectLogShowsTail(page, 'ログを開いた');

  // 表示中のタブ切り替え: 新しいタブ → 打鍵 → 元のタブへ戻る
  await app.addTab();
  await typeManyLines(app, 'b');
  await expectLogShowsTail(page, '新しいタブで打鍵した');
  await app.switchToTab(first!.id);
  await expectLogShowsTail(page, '表示中に元のタブへ戻した');

  // フォーカスの離脱と復帰 (復帰で描き直す)
  await app.simulateFocusLossAndReturn();
  await expectLogShowsTail(page, 'フォーカスが戻った');

  // 閉じている間に記録して、開き直す
  await page.locator('#close-log-btn').click();
  await expect(page.locator('#log-viewer')).toHaveAttribute('data-open', 'false');
  await app.typeCode('c0\nc1\n');
  await app.waitForSynced();
  await page.locator('#toggle-log-btn').click();
  await expect(page.locator('#log-viewer')).toHaveAttribute('data-open', 'true');
  await expectLogShowsTail(page, '閉じている間に打鍵して開き直した');

  // 撮影の行のプレビュー: 押すと開いて画像が読み込まれ、もう一度押すと閉じる
  const shot = page.locator('#log-entries > .log-entry-screenshot[data-expanded]').first();
  await expect(shot).toHaveAttribute('data-expanded', 'false');
  await shot.locator('.log-entry-header').click();
  await expect(shot).toHaveAttribute('data-expanded', 'true');
  await expect
    .poll(() =>
      shot.locator('img.log-entry-screenshot-image').evaluate((img) => (img as HTMLImageElement).naturalWidth)
    )
    .toBeGreaterThan(0);
  await shot.locator('.log-entry-header').click();
  await expect(shot).toHaveAttribute('data-expanded', 'false');

  await app.expectConsistent();
  const zipPath = await app.exportAllTabs();
  const result = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
});

test('開いている操作ログは、操作の無い間に届いた署名の受領の記録も、描き直しを待たずに行にする (#1386)', async ({
  page,
}) => {
  // 最初の checkpoint の署名の応答を、ログを開いて操作を止めるまで止めておく
  let release = (): void => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/checkpoint/sign', async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.continue();
  });
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await typeManyLines(app, 'a');
  await page.locator('#toggle-log-btn').click();
  await expectLogShowsTail(page, 'ログを開いた');
  const before = await app.eventCount();

  release();
  await expect.poll(() => app.eventCount(), { message: '署名の受領が記録されない' }).toBeGreaterThan(before);
  await expectLogShowsTail(page, '署名の受領が記録された');
});
