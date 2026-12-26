import { test, expect } from '@playwright/test';
import { EditorApp } from '../helpers/app.js';
import { RETIRED_EXAM_PACKAGE_PATH } from '../helpers/frozenProofs.js';
import { classPackageFile } from '../helpers/scenario.js';

/**
 * #223: 試験ゲート (`exam-gate`) が問題パッケージ (.tcexam) の取込を拒否するとき、理由を出し分ける。
 * 新しい形式のパッケージを「不正」と読ませると、受験者はファイルを選び直し続けてしまう。
 * 判定は `#exam-gate-error[data-reason]` と開始ボタンの状態だけを読む (翻訳テキストは見ない)。
 * 正規に署名・復号できるパッケージの解錠そのものは別の仕事 (#229)。ここは取込の入口だけ。
 *
 * ファイルを選べるのは `/exam` の入口の段と、試験の作業スペースの解錠の段の 2 か所 (#889)。
 */

function tcexam(content: unknown): { name: string; mimeType: string; buffer: Buffer } {
  return { name: 'problem.tcexam', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(content)) };
}

/** JSON として読めないファイル (途中で切れた exam-package) */
const truncated = { ...tcexam(null), buffer: Buffer.from('{"kind":"exam-package","specVersion":99') };

const REJECTIONS = [
  { label: '新しい形式', file: tcexam({ formatVersion: 2 }), reason: 'newer-format' },
  { label: '古い形式', file: tcexam({ formatVersion: 0 }), reason: 'unsupported-format' },
  // formatVersion が読めても必須フィールドが無ければ「不正」(新旧の話ではない)
  { label: '壊れたファイル', file: tcexam({ formatVersion: 1 }), reason: 'invalid-file' },
  // 新仕様の exam-package は specVersion で版を名乗る (#1144)。editor が開くのは 2 だけ (#1403)
  {
    label: '知らない版の exam-package',
    file: tcexam({ kind: 'exam-package', specVersion: 99 }),
    reason: 'newer-format',
  },
  { label: '壊れた exam-package@2', file: tcexam({ kind: 'exam-package', specVersion: 2 }), reason: 'invalid-file' },
  { label: '読むのをやめた exam-package@1', file: RETIRED_EXAM_PACKAGE_PATH, reason: 'unsupported-format' },
  {
    label: '版の形でない exam-package',
    file: tcexam({ kind: 'exam-package', specVersion: '99' }),
    reason: 'invalid-file',
  },
  { label: '途中で切れた JSON', file: truncated, reason: 'invalid-file' },
  { label: '授業・課題の .tcclass', file: classPackageFile(), reason: 'invalid-file' },
] as const;

test('/exam の入口は取込を拒否した理由を、新しい形式・古い形式・不正な形式で出し分け、作業スペースへ移らない (#223 / #889)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openExamEntry();

  for (const { label, file, reason } of REJECTIONS) {
    await page.locator('#exam-gate-file').setInputFiles(file);
    await expect(page.locator('#exam-gate-error'), label).toHaveAttribute('data-reason', reason);
    await expect(page, label).toHaveURL(/\/exam$/);
  }
});

test('作業スペースの試験ゲートは、監督コードを入れても、取込を拒否したファイルでは開始できない (#223)', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openExamEntry();
  await page.goto('/w/exam/midterm');
  await app.answerScreenShareChoice('share');
  await app.waitExamGateStep('unlock');
  await page.locator('#exam-gate-code').fill('ABCD1234');

  for (const { label, file, reason } of REJECTIONS) {
    await page.locator('#exam-gate-file').setInputFiles(file);
    await expect(page.locator('#exam-gate-error'), label).toHaveAttribute('data-reason', reason);
    await expect(page.locator('#exam-gate-start'), label).toBeDisabled();
  }
});
