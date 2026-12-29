import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  editorGroup,
  examField,
  exportReasons,
  openAuthorFolder,
  openExportView,
  readFolderFile,
} from './helpers/author.js';
import { exportFromAuthor, SEB_FILE, trustFreshAuthorityKey } from './helpers/examAuthoring.js';

/**
 * 作問画面で Safe Exam Browser の設定ファイル (`.seb`) を選んで書き出す (#1605 / ADR-1605)。
 *
 * - フォルダの外の `.seb` を取り込むと、試験定義の隣に置かれて選ばれ、その Config Key が `.tcexam` に入る。リンクは SEB 用だけになる
 * - 使えない `.seb` は、書き出す前から理由に出て、押すと設定の節が開く
 *
 * 警告の中身と、読めない `.seb` の種類は author の unit (sebWarnings.test.ts / examSeb.test.ts) が見る。
 */

const EXAM = '試験/期末.exam.yaml';
const material = {
  folder: 'e2e-1605',
  files: {
    'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\n',
    'p1.md': '# 最大値\n',
    [EXAM]: 'format: tc-exam/1\nexamId: final-1605\nkind: exam\nlanguages: [c]\nproblems: [../p1.problem.yaml]\n',
  },
};

test('/author: 取り込んで選んだ .seb の Config Key が書き出した .tcexam に入り、リンクは SEB 用だけになる', async ({
  page,
}) => {
  const keyId = 'exam-e2e-author-1605';
  const { privateJwk } = await trustFreshAuthorityKey(page, keyId);
  const exported = await exportFromAuthor(page, material, keyId, privateJwk, async () => {
    await expect(examField(page, 'seb')).toHaveValue('');
    const chooser = page.waitForEvent('filechooser');
    await page.locator('[data-action="import-seb"]').click();
    await (await chooser).setFiles(SEB_FILE.path);

    await expect(examField(page, 'seb')).toHaveValue('試験/local-exam-capture.seb');
    const summary = page.locator('[data-seb-summary]');
    await expect(summary).toHaveAttribute('data-config-key', SEB_FILE.configKey.slice(0, 8));
    await expect(summary).toHaveAttribute('data-start-host', 'localhost:8090');
    await expect(page.locator('[data-seb-warning]')).toHaveCount(1);
    await expect(page.locator('[data-seb-warning="screen-capture"]')).toBeVisible();
  });

  const file = JSON.parse(readFileSync(exported.path, 'utf8')) as Record<string, unknown>;
  expect(file.seb).toEqual({ configKeys: [SEB_FILE.configKey] });
  expect(await readFolderFile(page, material.folder, EXAM)).toBe(
    `${material.files[EXAM].replace('tc-exam/1', 'tc-exam/3')}seb: local-exam-capture.seb\n`
  );
  const links = page.locator('.author-link [data-exam-link]');
  await expect(links).toHaveCount(1);
  await expect(links).toHaveAttribute('data-exam-link', 'seb');
});

test('/author: 選んだ .seb の警告は書き出しのビューにも出て、押すと試験の設定の節が開く', async ({ page }) => {
  await openAuthorFolder(page, material.folder, {
    ...material.files,
    'quiz.seb': readFileSync(SEB_FILE.path, 'utf8'),
    [EXAM]: `${material.files[EXAM]}seb: ../quiz.seb\n`,
  });
  await openExportView(page);
  const warnings = page.locator('[data-export-seb-warnings]');
  await expect(warnings).toHaveAttribute('data-export-seb-warnings', '1');
  await expect(exportReasons(page)).toHaveCount(0);
  await warnings.click();
  await expect(editorGroup(page)).toHaveAttribute('data-active-path', EXAM);
  await expect(page.locator('[data-exam-section="seb"] > h3')).toBeFocused();
});

test('/author: 暗号化された .seb は、書き出せない理由に出て、押すと試験の設定の節が開く', async ({ page }) => {
  await openAuthorFolder(page, material.folder, {
    ...material.files,
    'quiz.seb': 'pswd-encrypted',
    [EXAM]: `${material.files[EXAM]}seb: ../quiz.seb\n`,
  });
  await openExportView(page);
  await exportReasons(page, 'invalid-seb').click();
  await expect(examField(page, 'seb')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('[data-exam-section="seb"] > h3')).toBeFocused();
});
