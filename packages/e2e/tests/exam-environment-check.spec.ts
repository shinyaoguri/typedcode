import { expect, test, type Page } from '@playwright/test';
import { EditorApp, readProofEvents } from './helpers/app.js';
import { hideAutomationSigns } from './helpers/automationSigns.js';
import { sealExam, START_TOKEN, type SealedExam } from './helpers/sealedExam.js';
import { expectOnBar } from './helpers/noticeBar.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * 試験の解錠の前の、入力環境の確認 (#1325 / ADR-1024)。
 *
 * - 合わない (SEB の外)・確かめられない・参考 (自動操作の兆候) のどれでも、「開始」が押せて解錠できる
 * - 「もう一度確かめる」は結果だけを置き換え、監督コードの入力とフォーカスを動かさない
 * - 条件も兆候も無い試験では、何も出さない
 * - 証明に残るのは、始めた後に確かめ直した値だけ
 *
 * テストのブラウザは自動操作なので、兆候の無い状態は `hideAutomationSigns` で作る。
 */

/** `navigator.webdriver` の読み方を、ページの中の `__setWebdriver1325` で差し替えられるようにする */
async function controlWebdriver(page: Page, initial: boolean | 'throws'): Promise<void> {
  await page.addInitScript((value) => {
    let current: boolean | 'throws' = value;
    Object.defineProperty(Navigator.prototype, 'webdriver', {
      configurable: true,
      get: () => {
        if (current === 'throws') throw new Error('webdriver is not readable');
        return current;
      },
    });
    (window as unknown as { __setWebdriver1325: (next: boolean) => void }).__setWebdriver1325 = (next) => {
      current = next;
    };
  }, initial);
}

const setWebdriver = (page: Page, value: boolean): Promise<void> =>
  page.evaluate(
    (next) => (window as unknown as { __setWebdriver1325: (next: boolean) => void }).__setWebdriver1325(next),
    value
  );

const environment = (page: Page) => page.locator('#exam-gate-environment');
const finding = (page: Page, name: string) => environment(page).locator(`[data-finding="${name}"]`);

async function openGate(page: Page, seb: { configKeys: string[] } | null = null) {
  const exam = await sealExam(page, {
    examId: 'env-1325',
    seb,
    input: null,
    problems: [{ problemId: 'p1', statement: '# Problem 1\n' }],
  });
  const app = new EditorApp(page);
  await app.openExam(exam.path);
  return { app, exam };
}

/** 解錠し、少し書いて書き出し、verify-cli を通して、環境の確認のイベントを返す */
async function takeExam(app: EditorApp, exam: SealedExam) {
  await app.unlockExam(START_TOKEN);
  await app.typeCode('int a;');
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();
  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast', '--exam-package', exam.path], {
    examAuthorityKeys: true,
    examAuthorityKeysModule: exam.keysModule,
  });
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  const events = await readProofEvents(zipPath);
  return events
    .filter((event) => event.type === 'environmentProbe')
    .map((event) => event.data as { trigger: string; status: string; webdriver: boolean | null });
}

test('条件も兆候も無い試験では、確認の欄を出さない', async ({ page }) => {
  await hideAutomationSigns(page);
  await openGate(page);
  await expect(environment(page)).toHaveAttribute('data-state', 'none');
  await expect(page.locator('#exam-gate-recheck')).toBeHidden();
  await expect(page.locator('#exam-gate-environment-result')).toHaveText('');
  await expect(page.locator('#exam-gate-conditions')).toBeHidden();
});

test('SEB を指定した試験を外で開くと、直し方と条件を出し、そのまま始められる', async ({ page }) => {
  await controlWebdriver(page, true);
  const { app, exam } = await openGate(page, { configKeys: ['a'.repeat(64)] });
  await expect(page.locator('#exam-gate-conditions [data-condition="seb"]')).toBeVisible();
  await expect(finding(page, 'seb-outside')).toBeVisible();
  await expect(finding(page, 'automation-signs')).toBeVisible();

  await takeExam(app, exam);
  await expectOnBar(page, 'seb-outside');
});

test('もう一度確かめると結果が置き換わり、監督コードとフォーカスはそのままで、証明には始めた後の値だけが残る', async ({
  page,
}) => {
  await controlWebdriver(page, true);
  const { app, exam } = await openGate(page);
  await expect(finding(page, 'automation-signs')).toBeVisible();
  const code = page.locator('#exam-gate-code');
  await expect(code).toBeFocused();
  await code.pressSequentially('ABCD');

  await setWebdriver(page, false);
  const recheck = page.locator('#exam-gate-recheck');
  await recheck.focus();
  await page.keyboard.press('Enter');
  await expect(environment(page)).toHaveAttribute('data-state', 'cleared');
  await expect(finding(page, 'automation-signs')).toHaveCount(0);
  await expect(code).toHaveValue('ABCD');
  await expect(recheck).toBeFocused();

  expect(await takeExam(app, exam)).toMatchObject([{ trigger: 'start', status: 'ok', webdriver: false }]);
});

test('確かめられなくても、解錠・救出・再開ができる', async ({ page }) => {
  await controlWebdriver(page, 'throws');
  const { app, exam } = await openGate(page);
  await expect(finding(page, 'not-checked')).toBeVisible();
  await app.unlockExam(START_TOKEN);
  await app.typeCode('int a;');
  await app.waitForSynced();

  const downloading = page.waitForEvent('download', { timeout: 30_000 });
  await page.locator('#settings-btn').click();
  await page.locator('#rescue-download-btn').click();
  expect((await downloading).suggestedFilename()).toMatch(/\.zip$/);

  await page.reload();
  await app.answerScreenShareChoice('share');
  await app.waitReady();
  await app.typeCode('\nint b;');
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();
  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast', '--exam-package', exam.path], {
    examAuthorityKeys: true,
    examAuthorityKeysModule: exam.keysModule,
  });
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  const probes = (await readProofEvents(zipPath)).filter((event) => event.type === 'environmentProbe');
  expect(probes.map((event) => event.data)).toMatchObject([
    { trigger: 'start', status: 'failed', webdriver: null },
    { trigger: 'resume', status: 'failed', webdriver: null },
  ]);
});
