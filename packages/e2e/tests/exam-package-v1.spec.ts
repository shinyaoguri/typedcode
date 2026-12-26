import { test, expect } from '@playwright/test';
import { EditorApp, readProofJson } from './helpers/app.js';
import { EXAM_STRICT_FLAGS, loadExamFixture } from './helpers/examFixture.js';
import { runVerifyCli, runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * `exam-package@1` の問題パッケージ (既定が `exam-package@2` になる前に書き出したもの。#1402) を既定の editor で開くと、
 * typing-proof@1 で記録し、`verify-cli --exam-package` が束縛まで pass する。別の exam-package@1・legacy の `.tcexam`・
 * 出題者鍵を信頼しない registry では通らない (負のオラクル)。
 *
 * fixture (`buildExamPackageV1` で作った p1.v1.json) が無いとき CI では落とし (setup の配線の壊れ)、ローカルでは skip する。
 */

const fixture = loadExamFixture();

/** fixture が無いときの扱い (CI は配線の壊れなので落とし、手元は skip)。あれば fixture を返す */
function requireFixture() {
  if (!fixture) {
    if (process.env.CI)
      throw new Error('exam fixture is missing: `npm run setup -w @typedcode/e2e` did not generate it');
    test.skip(true, 'exam fixture 未生成 (npm run setup -w @typedcode/e2e で作る)');
    throw new Error('unreachable');
  }
  return fixture;
}

const ANSWER = 'int main(void) {\n  return 0;\n}\n';

test('exam-package@1 の fixture: 解錠 → 打鍵 → export → verify-cli --exam-package が束縛まで pass し、別のパッケージ・legacy・信頼しない registry では通らない', async ({
  page,
}) => {
  const f = requireFixture();
  const app = new EditorApp(page);
  await app.openExam(f.packageV1Path);
  await app.unlockExam(f.code);
  await app.typeCode(ANSWER);
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();

  // typing-proof@1 の proof として記録されている (root の anchor に束縛される。legacy の `exam` ブロックは無い)
  const proof = (await readProofJson(zipPath)) as { kind?: string };
  expect(proof.kind, 'typing-proof@1 の proof は kind を持つ').toBe('typing-proof');

  const ok = runVerifyCliWithResult(zipPath, [...EXAM_STRICT_FLAGS, '--exam-package', f.packageV1Path], {
    examAuthorityKeys: true,
  });
  expect(ok.exitCode, ok.stdout + ok.stderr).toBe(0);
  expect(ok.results[0]!.spec).toBe('typing-proof@1');
  // exit 0 だけでは束縛ブロックの欠落を見逃すので、束縛の PASS 行を固定する (1 行にまとまる)
  expect(ok.stdout).toContain('--- Exam binding (ADR-0006) ---');
  expect(ok.stdout).toMatch(/Root binding:\s+PASS/);
  expect(ok.stdout).toMatch(/Binding:\s+PASS/);

  const other = runVerifyCli(zipPath, ['--mode', 'fast', '--exam-package', f.otherPackageV1Path], {
    examAuthorityKeys: true,
  });
  expect(other.exitCode, other.stdout + other.stderr).toBe(1);

  const legacy = runVerifyCli(zipPath, ['--mode', 'fast', '--exam-package', f.legacyPackagePath], {
    examAuthorityKeys: true,
  });
  expect(legacy.exitCode, legacy.stdout + legacy.stderr).toBe(1);

  const untrusted = runVerifyCli(zipPath, ['--mode', 'fast', '--exam-package', f.packageV1Path]);
  expect(untrusted.exitCode, untrusted.stdout + untrusted.stderr).toBe(1);
});
