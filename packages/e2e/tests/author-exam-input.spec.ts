import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import {
  examField,
  examForm,
  exportReasons,
  openAuthorFolder,
  openExamSettings,
  openExportView,
  readFolderFile,
} from './helpers/author.js';
import { exportFromAuthor, SEB_FILE, trustFreshAuthorityKey } from './helpers/examAuthoring.js';

/**
 * 作問画面の試験の設定で、入力の条件 (外からの貼り付けの可否と、補助を切るか) を選んで書き出す (#1321 / ADR-1017、置き場は
 * 試験定義のファイル = ADR-1445)。
 *
 * 条件を持てるのは既定の `exam-package@2` だけで、dev の上書き (`typedcode.dev.proofSpec=legacy`) で
 * legacy の `.tcexam` にした画面には選択肢を出さない。書き出した条件の署名と形は shared の unit が見る。
 */

const EXAM = '期末.exam.yaml';
const KEY_ID = 'exam-e2e-author-1321';
const material = {
  folder: 'e2e-1321',
  files: {
    'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\n',
    'p1.md': '# 最大値\n',
    [EXAM]: 'format: tc-exam/1\nexamId: final-1321\nkind: exam\nlanguages: [c]\nproblems: [p1.problem.yaml]\n',
  },
};

const note = (page: Page, name: 'accommodation' | 'seb-separate') => page.locator(`[data-note="${name}"]`);
const readPackage = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

test('/author: 入力の条件を選ばずに書き出すと、条件も区分も無い問題パッケージになる', async ({ page }) => {
  const { privateJwk } = await trustFreshAuthorityKey(page, KEY_ID);
  const exported = await exportFromAuthor(page, material, KEY_ID, privateJwk, async () => {
    await expect(examField(page, 'external-text')).toHaveValue('unspecified');
    await expect(examField(page, 'assist')).toHaveValue('unspecified');
    await expect(note(page, 'accommodation')).toBeHidden();
  });
  const file = readPackage(exported.path);
  expect([exported.filename, file.specVersion, file.variant, file.input]).toEqual(['final-1321.tcexam', 2, null, null]);
});

test('/author: 選んだ貼り付けの条件・補助・区分が、書き出した問題パッケージに入る', async ({ page }) => {
  const { privateJwk } = await trustFreshAuthorityKey(page, KEY_ID);
  const exported = await exportFromAuthor(page, material, KEY_ID, privateJwk, async () => {
    await examField(page, 'external-text').selectOption('deny');
    await expect(page.locator('[data-assist="completion"]')).toBeHidden();
    await examField(page, 'assist').selectOption('specified');
    await page.locator('[data-assist="completion"]').uncheck();
    await examField(page, 'variant').fill('B');
  });
  const file = readPackage(exported.path);
  expect([exported.filename, file.variant, file.input]).toEqual([
    'final-1321-B.tcexam',
    'B',
    { externalText: 'deny', assist: { completion: false, brackets: true, indent: true } },
  ]);
});

test('/author: 貼り付けを禁止するか補助を切ると、区分を分ける配慮の手順を案内する', async ({ page }) => {
  await openAuthorFolder(page, material.folder, material.files);
  await openExamSettings(page, EXAM);
  const accommodation = note(page, 'accommodation');

  await examField(page, 'external-text').selectOption('allow');
  await expect(accommodation).toBeHidden();
  await examField(page, 'external-text').selectOption('deny');
  await expect(accommodation).toBeVisible();
  await examField(page, 'external-text').selectOption('unspecified');
  await expect(accommodation).toBeHidden();

  await examField(page, 'assist').selectOption('specified');
  await expect(accommodation).toBeHidden();
  for (const aid of ['completion', 'brackets', 'indent']) {
    await page.locator(`[data-assist="${aid}"]`).uncheck();
    await expect(accommodation, aid).toBeVisible();
    await page.locator(`[data-assist="${aid}"]`).check();
    await expect(accommodation, aid).toBeHidden();
  }
});

test('/author: SEB を指定して貼り付けの条件を指定していない間は、別に決めることを案内する', async ({ page }) => {
  await openAuthorFolder(page, material.folder, { ...material.files, 'quiz.seb': readFileSync(SEB_FILE.path, 'utf8') });
  await openExamSettings(page, EXAM);
  await expect(note(page, 'seb-separate')).toBeHidden();
  await examField(page, 'seb').selectOption('quiz.seb');
  await expect(note(page, 'seb-separate')).toBeVisible();
  await examField(page, 'external-text').selectOption('deny');
  await expect(note(page, 'seb-separate')).toBeHidden();
  await examField(page, 'external-text').selectOption('unspecified');
  await expect(note(page, 'seb-separate')).toBeVisible();
});

test('/author: 使えない文字の区分は、欄の誤りにして保存しない', async ({ page }) => {
  await openAuthorFolder(page, material.folder, material.files);
  await openExamSettings(page, EXAM);
  await examField(page, 'variant').fill('A/B');
  await expect(examField(page, 'variant')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#author-root')).toHaveAttribute('data-dirty-count', '0');
  expect(await readFolderFile(page, material.folder, EXAM)).toBe(material.files[EXAM]);
});

test('/author: 手で書いた使えない文字の区分は、押す前から理由に出て、押しても書き出さない', async ({ page }) => {
  await openAuthorFolder(page, material.folder, {
    ...material.files,
    [EXAM]: `${material.files[EXAM]}variant: A/B\n`,
  });
  let downloads = 0;
  page.on('download', () => {
    downloads += 1;
  });
  await openExportView(page);
  await expect(exportReasons(page, 'invalid-variant')).toBeVisible();
  await page.locator('#author-build-btn').click();
  await expect(page.locator('#author-build-error')).toHaveAttribute('data-reason', 'invalid-variant');
  expect(downloads).toBe(0);
  // 理由を押すと、直す節が開く
  await exportReasons(page, 'invalid-variant').click();
  await expect(examField(page, 'variant')).toHaveValue('A/B');
  await expect(page.locator('[data-exam-section="variant"] > h3')).toBeFocused();
});

test('/author: 条件を持てない形式 (legacy の .tcexam) では、入力の条件の選択肢を出さない', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('typedcode.dev.proofSpec', 'legacy'));
  await openAuthorFolder(page, material.folder, material.files);
  await openExamSettings(page, EXAM);
  await expect(examForm(page).locator('[data-exam-section="basic"]')).toBeVisible();
  await expect(examForm(page).locator('[data-exam-section="input"]')).toBeHidden();
  await expect(examForm(page).locator('[data-exam-section="variant"]')).toBeHidden();
  await openExportView(page);
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-package-format', 'legacy');
  await expect(page.locator('#author-export-secrets')).toBeVisible();
});
