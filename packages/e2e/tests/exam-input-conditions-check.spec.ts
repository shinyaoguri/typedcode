import { expect, test, type Page } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { loseSavedExamPackage, sealExam, START_TOKEN } from './helpers/sealedExam.js';
import { runVerifyCliWithResult, type CliResultEntry } from './helpers/verifyCli.js';
import { VerifyWebApp } from './helpers/verifyWeb.js';

/**
 * 問題パッケージの入力条件と、実際のエディタが残した記録の照合 (#1324 / ADR-1017 決定 5)。
 *
 * - 条件どおりに受けた答案は、`--require-input-conditions` を付けても受理される
 * - 保存した問題パッケージを読めずに再開すると、条件が外れたまま続く。その間の貼り付けと補助は、要件を立てたときだけ exit 1 になる
 * - 検証 Web の試験束縛のカードは、verify-cli と同じ結果を示す
 */

const EXAM_ID = 'check-1324';
const FLAG = '--require-input-conditions';

async function startExam(page: Page) {
  const exam = await sealExam(page, {
    examId: EXAM_ID,
    seb: null,
    input: { externalText: 'deny', assist: { completion: true, brackets: true, indent: false } },
    problems: [{ problemId: 'p1', statement: '# Problem 1\n' }],
  });
  const app = new EditorApp(page);
  await app.openExam(exam.path);
  await app.unlockExam(START_TOKEN);
  const verify = (zipPath: string, ...flags: string[]) => {
    const { exitCode, results } = runVerifyCliWithResult(zipPath, ['--exam-package', exam.path, ...flags], {
      examAuthorityKeys: true,
      examAuthorityKeysModule: exam.keysModule,
    });
    expect(results).toHaveLength(1);
    return { exitCode, result: results[0]! };
  };
  return { app, exam, verify };
}

async function exportZip(app: EditorApp): Promise<string> {
  await app.waitForSynced();
  return app.exportViaLogButton();
}

/** 検証 Web に答案と問題パッケージを渡し、verify-cli と同じ結果が出ることを見る */
async function expectSameInWeb(page: Page, zipPath: string, packagePath: string, cli: CliResultEntry): Promise<void> {
  if (cli.inputConditions?.status !== 'evaluated') throw new Error('verify-cli did not compare the input conditions');
  const { externalInput, assist } = cli.inputConditions;
  const web = new VerifyWebApp(page);
  await web.open('fast');
  await web.load([zipPath]);
  await web.readVerdict(cli.filename);
  expect(await web.inputConditions(), '問題パッケージを渡すまでは何も出さない').toBeNull();

  await web.loadExamPackage(packagePath);
  await expect
    .poll(() => web.inputConditions())
    .toEqual({
      state: 'compared',
      externalInput: {
        code: externalInput.code,
        count: externalInput.eventIndexes.length,
        unconfirmed: externalInput.unconfirmedInternalPastes.length,
      },
      assist: { code: assist.code, turnedOff: assist.turnedOff, differences: assist.differences.length },
    });
}

test('条件どおりに受けた答案は、要件を立てても受理され、検証 Web と verify-cli が同じ結果を示す', async ({ page }) => {
  const { app, exam, verify } = await startExam(page);
  await app.typeCode('int a;\nint b;');
  const zipPath = await exportZip(app);

  const { exitCode, result } = verify(zipPath, FLAG);
  expect([exitCode, result.valid, result.policyViolations]).toEqual([0, true, []]);
  expect(result.inputConditions).toMatchObject({
    externalInput: { code: 'external-input-none' },
    assist: { code: 'assist-as-specified', turnedOff: ['indent'] },
  });
  await expectSameInWeb(page, zipPath, exam.path, result);
});

test('条件が外れたまま続けた答案は、要件を立てたときだけ受理されず、検証 Web と verify-cli が同じ結果を示す', async ({
  page,
}) => {
  const { app, exam, verify } = await startExam(page);
  await app.typeCode('int a;');
  await app.waitForSynced();
  await loseSavedExamPackage(page, EXAM_ID);
  await page.reload();
  await app.answerScreenShareChoice('share');
  await app.waitReady();
  await app.pasteExternalText('int outside;');
  const zipPath = await exportZip(app);

  const advisory = verify(zipPath);
  expect([advisory.exitCode, advisory.result.valid, advisory.result.policyViolations]).toEqual([0, true, []]);
  const required = verify(zipPath, FLAG);
  expect([required.exitCode, required.result.valid, required.result.integrityValid]).toEqual([1, false, true]);
  expect(required.result.policyViolations).toEqual(['external-input-recorded', 'assist-differs']);
  expect(required.result.inputConditions).toEqual(advisory.result.inputConditions);
  expect(advisory.result.inputConditions).toMatchObject({ externalInput: { eventIndexes: [expect.any(Number)] } });
  await expectSameInWeb(page, zipPath, exam.path, advisory.result);
});
