import { expect, test } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import {
  expectOnBar,
  notice,
  noticeBar,
  noticeList,
  noticeNames,
  openNoticeList,
  pressNotice,
} from './helpers/noticeBar.js';
import { sealExam, START_TOKEN } from './helpers/sealedExam.js';
import { settle } from './helpers/uiTour.js';

/**
 * 試験中の知らせがいくつ重なっても、画面の上端の帯は 1 行で、残りは一覧で開けること (#1559)。
 *
 * SEB の指定がある試験を、画面共有なし・フルスクリーン外で受け、外からの貼り付けを 3 回拒ませる。前は帯が 4 本積み重なり、
 * 短い通知がその上に重なって、文字とボタンを隠していた。
 *
 * 知らせごとの中身と、答案と証明がそのままなことは exam-consultation.spec.ts。
 */

const VIEWPORT = { width: 1280, height: 800 };
test.use({ viewport: VIEWPORT });

test('four reasons at once stay in one line, and the list over the editor has the text and the buttons of each', async ({
  page,
}) => {
  const exam = await sealExam(page, {
    examId: 'notices-1559',
    seb: { configKeys: ['a'.repeat(64)] },
    input: { externalText: 'deny', assist: null },
    problems: [{ problemId: 'p1', statement: '# Problem 1\n' }],
  });
  const app = new EditorApp(page);
  await app.openExamEntry();
  await app.chooseExamPackage(exam.path, 'optOut');
  await app.unlockExam(START_TOKEN);
  await app.typeCode('int a;');
  for (let i = 0; i < 3; i++) await app.pasteExternalText('/* pasted */');
  await expect(notice(page, 'external-text-refused')).toHaveCount(1);
  expect(await noticeNames(page)).toEqual([
    'seb-outside',
    'external-text-refused',
    'fullscreen-warning',
    'screen-share-opt-out',
  ]);

  // 帯は 1 本で 1 行。短い通知は重ならない
  await expectOnBar(page, 'seb-outside');
  await settle(page);
  const bar = (await noticeBar(page).boundingBox())!;
  expect(bar.height).toBe(34);
  const workbench = page.locator('.main-layout');
  const top = (await workbench.boundingBox())!.y;
  const titlebar = (await page.locator('.titlebar').boundingBox())!;
  expect(titlebar.y).toBe(bar.y + bar.height);
  expect(top).toBe(titlebar.y + titlebar.height);
  await expect(page.locator('#block-notification')).toBeVisible();
  const toast = (await page.locator('#block-notification').boundingBox())!;
  expect(toast.y).toBeGreaterThan(bar.y + bar.height + 35);
  expect(toast.y + toast.height).toBeLessThanOrEqual((await page.locator('.statusbar').boundingBox())!.y);

  // 一覧は画面の中に収まって重なり、エディタは動かない
  await openNoticeList(page);
  expect((await workbench.boundingBox())!.y).toBe(top);
  const list = (await noticeList(page).boundingBox())!;
  expect(list.x).toBeGreaterThanOrEqual(0);
  expect(list.x + list.width).toBeLessThanOrEqual(VIEWPORT.width);
  expect(list.y + list.height).toBeLessThanOrEqual(VIEWPORT.height);
  for (const button of await noticeList(page).getByRole('button').all()) {
    await button.click({ trial: true });
  }
  expect(await noticeList(page).getByRole('button').count()).toBe(7);

  // 閉じた知らせは一覧から消え、残りはそのまま。Escape で閉じると、開いたボタンに戻る
  await pressNotice(page, 'external-text-refused', 'dismiss');
  await expect(notice(page, 'external-text-refused')).toHaveCount(0);
  await expect(noticeList(page)).toBeVisible();
  await notice(page, 'fullscreen-warning').getByRole('button').focus();
  await page.keyboard.press('Escape');
  await expect(noticeList(page)).toBeHidden();
  await expect(page.locator('#notice-list-toggle')).toBeFocused();

  // 狭い画面でも、帯の操作が画面からはみ出さない
  await page.setViewportSize({ width: 480, height: 800 });
  await settle(page);
  const toggle = (await page.locator('#notice-list-toggle').boundingBox())!;
  expect(toggle.x + toggle.width).toBeLessThanOrEqual(480);
});
