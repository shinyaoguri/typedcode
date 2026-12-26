import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { EditorApp, readProofJson, type ProofCheckpoint } from './helpers/app.js';
import { authorUrl, openAuthorFolder } from './helpers/author.js';
import { exportFromAuthor, openExportPanel, trustFreshAuthorityKey } from './helpers/examAuthoring.js';
import { EXAM_STRICT_FLAGS, loadExamFixture } from './helpers/examFixture.js';
import { runVerifyCli, runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * 既定の試験の仕様 (exam-package@2 / typing-proof@2) の実ブラウザでの round-trip (#1144 / #1402)。
 *
 * 作問画面が書き出した exam-package@2 → 受験 → リロード → 受験の続き → export → `verify-cli --exam-package` が束縛まで
 * pass し、問題文だけが違う同じ試験 (同じ examId・同じ鍵) のパッケージでは落ちる。
 *
 * dev の上書きをしない既定の作問画面と editor で見る (URL のクエリの上書きは、入口 `/exam` から作業スペースへ移るときに
 * 失われるので、上書きするときは localStorage `typedcode.dev.proofSpec` を使う)。作問画面の鍵はテストが作る使い捨てで、
 * editor には `page.route` で、verify-cli には `examAuthorityKeysModule` で公開鍵を渡す (秘密鍵はディスクに置かない)。
 * fixture は出題者鍵の一覧 (fixtures/exam/authority-keys.mjs) の配信にだけ要る。無いとき CI では落とし、手元では skip する。
 *
 * legacy の `.tcexam` (dev で作問画面を legacy に戻して書き出したもの) は、既定の editor のゲートが `legacy-format` で
 * 拒否する (#937 / #916 の決定 3)。
 */

const material = (folder: string, statement: string) => ({
  folder,
  files: {
    'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\nstarter: p1.c\n',
    'p1.md': `# ${statement}\n`,
    'p1.c': 'int main(void) { /* STARTER-1144 */ return 0; }\n',
    '期末.exam.yaml':
      'format: tc-exam/1\nexamId: final-1144\nkind: exam\nlanguages: [c]\nproblems: [p1.problem.yaml]\n',
  },
});

function requireFixture(): void {
  if (loadExamFixture()) return;
  if (process.env.CI) throw new Error('exam fixture is missing: `npm run setup -w @typedcode/e2e` did not generate it');
  test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
}

test('既定の作問画面が書き出した exam-package@2 を既定の editor で受験した typing-proof@2 の proof は、リロードを挟んでも、verify-cli で同じ問題パッケージとの照合が通り、別の問題のパッケージでは落ちる', async ({
  page,
}) => {
  requireFixture();
  const keyId = 'exam-e2e-author-1144';
  const keys = await trustFreshAuthorityKey(page, keyId);

  const exported = await exportFromAuthor(page, material('e2e-1144', '最大値'), keyId, keys.privateJwk);
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-package-format', 'exam-package@2');
  await expect(page.locator('#author-embed-pubkey-field')).toBeHidden();
  const file = JSON.parse(readFileSync(exported.path, 'utf8')) as Record<string, unknown>;
  expect([file.kind, file.specVersion, file.seb]).toEqual(['exam-package', 2, null]);
  // 公開鍵は同梱しない (#916 の決定 6)
  expect(file).not.toHaveProperty('publicKeyJwk');
  // 結果の画面が書き出しのボタンを覆うので、閉じてから次を書き出す
  await page.locator('#author-result-close').click();
  const other = await exportFromAuthor(page, material('e2e-1144-other', '最小値'), keyId, keys.privateJwk);

  const app = new EditorApp(page);
  await app.openExam(exported.path);
  await app.waitExamAttestation();
  await app.unlockExam(exported.code);
  const tabs = async () => (await app.snapshot()).tabs.map((t) => [t.filename, t.proofSpec]);
  expect(keys.wasTrusted(), 'the gate loaded the authority keys through the route').toBe(true);
  expect(await tabs()).toEqual([['p1.c', 'typing-proof@2']]);
  await expect(page.locator('#problem-panel')).toContainText('最大値');
  await app.typeCode('int a;\n');
  await app.waitForSynced();

  // リロードしても監督コードは要らず、同じ仕様のタブと問題文に戻り、続きを書ける
  const before = await app.eventCount();
  await page.reload();
  await app.answerScreenShareChoice('share');
  await app.waitReady();
  expect(await tabs()).toEqual([['p1.c', 'typing-proof@2']]);
  expect(await app.eventCount()).toBeGreaterThanOrEqual(before);
  await expect(page.locator('#problem-panel')).toContainText('最大値');
  await app.typeCode('int b;\n');
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();

  const proof = (await readProofJson(zipPath)) as {
    specVersion?: number;
    exam?: { packageSpec?: string };
    checkpoints?: ProofCheckpoint[];
  };
  expect([proof.specVersion, proof.exam?.packageSpec]).toEqual([2, 'exam-package@2']);
  const signed = (proof.checkpoints ?? []).filter((cp) => cp.signature);
  expect(signed.length, 'at least one signed checkpoint').toBeGreaterThan(0);

  const verifyAgainst = (packagePath: string) =>
    runVerifyCliWithResult(zipPath, [...EXAM_STRICT_FLAGS, '--exam-package', packagePath], {
      examAuthorityKeys: true,
      examAuthorityKeysModule: keys.keysModule,
    });
  const same = verifyAgainst(exported.path);
  expect(same.exitCode, same.stdout + same.stderr).toBe(0);
  expect(same.results[0]).toMatchObject({ spec: 'typing-proof@2', valid: true, policyViolations: [] });
  expect(same.stdout).toMatch(/Root binding:\s+PASS/);
  expect(same.stdout).toMatch(/Binding:\s+PASS/);

  const different = verifyAgainst(other.path);
  expect(different.exitCode, different.stdout + different.stderr).toBe(1);
  // 落ちた理由は問題との照合だけ (proof 自身の root は合っている)
  expect(different.stdout).toMatch(/Root binding:\s+PASS/);
  expect(different.stdout).toMatch(/Binding:\s+FAIL/);

  // 負のオラクル: この鍵を信頼しない (fixture の鍵だけの) verify-cli は通さない
  const untrusted = runVerifyCli(zipPath, ['--mode', 'fast', '--exam-package', exported.path], {
    examAuthorityKeys: true,
  });
  expect(untrusted.exitCode, untrusted.stdout + untrusted.stderr).toBe(1);
});

test('dev で作問画面を legacy に戻すと legacy の .tcexam を書き (公開鍵の同梱の選択肢も出る)、既定の editor のゲートはそれを legacy-format で拒否する', async ({
  page,
}) => {
  requireFixture();
  const keys = await trustFreshAuthorityKey(page, 'exam-e2e-author-937-legacy');
  // 上書きは author の origin だけに置く (editor は既定のまま = legacy の .tcexam を開かない)
  const authorOrigin = new URL(authorUrl()).origin;
  await page.addInitScript((origin) => {
    if (window.location.origin === origin) window.localStorage.setItem('typedcode.dev.proofSpec', 'legacy');
  }, authorOrigin);

  const legacyMaterial = material('e2e-937-legacy', '最大値');
  await openAuthorFolder(page, legacyMaterial.folder, legacyMaterial.files);
  await openExportPanel(page);
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-package-format', 'legacy');
  await expect(page.locator('#author-embed-pubkey-field')).toBeVisible();

  const exported = await exportFromAuthor(page, legacyMaterial, 'exam-e2e-author-937-legacy', keys.privateJwk);
  const file = JSON.parse(readFileSync(exported.path, 'utf8')) as Record<string, unknown>;
  expect([file.kind, file.formatVersion]).toEqual([undefined, 1]);

  // #916 の決定 3: 既定の editor は legacy の .tcexam を開かず、作問画面で書き出し直すよう案内する
  const app = new EditorApp(page);
  await app.openExamEntry();
  await page.locator('#exam-gate-file').setInputFiles(exported.path);
  await expect(page.locator('#exam-gate-error')).toHaveAttribute('data-reason', 'legacy-format');
  expect(await app.appState()).toBe('gate');
});
