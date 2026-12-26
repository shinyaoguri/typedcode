import { expect, test, type Page } from '@playwright/test';
import { EditorApp, readAllProofEvents, type ProofEvent } from './helpers/app.js';
import { ClipboardEditor } from './helpers/clipboardEditor.js';
import { EXAM_STRICT_FLAGS } from './helpers/examFixture.js';
import { sealExam, START_TOKEN, type SealedExam } from './helpers/sealedExam.js';
import { runVerifyCliWithResult } from './helpers/verifyCli.js';

/**
 * 補完・括弧の自動閉じ・自動インデントを切った試験 (#1323 / ADR-1017 の決定 1・3)。
 *
 * - 切った項目は、C・Python・TypeScript のどれでも働かない。候補と引数のヒントは、Ctrl+Space とコマンドパレットから
 *   呼び出しても出ない
 * - 読み込み直した後も、別の問題のタブでも同じ。切った状態が証明の宣言 (`editor-assist/2`) に残る
 * - 監督コードを入れる前の画面と、試験中の問題パネルで、切ってある補助を見られる
 * - 指定が無ければ、今までと同じ補助が働く
 */

type Assist = { completion: boolean; brackets: boolean; indent: boolean };

const ALL_OFF: Assist = { completion: false, brackets: false, indent: false };
const LANGUAGES = ['c', 'python', 'typescript'];

const html = (page: Page) => page.locator('html');
const suggestions = (page: Page) => page.locator('.suggest-widget.visible .monaco-list-row');
const parameterHints = (page: Page) => page.locator('.parameter-hints-widget.visible');

async function openGate(page: Page, assist: Assist | null): Promise<{ app: EditorApp; exam: SealedExam }> {
  const exam = await sealExam(page, {
    examId: 'assist-1323',
    seb: null,
    input: assist && { externalText: null, assist },
    languages: LANGUAGES,
    problems: [
      { problemId: 'p1', statement: '# Problem 1\n' },
      { problemId: 'p2', statement: '# Problem 2\n' },
    ],
  });
  const app = new EditorApp(page);
  await app.openExam(exam.path);
  return { app, exam };
}

async function startExam(page: Page, assist: Assist | null) {
  const { app, exam } = await openGate(page, assist);
  await app.unlockExam(START_TOKEN);
  return { app, exam, editor: await ClipboardEditor.of(app) };
}

async function runFromPalette(page: Page, command: string): Promise<void> {
  await page.keyboard.press('F1');
  await page.locator('.quick-input-widget input[type="text"]').fill(`>${command}`);
  await page
    .locator('.quick-input-list .label-name')
    .filter({ hasText: new RegExp(`^${command}$`) })
    .click();
  await expect(page.locator('.quick-input-widget')).toBeHidden();
}

/** 改行の種類 (Monaco が OS で選ぶ) を除いて、本文を比べる */
async function expectCode(editor: ClipboardEditor, code: string): Promise<void> {
  await expect.poll(async () => (await editor.code()).replaceAll('\r\n', '\n')).toBe(code);
}

/** 本文を空にして打ち直す */
async function retype(editor: ClipboardEditor, text: string): Promise<void> {
  await editor.press('Escape', 'Mod+A', 'Delete');
  await expectCode(editor, '');
  await editor.app.page.keyboard.type(text, { delay: 12 });
}

/** 言語の候補を返す側 (TypeScript の worker) が動きだすまで、型の誤りの下線で待つ */
async function waitForTypeScript(editor: ClipboardEditor): Promise<void> {
  await retype(editor, 'const n: number = true;');
  await expect(editor.app.page.locator('.squiggly-error').first()).toBeVisible({ timeout: 30_000 });
}

/** 呼び出した候補の一覧が、1 つも候補を持たずに出る */
async function expectNoSuggestions(page: Page, invoke: () => Promise<void>): Promise<void> {
  await invoke();
  await expect(page.locator('.suggest-widget.visible .message')).toHaveText('No suggestions.');
  await expect(suggestions(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
}

const declarations = (events: ProofEvent[]) =>
  events
    .filter((event) => event.type === 'environmentProbe')
    .map((event) => (event.data as { editorAssist: Record<string, unknown> | null }).editorAssist);

async function exportExam(app: EditorApp, exam: SealedExam): Promise<ProofEvent[][]> {
  await app.waitForSynced();
  const zipPath = await app.exportViaLogButton();
  const cli = runVerifyCliWithResult(zipPath, [...EXAM_STRICT_FLAGS, '--exam-package', exam.path], {
    examAuthorityKeys: true,
    examAuthorityKeysModule: exam.keysModule,
  });
  expect(cli.exitCode, cli.stdout + cli.stderr).toBe(0);
  return [...(await readAllProofEvents(zipPath)).values()];
}

const DECLARED_OFF = {
  schema: 'editor-assist/2',
  quickSuggestions: false,
  suggestOnTriggerCharacters: false,
  suggestOnInvoke: false,
  wordBasedSuggestions: 'off',
  snippetSuggestions: 'none',
  inlineSuggest: false,
  parameterHints: false,
  autoClosingBrackets: 'never',
  autoClosingQuotes: 'never',
  autoClosingComments: 'never',
  autoSurround: 'never',
  autoIndent: 'none',
};

for (const language of LANGUAGES) {
  test(`${language}: 切った補助は、呼び出しても働かない`, async ({ page }) => {
    const { app, editor } = await startExam(page, ALL_OFF);
    await expect(html(page)).toHaveAttribute('data-assist-off', 'completion brackets indent');
    await app.setLanguage(language);
    await app.focusEditor();
    if (language === 'typescript') await waitForTypeScript(editor);

    await test.step('候補: 打っても、Ctrl+Space でも、コマンドパレットからでも出ない', async () => {
      await retype(editor, 'total_1323 = 1;\ntot');
      await expect(suggestions(page)).toHaveCount(0);
      await expectNoSuggestions(page, () => page.keyboard.press('Control+Space'));
      await expectNoSuggestions(page, () => runFromPalette(page, 'Trigger Suggest'));
      await expectCode(editor, 'total_1323 = 1;\ntot');
    });

    await test.step('引数のヒント: 打っても、呼び出しても出ない', async () => {
      await retype(editor, 'Math.max(');
      await page.keyboard.press('Control+Shift+Space');
      await runFromPalette(page, 'Trigger Parameter Hints');
      // 出ないことは待てないので、同じ worker に聞く候補の結果が返るまで待ってから見る
      await expectNoSuggestions(page, () => page.keyboard.press('Control+Space'));
      await expect(parameterHints(page)).toHaveCount(0);
    });

    await test.step('括弧・引用符・コメント: 閉じず、選択範囲を囲まない', async () => {
      for (const code of ['f(a[1', 'x = "a', '/* a', '{']) {
        await retype(editor, code);
        await expectCode(editor, code);
      }
      await retype(editor, 'ab');
      await editor.press('Mod+A');
      await page.keyboard.type('(');
      await expectCode(editor, '(');
    });

    await test.step('改行: 字下げしない', async () => {
      await retype(editor, language === 'python' ? 'if x:\n    y\nz' : 'f {\n    y\nz');
      await expectCode(editor, language === 'python' ? 'if x:\n    y\nz' : 'f {\n    y\nz');
    });
  });
}

test('読み込み直しても、別の問題のタブでも切れたままで、証明の宣言に残る', async ({ page }) => {
  const { app, exam, editor } = await startExam(page, ALL_OFF);
  await app.typeCode('int a[2] = {1};\n  x');
  await app.waitForSynced();
  await page.reload();
  await app.answerScreenShareChoice('share');
  await app.waitReady();

  await expect(html(page)).toHaveAttribute('data-assist-off', 'completion brackets indent');
  const [first, second] = await app.tabs();
  await app.switchToTab(first!.active ? second!.id : first!.id);
  await app.focusEditor();
  await page.keyboard.type('f(a) {\n  total\ntot', { delay: 12 });
  await expectNoSuggestions(page, () => page.keyboard.press('Control+Space'));
  await expectCode(editor, 'f(a) {\n  total\ntot');

  for (const events of await exportExam(app, exam)) {
    const declared = declarations(events);
    expect(declared.length).toBeGreaterThan(0);
    for (const declaration of declared) expect(declaration).toMatchObject(DECLARED_OFF);
  }
});

test('切ってある補助を、監督コードを入れる前の画面と、試験中の問題パネルで見られる', async ({ page }) => {
  const { app } = await openGate(page, { completion: false, brackets: false, indent: true });
  const text = 'These typing aids are turned off for this exam: completion, auto-closing brackets';
  await expect(page.locator('#exam-gate-conditions [data-condition="assist-off"]')).toHaveText(text);
  await app.unlockExam(START_TOKEN);

  const inPanel = page.locator('#problem-conditions [data-condition="assist-off"]');
  await expect(inPanel).toBeVisible();
  await expect(inPanel).toHaveText(text);
  await expect(inPanel).toHaveAttribute('data-value', 'completion brackets');

  // 残した字下げは働き、切った括弧は閉じない
  const editor = await ClipboardEditor.of(app);
  await app.typeCode('f() {\nx');
  await expectCode(editor, 'f() {\n    x');
});

test('指定が無ければ、今までと同じ補助が働く', async ({ page }) => {
  const { app, exam, editor } = await startExam(page, null);
  await expect(html(page)).toHaveAttribute('data-assist-off', '');
  await expect(page.locator('#problem-conditions')).toBeHidden();
  await app.typeCode('f(a) {\ntotal_1323 = "b";\ntot');
  await expect(suggestions(page).first()).toContainText('total_1323');
  await editor.press('Escape');
  await expectCode(editor, 'f(a) {\n    total_1323 = "b";\n    tot\n}');

  await app.setLanguage('typescript');
  await app.focusEditor();
  await waitForTypeScript(editor);
  await retype(editor, 'Mat');
  await editor.press('Escape', 'Control+Space');
  await expect(suggestions(page).filter({ hasText: 'Math' }).first()).toBeVisible();
  await retype(editor, 'Math.max(');
  await expect(parameterHints(page)).toBeVisible();
  await editor.press('Escape');

  for (const events of await exportExam(app, exam)) {
    for (const declaration of declarations(events))
      expect(declaration).toMatchObject({
        schema: 'editor-assist/2',
        quickSuggestions: true,
        suggestOnInvoke: true,
        wordBasedSuggestions: 'matchingDocuments',
        autoClosingBrackets: 'languageDefined',
        autoIndent: 'full',
      });
  }
});
