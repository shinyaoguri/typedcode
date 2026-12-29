import { expect, test, type Page } from '@playwright/test';
import type { ProofEvent } from './app.js';
import type { ClipboardEditor } from './clipboardEditor.js';

/**
 * 入力の補助 (補完・括弧の自動閉じ・自動インデント) を切った状態の確かめ方 (#1323・#1315)。試験 (`exam-typing-assist.spec.ts`) と
 * 授業 (`class-typing-assist.spec.ts`) が同じ手順を使う。
 */

export type Assist = { completion: boolean; brackets: boolean; indent: boolean };
export type AssistItem = keyof Assist;

export const suggestions = (page: Page) => page.locator('.suggest-widget.visible .monaco-list-row');
export const parameterHints = (page: Page) => page.locator('.parameter-hints-widget.visible');

type SuggestController = { model: { readonly state: number }; cancelSuggestWidget(): void };
type SuggestHost = { __tcTestEditor?: { getContribution(id: string): unknown } };

/** 打鍵で始まる候補の要求が出るまで待つ (Monaco の `suggestModel` の `State.Auto`) */
export async function waitForAutoSuggestRequest(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const editor = (window as unknown as SuggestHost).__tcTestEditor;
        return (editor?.getContribution('editor.contrib.suggestController') as SuggestController | null)?.model.state;
      })
    )
    .toBe(2);
}

/**
 * 出ている候補を閉じ、Ctrl+Space で聞き直す。打っている途中で自動で出た一覧には、打ち終えた単語そのものも入る (#1468)。
 * 一覧が出ているときの Ctrl+Space は聞き直さないので、先に閉じる。Escape では閉じない (一覧が無いとスニペットを抜ける)
 */
export async function invokeSuggestions(page: Page): Promise<void> {
  await page.evaluate(() => {
    const editor = (window as unknown as SuggestHost).__tcTestEditor;
    (editor?.getContribution('editor.contrib.suggestController') as SuggestController | null)?.cancelSuggestWidget();
  });
  await page.keyboard.press('Control+Space');
}

export async function runFromPalette(page: Page, command: string): Promise<void> {
  await page.keyboard.press('F1');
  await page.locator('.quick-input-widget input[type="text"]').fill(`>${command}`);
  await page
    .locator('.quick-input-list .label-name')
    .filter({ hasText: new RegExp(`^${command}$`) })
    .click();
  await expect(page.locator('.quick-input-widget')).toBeHidden();
  // Monaco は、パレットからフォーカスが外れたことを setTimeout(0) の後に受け取る。その前の Ctrl+Space は、閉じたパレットの
  // 操作として消えるので、同じ長さのタイマーを 1 回待つ (#1543)
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
}

/** 改行の種類 (Monaco が OS で選ぶ) を除いて、本文を比べる */
export async function expectCode(editor: ClipboardEditor, code: string): Promise<void> {
  await expect.poll(async () => (await editor.code()).replaceAll('\r\n', '\n')).toBe(code);
}

/** 本文を空にして打ち直す */
export async function retype(editor: ClipboardEditor, text: string): Promise<void> {
  await editor.press('Escape', 'Mod+A', 'Delete');
  await expectCode(editor, '');
  await editor.app.page.keyboard.type(text, { delay: 12 });
}

/**
 * 言語を切り替えた後、その言語の設定 (括弧・字下げ・色分け) が届くまで、数字の色で待つ。Monaco は設定を初めて使うときに
 * 読みに行くので、待たないと括弧が閉じず、切った補助の検査は何も確かめずに通る (#1575)
 */
export async function waitForLanguage(editor: ClipboardEditor, language: string): Promise<void> {
  await retype(editor, '1');
  await expect(editor.app.page.locator('.view-line [class^="mtk"]:not(.mtk1)').first()).toHaveText('1');
  if (language === 'typescript') await waitForTypeScript(editor);
}

/** 言語の候補を返す側 (TypeScript の worker) が動きだすまで、型の誤りの下線で待つ */
export async function waitForTypeScript(editor: ClipboardEditor): Promise<void> {
  await retype(editor, 'const n: number = true;');
  await expect(editor.app.page.locator('.squiggly-error').first()).toBeVisible({ timeout: 30_000 });
}

/** 呼び出した候補の一覧が、1 つも候補を持たずに出る */
export async function expectNoSuggestions(page: Page, invoke: () => Promise<void>): Promise<void> {
  await invoke();
  await expect(page.locator('.suggest-widget.visible .message')).toHaveText('No suggestions.');
  await expect(suggestions(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
}

export const declarations = (events: ProofEvent[]) =>
  events
    .filter((event) => event.type === 'environmentProbe')
    .map((event) => (event.data as { editorAssist: Record<string, unknown> | null }).editorAssist);

/** 切った項目ごとに、証明の宣言 (`editor-assist/2`) に残る値 */
export const DECLARED_OFF: Readonly<Record<AssistItem, Record<string, unknown>>> = {
  completion: {
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    suggestOnInvoke: false,
    wordBasedSuggestions: 'off',
    snippetSuggestions: 'none',
    inlineSuggest: false,
    parameterHints: false,
  },
  brackets: {
    autoClosingBrackets: 'never',
    autoClosingQuotes: 'never',
    autoClosingComments: 'never',
    autoSurround: 'never',
  },
  indent: { autoIndent: 'none' },
};

/** 候補と引数のヒントが、打っても呼び出しても出ない */
export async function expectCompletionOff(page: Page, editor: ClipboardEditor): Promise<void> {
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
}

/** 括弧・引用符・コメントを閉じず、選択範囲を囲まない */
export async function expectBracketsOff(page: Page, editor: ClipboardEditor): Promise<void> {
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
}

/**
 * 改行しても字下げしない。`bracketsClose` は、括弧の自動閉じを切っていないとき (閉じた `}` が末尾に残る)。
 * 改行の前は `;` にする (`y` だと、候補の `yield` が出ていれば Enter がその確定になる。#1575)
 */
export async function expectIndentOff(
  editor: ClipboardEditor,
  language: string,
  { bracketsClose = false } = {}
): Promise<void> {
  await test.step('改行: 字下げしない', async () => {
    const code = language === 'python' ? 'if x:\n    y;\nz' : 'f {\n    y;\nz';
    await retype(editor, code);
    await expectCode(editor, bracketsClose && language !== 'python' ? `${code}}` : code);
  });
}
