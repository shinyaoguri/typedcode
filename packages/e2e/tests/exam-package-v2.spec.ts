import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { EditorApp, readProofJson, type ProofCheckpoint } from './helpers/app.js';
import { exportFromAuthor, trustFreshAuthorityKey } from './helpers/examAuthoring.js';
import { EXAM_STRICT_FLAGS, loadExamFixture } from './helpers/examFixture.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * 試験の次の仕様 (exam-package@2 / typing-proof@2) の実ブラウザでの round-trip (#1144、親 #1138)。
 *
 * 作問画面が書き出した exam-package@2 → 受験 → リロード → 受験の続き → export → `verify-cli --exam-package` が束縛まで
 * pass し、問題文だけが違う同じ試験 (同じ examId・同じ鍵) のパッケージでは落ちる。
 *
 * 形式がまだ凍結していないので、書き出すのも開くのも dev の上書き (localStorage `typedcode.dev.proofSpec=typing-proof@2`) の
 * ときだけ。URL のクエリの上書きは、入口 (`/exam`) から作業スペースへ移るときに失われるので使わない。上書きの無い editor が
 * exam-package@2 を断ることは scenarios/exam-gate.spec.ts が見る。**固定の @2 のファイルは置かない** (その場で書き出す)。
 * fixture は出題者鍵の一覧 (fixtures/exam/authority-keys.mjs) の配信にだけ要る。無いとき CI では落とし、手元では skip する。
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

test('exam-package@2 で受験した typing-proof@2 の proof は、リロードを挟んでも、verify-cli で同じ問題パッケージとの照合が通り、別の問題のパッケージでは落ちる', async ({
  page,
}) => {
  if (!loadExamFixture()) {
    if (process.env.CI)
      throw new Error('exam fixture is missing: `npm run setup -w @typedcode/e2e` did not generate it');
    test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
  }
  const keyId = 'exam-e2e-author-1144';
  const keys = await trustFreshAuthorityKey(page, keyId);
  await page.addInitScript(() => window.localStorage.setItem('typedcode.dev.proofSpec', 'typing-proof@2'));

  const exported = await exportFromAuthor(page, material('e2e-1144', '最大値'), keyId, keys.privateJwk);
  await expect(page.locator('#author-build-btn')).toHaveAttribute('data-package-format', 'exam-package@2');
  await expect(page.locator('#author-embed-pubkey-field')).toBeHidden();
  const file = JSON.parse(readFileSync(exported.path, 'utf8')) as Record<string, unknown>;
  expect([file.kind, file.specVersion, file.seb]).toEqual(['exam-package', 2, null]);
  // 結果の画面が書き出しのボタンを覆うので、閉じてから次を書き出す
  await page.locator('#author-result-close').click();
  const other = await exportFromAuthor(page, material('e2e-1144-other', '最小値'), keyId, keys.privateJwk);

  const app = new EditorApp(page);
  await app.openExam(exported.path);
  await app.unlockExam(exported.code);
  const tabs = async () => (await app.snapshot()).tabs.map((t) => [t.filename, t.proofSpec]);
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
});
