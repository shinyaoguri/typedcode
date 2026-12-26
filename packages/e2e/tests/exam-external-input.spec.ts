import { expect, test, type Page } from '@playwright/test';
import JSZip from 'jszip';
import { readFileSync } from 'node:fs';
import { CDP_IME_ONLY, EditorApp, readAllProofEvents } from './helpers/app.js';
import { ClipboardEditor, CLIPBOARD_MODIFIER } from './helpers/clipboardEditor.js';
import { EXAM_STRICT_FLAGS } from './helpers/examFixture.js';
import { centerOf, DROP_TARGET, externalTextDrag } from './helpers/externalTextDrag.js';
import { FindWidget } from './helpers/findWidget.js';
import { dropFileOnWorkbench } from './helpers/scenario.js';
import { sealExam, START_TOKEN, type SealedExam } from './helpers/sealedExam.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * 外からの貼り付けとドロップを禁止した試験 (#1322 / ADR-1017 の決定 2〜4)。
 *
 * - 禁止: キー・メニュー・コマンドパレット・ドロップ・置換欄のどれから入れても本文が変わらず、拒んだ文字列は証明・書き出した
 *   ZIP・画面のログのどこにも残らない。答案の中のコピーと貼り付け・日本語入力・検索欄は今までどおり
 * - 切り取った自分のコードは、読み込み直した後でも貼り戻せる
 * - 指定が無ければ、開始の画面にも操作にも何も足さない
 * - 再開した試験の問題パッケージを読めなければ、指定が無いときと同じに続け、確かめられないことを出し続ける
 *
 * 条件を付けたパッケージはその場で封印する (helpers/sealedExam.ts)。
 */

const EXAM_ID = 'input-1322';
/** 拒む文字列。どの入れ方でも、この印が残っていないことを見る */
const OUTSIDE = 'OUTSIDE1322';

const notification = (page: Page) => page.locator('#block-notification');
const unknownNotice = (page: Page) => page.locator('[data-banner="input-conditions-unknown"]');
const writeClipboard = (page: Page, text: string) => page.evaluate((t) => navigator.clipboard.writeText(t), text);

/** `externalText` を指定した試験を選び、監督コードを入れる画面まで進む */
async function openGate(page: Page, externalText: 'allow' | 'deny' | null): Promise<{ app: EditorApp } & SealedExam> {
  const exam = await sealExam(page, {
    examId: EXAM_ID,
    seb: null,
    input: externalText && { externalText, assist: null },
    problems: [
      { problemId: 'p1', statement: '# Problem 1\n\nCOPIED_FROM_STATEMENT\n' },
      { problemId: 'p2', statement: '# Problem 2\n' },
    ],
  });
  const app = new EditorApp(page);
  await app.openExam(exam.path);
  return { app, ...exam };
}

async function startExam(page: Page, externalText: 'allow' | 'deny' | null) {
  const { app, ...exam } = await openGate(page, externalText);
  await app.unlockExam(START_TOKEN);
  await expect(page.locator('html')).toHaveAttribute('data-external-text', externalText ?? 'unspecified');
  return { app, exam, editor: await ClipboardEditor.of(app) };
}

/** 読み込み直して、前の記録の続きを開く */
async function reloadExam(app: EditorApp): Promise<void> {
  await app.waitForSynced();
  await app.page.reload();
  await app.answerScreenShareChoice('share');
  await app.waitReady();
  await expect.poll(() => app.appState()).toBe('ready');
}

/** 書き出して、問題パッケージとの照合まで verify-cli で確かめ、全タブのイベントを返す */
async function exportExam(app: EditorApp, exam: SealedExam) {
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();
  const cli = runVerifyCliWithResult(zipPath, [...EXAM_STRICT_FLAGS, '--exam-package', exam.path], {
    examAuthorityKeys: true,
    examAuthorityKeysModule: exam.keysModule,
  });
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  return { zipPath, events: [...(await readAllProofEvents(zipPath)).values()].flat() };
}

/** 次に出る案内を、出たことが分かるようにして `operate` を行う (前の案内は消しておく) */
async function expectRefused(page: Page, operate: () => Promise<void>): Promise<void> {
  await notification(page).evaluate((el) => {
    el.classList.add('hidden');
    el.dataset.notice = '';
  });
  await operate();
  await expect(notification(page)).toBeVisible();
  await expect(notification(page)).toHaveAttribute('data-notice', 'external-text-refused');
}

test('切り取った自分のコードは、読み込み直した後でも貼り戻せて、内部の貼り付けとして残る', async ({ page }) => {
  const { app, exam, editor } = await startExam(page, 'deny');
  await app.typeCode('int mine;');
  await editor.press('Mod+A');
  expect(await editor.take('X')).toBe('int mine;');
  await editor.expectCode('');

  await reloadExam(app);
  await expect(page.locator('html')).toHaveAttribute('data-external-text', 'deny');
  await app.focusEditor();
  await editor.paste('int mine;');

  const { events } = await exportExam(app, exam);
  expect(events.filter((e) => e.inputType === 'insertFromInternalPaste').map((e) => e.data)).toEqual(['int mine;']);
  expect(events.filter((e) => e.type === 'externalInput')).toEqual([]);
});

test('禁止した試験では、どの入れ方でも外からの文字列が入らず、証明・ZIP・ログのどこにも残らない', async ({ page }) => {
  const logs: string[] = [];
  page.on('console', (message) => logs.push(message.text()));
  const { app, exam, editor } = await startExam(page, 'deny');
  await app.typeCode('int a = b;');
  const CODE = 'int a = b;';
  // 補完の候補が出ていると、後のキーが候補に入る
  await editor.press('Escape');
  let step = 0;
  const outside = () => {
    step += 1;
    return `${OUTSIDE}_${step}`;
  };

  await test.step('キー・メニュー・コマンドパレットからの貼り付け', async () => {
    const ways = [
      () => page.keyboard.press(`${CLIPBOARD_MODIFIER}+V`),
      async () => {
        await page.keyboard.press('Shift+F10');
        await editor.chooseFromContextMenu('Paste');
      },
      async () => {
        await page.keyboard.press('F1');
        await page.locator('.quick-input-widget input[type="text"]').fill('>Paste as Text');
        await expect(page.locator('.quick-input-list .monaco-list-row .label-name').first()).toHaveText(
          'Paste as Text'
        );
        await page.keyboard.press('Enter');
      },
    ];
    for (const paste of ways) {
      await writeClipboard(page, outside());
      await expectRefused(page, paste);
      expect(await editor.code()).toBe(CODE);
    }
  });

  await test.step('問題文からコピーした文字列の貼り付け', async () => {
    await page.locator('#problem-panel').getByText('COPIED_FROM_STATEMENT').click({ clickCount: 3 });
    await page.keyboard.press(`${CLIPBOARD_MODIFIER}+C`);
    await expect.poll(async () => (await editor.clipboard()).trim()).toBe('COPIED_FROM_STATEMENT');
    await app.focusEditor();
    await expectRefused(page, () => page.keyboard.press(`${CLIPBOARD_MODIFIER}+V`));
    expect(await editor.code()).toBe(CODE);
  });

  await test.step('文字列とファイルのドロップ', async () => {
    const drag = await externalTextDrag(page, outside());
    const at = await centerOf(page.locator('.monaco-editor .view-line').first());
    await drag(at, 'dragEnter', 'dragOver');
    await expect(page.locator(DROP_TARGET)).toHaveCount(0);
    await expectRefused(page, () => drag(at, 'drop'));
    expect(await editor.code()).toBe(CODE);

    await expectRefused(page, () =>
      dropFileOnWorkbench(page, { name: 't.yaml', mimeType: 'application/x-yaml', text: `name: ${outside()}` })
    );
    await expect(page.locator('.template-drop-overlay:not(.hidden)')).toHaveCount(0);
    await expect(page.locator('[data-dialog="template-import"]')).toHaveCount(0);
    expect(await editor.code()).toBe(CODE);
  });

  await test.step('置換欄には入らず、検索欄には貼れる', async () => {
    const find = new FindWidget(app);
    await find.open();
    await find.showReplace();
    await writeClipboard(page, outside());
    await find.replace.focus();
    await expectRefused(page, () => page.keyboard.press(`${CLIPBOARD_MODIFIER}+V`));
    await expect(find.replace).toHaveValue('');
    await expect(find.replace).toBeFocused();
    const drag = await externalTextDrag(page, outside());
    const at = await centerOf(find.replace);
    await expectRefused(page, () => drag(at, 'dragEnter', 'dragOver', 'drop'));
    await expect(find.replace).toHaveValue('');

    // 検索欄に貼った文字列はコードに入らない。使うと検索として記録に残る (typing-proof@2) ので、別の文字列にする
    await find.pasteInto(find.search, 'a = b');
    await find.close();
    expect(await editor.code()).toBe(CODE);
  });

  const { zipPath, events } = await exportExam(app, exam);
  expect(events.filter((e) => e.type === 'externalInput')).toEqual([]);
  const zip = await JSZip.loadAsync(readFileSync(zipPath));
  const entries = await Promise.all(Object.values(zip.files).map((file) => file.async('string')));
  const stored = await page.evaluate(() =>
    JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])
  );
  for (const [where, text] of [
    ['ZIP', entries.join('\n')],
    ['console', logs.join('\n')],
    ['web storage', stored],
  ] as const) {
    expect(text.includes(OUTSIDE), `refused text in the ${where}`).toBe(false);
  }
});

test('禁止した試験でも、答案の中のコピーと貼り付け・日本語入力は今までどおり入る', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', CDP_IME_ONLY);
  const { app, exam, editor } = await startExam(page, 'deny');
  await app.typeCode('int f;');
  await editor.press('Mod+A');
  expect(await editor.take('C')).toBe('int f;');

  // 別の問題の答案にも貼れる
  const [, second] = (await app.snapshot()).tabs;
  await app.switchToTab(second!.id);
  await app.focusEditor();
  await editor.paste('int f;');
  await expect(notification(page)).not.toHaveAttribute('data-notice', 'external-text-refused');

  await notification(page).evaluate((el) => el.classList.add('hidden'));
  await app.typeCode(' // ');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'へんすう', selectionStart: 4, selectionEnd: 4 });
  await cdp.send('Input.insertText', { text: '変数' });
  await editor.expectCode('int f; // 変数');
  await expect(notification(page)).toBeHidden();

  const { events } = await exportExam(app, exam);
  expect(events.filter((e) => e.type === 'copyOperation').map((e) => e.data)).toEqual(['int f;']);
  expect(events.filter((e) => e.inputType === 'insertFromInternalPaste').map((e) => e.data)).toEqual(['int f;']);
  expect(events.find((e) => e.type === 'contentChange' && e.data === '変数')?.inputType).toMatch(/Composition/);
  expect(events.filter((e) => e.type === 'externalInput')).toEqual([]);
});

test('拒んだ案内は読み上げの領域に 1 回だけ入り、続けて操作しても 1 つにまとまり、フォーカスは動かない', async ({
  page,
}) => {
  const { app, editor } = await startExam(page, 'deny');
  await app.focusEditor();
  await writeClipboard(page, OUTSIDE);
  await page.evaluate(() => {
    const announced: string[] = [];
    (window as unknown as { __announced1322: string[] }).__announced1322 = announced;
    const region = document.getElementById('notification-announce')!;
    new MutationObserver(() => {
      if (region.textContent) announced.push(region.textContent);
    }).observe(region, { childList: true, characterData: true, subtree: true });
  });
  const announced = () =>
    page.evaluate(() => (window as unknown as { __announced1322: string[] }).__announced1322.length);

  await expectRefused(page, () => page.keyboard.press(`${CLIPBOARD_MODIFIER}+V`));
  await expect.poll(announced).toBe(1);
  await expect(page.locator('#notification-announce')).toContainText(/\S/);
  for (let i = 0; i < 3; i++) await page.keyboard.press(`${CLIPBOARD_MODIFIER}+V`);
  // 読み上げの領域は、通知を出してから少し遅れて入る。入り直していないことを、その時間より長く待って見る
  await page.waitForTimeout(500);
  expect(await announced()).toBe(1);
  await expect(notification(page)).toBeVisible();

  expect(await app.openDialogs()).toEqual([]);
  await page.keyboard.type('x');
  await editor.expectCode('x');
});

test('貼り付けの条件は、監督コードを入れる前の画面に出て、コードの欄の説明にもなる', async ({ page }) => {
  await openGate(page, 'deny');
  const condition = page.locator('#exam-gate-conditions [data-condition="external-text"]');
  await expect(condition).toBeVisible();
  await expect(condition).toHaveAttribute('data-value', 'deny');
  const code = page.locator('#exam-gate-code');
  await expect(code).toBeFocused();
  await expect(code).toHaveAccessibleDescription((await condition.textContent())!.trim());
});

for (const externalText of [null, 'allow'] as const) {
  test(`貼り付けを${externalText ? '許可' : '指定しない'}試験では、外から貼れて、外部入力として記録される`, async ({
    page,
  }) => {
    const { app, ...exam } = await openGate(page, externalText);
    const conditions = page.locator('#exam-gate-conditions');
    if (externalText) await expect(conditions.locator('li')).toHaveAttribute('data-value', 'allow');
    else await expect(conditions).toBeHidden();
    await app.unlockExam(START_TOKEN);
    const editor = await ClipboardEditor.of(app);
    await app.pasteExternalText(OUTSIDE);
    await editor.expectCode(OUTSIDE);
    await reloadExam(app);
    await expect(page.locator('html')).toHaveAttribute('data-external-text', externalText ?? 'unspecified');
    await expect(unknownNotice(page)).toHaveCount(0);

    const { events } = await exportExam(app, exam);
    expect(events.filter((e) => e.type === 'externalInput').map((e) => [e.inputType, e.data])).toEqual([
      ['insertFromPaste', OUTSIDE],
    ]);
  });
}

test('保存した問題パッケージを読めずに再開しても、編集・保存・救出・提出ができ、確かめられないと出続ける', async ({
  page,
}) => {
  const { app, exam, editor } = await startExam(page, 'deny');
  await app.typeCode('int a;');
  await app.waitForSynced();
  await page.evaluate((examId) => {
    const keys = Object.keys(localStorage).filter((key) => key.includes('exam-packages') && key.includes(examId));
    if (keys.length !== 1) throw new Error(`unexpected package keys: ${Object.keys(localStorage).join(', ')}`);
    localStorage.setItem(keys[0]!, '{broken');
  }, EXAM_ID);

  await reloadExam(app);
  await expect(page.locator('html')).toHaveAttribute('data-external-text', 'unknown');
  await expect(unknownNotice(page)).toBeVisible();
  await expect(unknownNotice(page).locator('button, a')).toHaveCount(0);

  // 拒まずに受け付けて、記録に残す
  await app.pasteExternalText(OUTSIDE);
  await expect.poll(() => editor.code()).toContain(OUTSIDE);
  await app.typeCode('\nint b;');
  await app.waitForSynced();

  const downloading = page.waitForEvent('download', { timeout: 30_000 });
  await page.locator('#settings-btn').click();
  await page.locator('#rescue-download-btn').click();
  expect((await downloading).suggestedFilename()).toMatch(/\.zip$/);

  const { events } = await exportExam(app, exam);
  expect(events.filter((e) => e.type === 'externalInput').map((e) => e.data)).toEqual([OUTSIDE]);
  await expect(unknownNotice(page)).toBeVisible();
});
