import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { openAuthorFolder } from './helpers/author.js';
import { exportFromAuthor, openExportPanel, trustFreshAuthorityKey } from './helpers/examAuthoring.js';

/**
 * 作問画面で試験の入力の条件 (外からの貼り付けの可否と、補助を切るか) を選んで書き出す (#1321 / ADR-1017)。
 *
 * 条件を持てるのは `exam-package@2` だけなので、dev の上書き (`typedcode.dev.proofSpec=typing-proof@2`) で開く。
 * 上書きの無い画面 (`exam-package@1`) には選択肢を出さない。書き出した条件の署名と形は shared の unit が見る。
 */

const KEY_ID = 'exam-e2e-author-1321';
const material = {
  folder: 'e2e-1321',
  files: {
    'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\n',
    'p1.md': '# 最大値\n',
    '期末.exam.yaml':
      'format: tc-exam/1\nexamId: final-1321\nkind: exam\nlanguages: [c]\nproblems: [p1.problem.yaml]\n',
  },
};

const useV2 = (page: Page) =>
  page.addInitScript(() => window.localStorage.setItem('typedcode.dev.proofSpec', 'typing-proof@2'));
const note = (page: Page, name: 'accommodation' | 'seb-separate') => page.locator(`[data-note="${name}"]`);
const readPackage = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

test('/author: 入力の条件を選ばずに書き出すと、条件も区分も無い問題パッケージになる', async ({ page }) => {
  await useV2(page);
  const { privateJwk } = await trustFreshAuthorityKey(page, KEY_ID);
  const exported = await exportFromAuthor(page, material, KEY_ID, privateJwk, async () => {
    await expect(page.locator('input[name="author-external-text"][value="unspecified"]')).toBeChecked();
    await expect(page.locator('input[name="author-assist"][value="unspecified"]')).toBeChecked();
    await expect(note(page, 'accommodation')).toBeHidden();
  });
  const file = readPackage(exported.path);
  expect([exported.filename, file.specVersion, file.variant, file.input]).toEqual(['final-1321.tcexam', 2, null, null]);
});

test('/author: 選んだ貼り付けの条件・補助・区分が、書き出した問題パッケージに入る', async ({ page }) => {
  await useV2(page);
  const { privateJwk } = await trustFreshAuthorityKey(page, KEY_ID);
  const exported = await exportFromAuthor(page, material, KEY_ID, privateJwk, async () => {
    await page.locator('input[name="author-external-text"][value="deny"]').check();
    await expect(page.locator('#author-assist-items')).toBeHidden();
    await page.locator('input[name="author-assist"][value="specified"]').check();
    await page.locator('[data-assist="completion"]').uncheck();
    await page.locator('#author-variant').fill('B');
  });
  const file = readPackage(exported.path);
  expect([exported.filename, file.variant, file.input]).toEqual([
    'final-1321-B.tcexam',
    'B',
    { externalText: 'deny', assist: { completion: false, brackets: true, indent: true } },
  ]);
});

test('/author: 貼り付けを禁止するか補助を切ると、区分を分ける配慮の手順を案内する', async ({ page }) => {
  await useV2(page);
  await openAuthorFolder(page, material.folder, material.files);
  await openExportPanel(page);
  const accommodation = note(page, 'accommodation');

  await page.locator('input[name="author-external-text"][value="allow"]').check();
  await expect(accommodation).toBeHidden();
  await page.locator('input[name="author-external-text"][value="deny"]').check();
  await expect(accommodation).toBeVisible();
  await page.locator('input[name="author-external-text"][value="unspecified"]').check();
  await expect(accommodation).toBeHidden();

  await page.locator('input[name="author-assist"][value="specified"]').check();
  await expect(accommodation).toBeHidden();
  for (const aid of ['completion', 'brackets', 'indent']) {
    await page.locator(`[data-assist="${aid}"]`).uncheck();
    await expect(accommodation, aid).toBeVisible();
    await page.locator(`[data-assist="${aid}"]`).check();
    await expect(accommodation, aid).toBeHidden();
  }
});

// この画面は SEB の指定をまだ持たない (#1051) ので、貼り付けの条件を指定していない間は常に案内を出す。
// 「SEB だけを指定した試験」は必ずこの状態に入る
test('/author: 貼り付けの条件を指定していない間は、SEB の指定とは別に決めることを案内する', async ({ page }) => {
  await useV2(page);
  await openAuthorFolder(page, material.folder, material.files);
  await openExportPanel(page);
  await expect(note(page, 'seb-separate')).toBeVisible();
  await page.locator('input[name="author-external-text"][value="deny"]').check();
  await expect(note(page, 'seb-separate')).toBeHidden();
  await page.locator('input[name="author-external-text"][value="unspecified"]').check();
  await expect(note(page, 'seb-separate')).toBeVisible();
});

test('/author: 使えない文字の区分では、書き出さずに理由を出す', async ({ page }) => {
  await useV2(page);
  await openAuthorFolder(page, material.folder, material.files);
  await openExportPanel(page);
  let downloads = 0;
  page.on('download', () => {
    downloads += 1;
  });
  await page.locator('#author-variant').fill('A/B');
  await page.locator('#author-build-btn').click();
  await expect(page.locator('#author-build-error')).toHaveAttribute('data-reason', 'invalid-variant');
  expect(downloads).toBe(0);
});

test('/author: 条件を持てない形式 (exam-package@1) では、入力の条件の選択肢を出さない', async ({ page }) => {
  await openAuthorFolder(page, material.folder, material.files);
  await openExportPanel(page);
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-package-format', 'exam-package@1');
  await expect(page.locator('#author-export-secrets')).toBeVisible();
  await expect(page.locator('#author-export-input')).toBeHidden();
});
