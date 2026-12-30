import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expect, test } from '@playwright/test';
import { EditorApp, installTermsAccepted } from './helpers/app.js';
import { examField, readFolderFile } from './helpers/author.js';
import { exportFromAuthor, trustFreshAuthorityKey } from './helpers/examAuthoring.js';
import { loadExamFixture } from './helpers/examFixture.js';
import { runVerifyCliWithVerdicts } from './helpers/verifyCli.js';
import { VerifyWebApp, expectWebCliParity, proofNames } from './helpers/verifyWeb.js';

/**
 * 監督コードなしの試験 (#1624 / ADR-1624) を、作問から検証まで通す。
 *
 * - 試験の設定で監督コードを省くと、置き場所の案内が出て、書き出しにコードの欄が出ない
 * - 書き出したリンクは、暗号文の代わりに暗号化の前の問題を運び (#1630)、開くと、コードの欄が無いまま「開始」だけで始められる
 * - 提出は `verify-cli --exam-package` に合格するが、時刻アンカーは `exam-t0` にならず、監督コードなしだったと出る。検証 Web も同じ
 *
 * 監督コードの要る試験で欄が出ることは exam-link.spec.ts、ファイルを選んだとき・開けないとき・確かめている間に別のファイルへ
 * 替えたときは editor の unit (ExamStartGate.examPackageV2.test.ts) が見る。
 */

const EXAM = '小テスト.exam.yaml';
const material = {
  folder: 'e2e-1624',
  files: {
    'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\nstarter: p1.c\n',
    'p1.md': '# 最大値\n',
    'p1.c': 'int main(void) { return 0; }\n',
    [EXAM]: 'format: tc-exam/1\nexamId: quiz-1624\nkind: exam\nlanguages: [c]\nproblems: [p1.problem.yaml]\n',
  },
};

test('監督コードを省いて書き出した試験は、リンクから「開始」だけで始まり、提出は検証に通るが exam-t0 にはならない', async ({
  page,
  context,
}) => {
  if (!loadExamFixture()) {
    if (process.env.CI) throw new Error('exam fixture is missing: run `npm run setup -w @typedcode/e2e`');
    test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
  }
  const keyId = 'exam-e2e-author-1624';
  const keys = await trustFreshAuthorityKey(page, keyId);
  const exported = await exportFromAuthor(page, material, keyId, keys.privateJwk, async () => {
    await expect(examField(page, 'proctor-code')).toHaveValue('required');
    await examField(page, 'proctor-code').selectOption('none');
    await expect(page.locator('[data-exam-form] [data-note="no-proctor-code"]')).toBeVisible();
  });
  expect(await readFolderFile(page, material.folder, EXAM)).toBe(`${material.files[EXAM]}proctorCode: false\n`);
  await expect(page.locator('#author-export-secrets [data-note="no-proctor-code"]')).toBeVisible();
  await expect(page.locator('#author-token')).toBeHidden();
  await expect(page.locator('#author-copy-token-btn')).toHaveCount(0);

  const section = page.locator('.author-link');
  await section.locator('[data-exam-link="browser"]').click();
  await expect(section.locator('[role="status"]')).toHaveAttribute('data-copied', 'browser');
  const link = await page.evaluate(() => navigator.clipboard.readText());
  const carried = JSON.parse(
    gunzipSync(Buffer.from(new URL(link).hash.slice('#tcexam='.length), 'base64url')).toString('utf8')
  );
  const { ciphertext: _ciphertext, ...cipher } = JSON.parse(readFileSync(exported.path, 'utf8')).cipher;
  expect(carried.cipher).toEqual({ ...cipher, plaintext: expect.stringContaining('# 最大値') });

  await installTermsAccepted(context);
  const exam = await context.newPage();
  const app = new EditorApp(exam);
  await exam.goto(link);
  await expect(exam).toHaveURL(/\/w\/exam\/quiz-1624$/, { timeout: 60_000 });
  await app.answerScreenShareChoice('share');
  await app.waitExamGateStep('unlock');
  await app.startExamWithoutCode();
  await app.typeCode('int a;\n');
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();

  const [name] = await proofNames(zipPath);
  const cli = runVerifyCliWithVerdicts(zipPath, ['--mode', 'fast', '--exam-package', exported.path], {
    examAuthorityKeys: true,
    examAuthorityKeysModule: keys.keysModule,
  });
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  // stdout のまま残す理由: 束縛の内訳と監督コードの有無は、人向けの出力にしか無い
  expect(cli.stdout).toMatch(/Binding:\s+PASS/);
  expect(cli.stdout).toMatch(/Proctor code:\s+none/);
  expect(cli.verdicts.map((verdict) => verdict.assurance.temporal)).not.toContain('exam-t0');

  const web = new VerifyWebApp(await context.newPage());
  await web.open('fast');
  await web.load([zipPath]);
  await web.readVerdict(name!);
  expect(await web.proctorCode(), 'package を渡す前から、監督コードなしだと分かる').toBe('none');
  await web.loadExamPackage(exported.path);
  // 束縛を確かめ終わると、封印 starter との照合の行が出る
  await expect(web.page.locator('#exam-starter-row')).toHaveAttribute('data-starter', 'matched', { timeout: 60_000 });
  await web.waitSettled();
  const verdict = await web.readVerdict(name!);
  expect([verdict.temporal === 'exam-t0', await web.proctorCode()]).toEqual([false, 'none']);
  expectWebCliParity([verdict], cli);
});
