import { expect, test, type Page } from '@playwright/test';
import { CDP_IME_ONLY, EditorApp, readAllProofEvents } from './helpers/app.js';
import { startRun, waitOutcome } from './helpers/cExecution.js';
import { ClipboardEditor } from './helpers/clipboardEditor.js';
import { injectQuotaExceeded, restoreStorageFaults } from './helpers/faults.js';
import { expectRescueMatchesEditor, saveRescue } from './helpers/rescue.js';
import { sealExam, START_TOKEN, type SealedExam } from './helpers/sealedExam.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * 試験の途中で条件と合わない状態が続くときの帯 (#1326 / ADR-1027 の「相談」の段階)。
 *
 * - 1 分に 3 回拒まれると出る。編集・実行・提出ができ、拒んだことは証明に残らない
 * - 読み込み直しても、日本語入力の途中でも、保存が失敗していても、通信が切れていても、答案はそのまま残る
 * - 「監督者に見せる内容」に、答案の中身と拒んだ文字列は入らない
 *
 * どのテストも、最後に本文が打ったとおりであることと、書き出した証明が検証を通ることを見る。
 */

const EXAM_ID = 'consult-1326';
/** 拒む文字列の印 */
const OUTSIDE = 'OUTSIDE1326';
const CODE = 'const mine = 1;';

const notice = (page: Page, name: string) => page.locator(`[data-banner="${name}"]`);
const action = (page: Page, name: string, action: string) => notice(page, name).locator(`[data-action="${action}"]`);

async function startExam(page: Page, seb: { configKeys: string[] } | null = null) {
  const exam = await sealExam(page, {
    examId: EXAM_ID,
    seb,
    input: { externalText: 'deny', assist: null },
    problems: [{ problemId: 'p1', statement: '# Problem 1\n' }],
    languages: ['javascript'],
  });
  const app = new EditorApp(page);
  await app.openExam(exam.path);
  await app.unlockExam(START_TOKEN);
  return { app, exam, editor: await ClipboardEditor.of(app) };
}

/** 外からの貼り付けを `times` 回試みる。キーの記録を増やさないよう、`paste` イベントだけを起こす */
async function refuse(page: Page, times: number): Promise<void> {
  await page.evaluate(
    ([text, count]) => {
      for (let i = 0; i < count; i++) {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', text);
        document.activeElement!.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
        );
      }
    },
    [OUTSIDE, times] as const
  );
}

/** 書き出して、問題パッケージとの照合まで verify-cli で確かめ、イベントを返す */
async function submit(app: EditorApp, exam: SealedExam) {
  const zipPath = await app.exportViaLogButton();
  const cli = runVerifyCliWithResult(zipPath, ['--mode', 'fast', '--exam-package', exam.path], {
    examAuthorityKeys: true,
    examAuthorityKeysModule: exam.keysModule,
  });
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  return [...(await readAllProofEvents(zipPath)).values()].flat();
}

test('1 分に 3 回拒まれると案内を出し、編集・実行・提出はそのままでき、拒んだことは証明に残らない', async ({
  page,
}) => {
  const { app, exam, editor } = await startExam(page);
  await app.typeCode(CODE);
  const before = await app.eventCount();

  await refuse(page, 2);
  await expect(page.locator('#block-notification')).toHaveAttribute('data-notice', 'external-text-refused');
  await expect(notice(page, 'external-text-refused')).toHaveCount(0);
  await refuse(page, 1);
  await expect(notice(page, 'external-text-refused')).toBeVisible();
  await expect(page.locator('#notification-announce')).toHaveText(
    (await page.locator('#external-text-refused-banner-text').textContent())!
  );
  expect(await app.eventCount(), '拒んだことで記録は増えない').toBe(before);
  await editor.expectCode(CODE);
  expect(await app.openDialogs()).toEqual([]);

  // フォーカスは動いていないので、そのまま打てる
  await page.keyboard.type(' mine;');
  await editor.expectCode(`${CODE} mine;`);
  expect(await waitOutcome(page, await startRun(page), 60_000)).toBe('success');
  await expect(notice(page, 'external-text-refused')).toBeVisible();

  const events = await submit(app, exam);
  await editor.expectCode(`${CODE} mine;`);
  expect(events.filter((e) => e.type === 'externalInput')).toEqual([]);
  expect(JSON.stringify(events)).not.toContain(OUTSIDE);
});

test('案内が出ている間に読み込み直しても、コードと記録は続きから残り、数え直しになる', async ({ page }) => {
  const { app, exam, editor } = await startExam(page);
  await app.typeCode(CODE);
  await refuse(page, 3);
  await expect(notice(page, 'external-text-refused')).toBeVisible();
  await app.waitForSynced();
  const before = await app.eventCount();

  await page.reload();
  await app.answerScreenShareChoice('share');
  await app.waitReady();
  await expect.poll(() => app.appState()).toBe('ready');
  await editor.expectCode(CODE);
  expect(await app.eventCount()).toBeGreaterThanOrEqual(before);
  await app.focusEditor();
  await refuse(page, 2);
  await expect(notice(page, 'external-text-refused')).toHaveCount(0);

  await app.typeCode('//');
  await submit(app, exam);
  await expect.poll(() => editor.code()).toContain(CODE);
});

test('日本語入力の途中では案内を出さず、確定した後に出す', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', CDP_IME_ONLY);
  const { app, exam, editor } = await startExam(page);
  await app.typeCode('// ');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'へんすう', selectionStart: 4, selectionEnd: 4 });
  await refuse(page, 3);
  await expect(page.locator('#block-notification')).toHaveAttribute('data-notice', 'external-text-refused');
  await expect(notice(page, 'external-text-refused')).toHaveCount(0);

  await cdp.send('Input.insertText', { text: '変数' });
  await expect(notice(page, 'external-text-refused')).toBeVisible();
  await editor.expectCode('// 変数');
  await submit(app, exam);
  await editor.expectCode('// 変数');
});

test('保存が失敗している間は、その案内をいちばん上に出し、そこから救出できる', async ({ page }) => {
  const { app, exam, editor } = await startExam(page);
  await app.typeCode(CODE);
  await app.waitForSynced();
  await refuse(page, 3);
  await injectQuotaExceeded(page, 'idbAndSessionStorage');
  await app.typeCode(' mine;');
  await expect(notice(page, 'save-failed')).toBeVisible({ timeout: 15_000 });
  expect(
    await page.locator('[data-banner]').evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset.banner))
  ).toEqual(['save-failed', 'external-text-refused']);

  const rescued = await saveRescue(page, () => action(page, 'save-failed', 'rescue').click());
  await expectRescueMatchesEditor(app, rescued, 'exam');

  // 保存できるようになったら消える
  await restoreStorageFaults(page);
  await app.typeCode('//');
  await expect(notice(page, 'save-failed')).toHaveCount(0, { timeout: 15_000 });
  await submit(app, exam);
  await editor.expectCode(`${CODE} mine;//`);
});

test('通信が切れて案内が出たままでも、書いて提出できる', async ({ page, context }) => {
  const { app, exam, editor } = await startExam(page);
  await context.setOffline(true);
  await app.typeCode(CODE);
  await refuse(page, 3);
  await expect(notice(page, 'external-text-refused')).toBeVisible();
  await app.typeCode(' mine;');
  await submit(app, exam);
  await expect(notice(page, 'external-text-refused')).toBeVisible();
  await editor.expectCode(`${CODE} mine;`);
});

test('「監督者に見せる内容」は、起きたこと・時刻・保存・試験の名前だけで、コピーできる', async ({ page }) => {
  const { app, exam, editor } = await startExam(page, { configKeys: ['a'.repeat(64)] });
  await app.typeCode(CODE);
  await app.waitForSynced();
  await refuse(page, 3);

  for (const reason of ['external-text-refused', 'seb-outside']) {
    await action(page, reason, 'details').click();
    const details = notice(page, reason).locator('[data-exam-notice-details]');
    const text = (await details.locator('pre').textContent())!;
    expect(text.split('\n')).toHaveLength(4);
    expect(text).toContain(EXAM_ID);
    for (const secret of [OUTSIDE, 'mine', 'problem', START_TOKEN]) expect(text).not.toContain(secret);
    await details.locator('[data-action="copy"]').click();
    await expect(details.getByRole('status')).toHaveText(/\S/);
    expect(await editor.clipboard()).toBe(text);
  }

  // SEB の外は、確かめ直しても続く。閉じるボタンは無い
  await action(page, 'seb-outside', 'recheck').click();
  await expect(notice(page, 'seb-outside').locator('.standing-notice-result')).toHaveText(/\S/);
  await expect(action(page, 'seb-outside', 'dismiss')).toHaveCount(0);

  // 閉じた案内は、また拒まれても出ない
  await action(page, 'external-text-refused', 'dismiss').click();
  await app.focusEditor();
  await refuse(page, 3);
  await expect(notice(page, 'external-text-refused')).toHaveCount(0);
  await submit(app, exam);
  await editor.expectCode(CODE);
});

test('拒めずに外からの文字列が入ったら知らせ、取り消すと消える', async ({ page }) => {
  const { app, exam, editor } = await startExam(page);
  await app.typeCode(CODE);
  await page.evaluate((text) => {
    const { __tcTestEditor } = window as unknown as {
      __tcTestEditor: { trigger(source: string, handler: string, payload: object): void };
    };
    __tcTestEditor.trigger('keyboard', 'paste', { text });
  }, OUTSIDE);
  await editor.expectCode(`${CODE}${OUTSIDE}`);
  await expect(notice(page, 'external-text-inserted')).toBeVisible();
  await action(page, 'external-text-inserted', 'recheck').click();
  await expect(notice(page, 'external-text-inserted')).toBeVisible();

  await app.focusEditor();
  await editor.press('Mod+Z');
  await editor.expectCode(CODE);
  await expect(notice(page, 'external-text-inserted')).toHaveCount(0);
  await submit(app, exam);
  await editor.expectCode(CODE);
});
