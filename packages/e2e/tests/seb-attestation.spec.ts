import { devices, expect, test, type Page } from '@playwright/test';
import { type EditorApp, type ProofEvent, readAllProofEvents, readProofEvents } from './helpers/app.js';
import { EXAM_STRICT_FLAGS } from './helpers/examFixture.js';
import { injectApiFault } from './helpers/faults.js';
import { chooseSebExamFile, installSebWithConfigKey, SEB_TOKENS, waitSebAttested, watchSebApi } from './helpers/seb.js';
import { sealExam, START_TOKEN } from './helpers/sealedExam.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * Safe Exam Browser (SEB) の中で受験したことを、Workers が署名してチェーンに残す (#1052 / ADR-0064 の Decision 3)。
 *
 * 本物の Workers (dev サーバ) と、URL から実機と同じ計算をする偽の SEB (helpers/seb.ts) を通し、次を確かめる:
 * - SEB の中で受けた提出物は、verify-cli の `--require-seb` に合格する。URL に nonce は残らない
 * - 読み込み直すと、同じ作業スペースのまま、起動ごとの記録が足される。URL に nonce が残っていても、ほかのクエリを保って外す
 * - `/api/seb/*` に届かなくても、入力と書き出しはできる (記録が無いだけ)
 * - SEB の外では `/api/seb/*` を呼ばない
 *
 * 失敗の分け方・試し直し・タブが閉じたときなどは、editor の `SebAttestationRecorder.test.ts` が見る。
 */

const EXAM_ID = 'seb-1052';
const CONFIG_KEY = 'a'.repeat(64);
const CODE = 'int a;\n';

interface SebExam {
  app: EditorApp;
  /** 書き出した ZIP を、この試験のパッケージと `--require-seb` で検証する */
  verifyRequiringSeb(zipPath: string): ReturnType<typeof runVerifyCliWithResult>;
}

/** SEB を指定した試験 (`problems` 問) を選び、監督コードを入れる段まで進める */
async function chooseExam(page: Page, entry: '/seb/exam' | '/exam', problems = 1): Promise<SebExam> {
  const exam = await sealExam(page, {
    examId: EXAM_ID,
    seb: { configKeys: [CONFIG_KEY] },
    input: null,
    problems: Array.from({ length: problems }, (_, i) => ({
      problemId: `p${i + 1}`,
      statement: `# Problem ${i + 1}\n`,
    })),
  });
  const app = await chooseSebExamFile(page, entry, { examId: EXAM_ID, path: exam.path });
  const flags = [...EXAM_STRICT_FLAGS, '--exam-package', exam.path, '--require-seb'];
  const trust = { examAuthorityKeys: true, examAuthorityKeysModule: exam.keysModule } as const;
  return { app, verifyRequiringSeb: (zipPath) => runVerifyCliWithResult(zipPath, flags, trust) };
}

const attestationsIn = (events: readonly ProofEvent[]): ProofEvent[] =>
  events.filter(({ type }) => type === 'sebAttestation');

test.describe('SEB の中で受けた、SEB 指定の試験', () => {
  test.use({ userAgent: `${devices['Desktop Chrome'].userAgent}${SEB_TOKENS}` });
  test.beforeEach(({ page }) => installSebWithConfigKey(page, CONFIG_KEY));

  test('どの問題のタブにも署名つきの記録が付き、verify-cli の --require-seb に合格して、URL に nonce が残らない', async ({
    page,
  }) => {
    const api = watchSebApi(page);
    const { app, verifyRequiringSeb } = await chooseExam(page, '/seb/exam', 2);
    await app.waitExamGateStep('unlock');
    await app.waitExamAttestation();
    await app.unlockExam(START_TOKEN);
    await app.typeCode(CODE);
    await waitSebAttested(page, api, 2);
    await app.waitForSynced();

    const zipPath = await app.exportViaLogButton();
    const proofs = [...(await readAllProofEvents(zipPath)).values()];
    expect(proofs.map((events) => attestationsIn(events).length)).toEqual([1, 1]);
    expect(proofs.flat().map(({ type }) => type)).not.toContain('sebAbsent');

    const result = verifyRequiringSeb(zipPath);
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    expect(result.results.map(({ seb }) => seb?.code)).toEqual(['seb-match', 'seb-match']);
  });

  test('読み込み直すたびに記録が足され、URL に残った nonce はほかのクエリを保って外れ、答案は残る', async ({
    page,
  }) => {
    const api = watchSebApi(page);
    const { app, verifyRequiringSeb } = await chooseExam(page, '/seb/exam');
    await app.waitExamGateStep('unlock');
    await app.waitExamAttestation();
    // URLSearchParams で書き直すと変わる書き方のクエリ
    const query = '?a=1+2%20x&b';
    await page.evaluate((search) => history.replaceState(history.state, '', search), query);
    const url = page.url();
    expect(url.endsWith(query)).toBe(true);
    await app.unlockExam(START_TOKEN);
    await app.typeCode(CODE);
    const code = await app.editorValue();
    await waitSebAttested(page, api, 1);
    expect(page.url()).toBe(url);

    await app.reloadAndResume();
    await waitSebAttested(page, api, 2);
    expect(page.url()).toBe(url);

    // 署名を待っている間 (nonce が URL にある間) に読み込み直す
    const hang = await injectApiFault(page, 'seb/attest', 'hang');
    await app.reloadAndResume();
    await expect.poll(hang.calls).toBe(1);
    expect(page.url()).toContain(`${query}&sebNonce=`);
    // 次の記録が始まる前 (nonce を取れない間) に、起動の処理だけで URL が元に戻っている
    const refused = await injectApiFault(page, 'seb/nonce', '503');
    await app.reloadAndResume();
    await expect.poll(refused.calls).toBeGreaterThan(0);
    expect(page.url()).toBe(url);
    // 止めた署名の要求は、読み込み直しで取り消された後に外す (先に外すと Workers に届き、読み込み直す前に記録が付く)
    await hang.remove();
    expect(api.attested()).toBe(2);
    await refused.remove();
    // 間隔を置いて試し直し、記録が付く
    await waitSebAttested(page, api, 3);

    expect(await app.editorValue()).toBe(code);
    await app.waitForSynced();
    const zipPath = await app.exportViaLogButton();
    expect(attestationsIn(await readProofEvents(zipPath))).toHaveLength(3);
    const result = verifyRequiringSeb(zipPath);
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    expect(result.results[0]?.seb?.code).toBe('seb-match');
  });

  test('/api/seb/* に届かなくても入力と書き出しができ、記録が無いことだけが --require-seb に出る', async ({ page }) => {
    const nonce = await injectApiFault(page, 'seb/nonce', 'abort');
    const { app, verifyRequiringSeb } = await chooseExam(page, '/seb/exam');
    await app.waitExamGateStep('unlock');
    await app.waitExamAttestation();
    await app.unlockExam(START_TOKEN);
    await expect.poll(nonce.calls).toBeGreaterThan(0);
    await app.typeCode(CODE);
    await app.waitForSynced();
    expect(await app.openDialogs()).toEqual([]);

    const zipPath = await app.exportViaLogButton();
    const types = (await readProofEvents(zipPath)).map(({ type }) => type);
    expect(types).toContain('contentChange');
    expect(types).not.toContain('sebAttestation');
    const result = verifyRequiringSeb(zipPath);
    expect(result.exitCode, result.stdout + result.stderr).toBe(1);
    expect(result.results[0]).toMatchObject({
      integrityValid: true,
      failedCheck: 'policy',
      policyViolations: ['seb-not-recorded'],
    });
  });
});

test('SEB の外で受けたときは /api/seb/* を呼ばない', async ({ page }) => {
  const api = watchSebApi(page);
  const { app } = await chooseExam(page, '/exam');
  await app.answerScreenShareChoice('share');
  await app.waitExamGateStep('unlock');
  await app.waitExamAttestation();
  await app.unlockExam(START_TOKEN);
  await app.typeCode(CODE);
  await app.waitForSynced();
  // `sebAbsent` は SEB の記録を始めるのと同じ段で付くので、これがあれば始める機会は過ぎている
  const types = (await readProofEvents(await app.exportViaLogButton())).map(({ type }) => type);
  expect(types).toContain('sebAbsent');
  expect(api.requests).toEqual([]);
});
