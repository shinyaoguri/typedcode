import { test, expect, type Locator, type Page } from '@playwright/test';
import { ClipboardEditor, CLIPBOARD_MODIFIER } from './helpers/clipboardEditor.js';
import { centerOf, externalTextDrag } from './helpers/externalTextDrag.js';
import { FindWidget } from './helpers/findWidget.js';

/**
 * コードに重なって出る Monaco の部品へ、外から落とした文字列 (#1244)。コードは変わらず、外部入力も記録しない。
 *
 * - コマンドパレットの入力欄: 落とした文字列が欄に入る。欄への貼り付けも、同じく記録しない
 * - 欄でない所 (パレットの一覧・ツールチップ・補完の候補・右クリックのメニュー): ドロップを断る
 *
 * 欄に入れたことを記録しないので、欄でコピー・切り取りをした文字列は、自分のコードとして扱わない (コードに貼ると外部の貼り付け)。
 *
 * 検索・置換の窓は find-widget-drop.spec.ts、コードの上は external-text-drop.spec.ts、/author は author-text-drop.spec.ts が
 * 見る。ドロップは CDP で起こす (OS のアプリからの実機のドラッグでは確かめていない)。
 */

const EXTERNAL = 'xy';
const CODE = 'abcdef ab';

async function openWithCode(page: Page): Promise<ClipboardEditor> {
  const editor = await ClipboardEditor.open(page, 'typing-proof@2');
  await editor.app.typeCode(CODE);
  return editor;
}

/** 部品の中央に落とす */
async function dropOn(target: Locator, text = EXTERNAL): Promise<void> {
  const drag = await externalTextDrag(target.page(), text);
  // 別の要素に移った最初の 1 回は、Chromium は dragenter だけを起こす (実際のドラッグでは dragOver が続けて届く)
  await drag(await centerOf(target), 'dragEnter', 'dragOver', 'dragOver', 'drop');
}

async function openPalette(editor: ClipboardEditor): Promise<Locator> {
  await editor.press('F1');
  const input = editor.app.page.locator('.quick-input-widget input[type="text"]');
  await expect(input).toHaveValue('>');
  return input;
}

/** 外部の文字列を、コマンドパレットの入力欄に入れる 2 通りの操作 */
const INTO_PALETTE: ReadonlyArray<{ how: string; put: (input: Locator, text: string) => Promise<void> }> = [
  { how: '落とした', put: dropOn },
  {
    how: '貼った',
    put: async (input, text) => {
      await input.page().evaluate((value) => navigator.clipboard.writeText(value), text);
      await input.press(`${CLIPBOARD_MODIFIER}+V`);
    },
  },
];

async function expectNothingRecorded(editor: ClipboardEditor): Promise<void> {
  await editor.expectCode(CODE);
  await editor.app.expectConsistent();
  const proof = await editor.export();
  const externalInputs = proof.events.filter((event) => event.type === 'externalInput');
  expect(externalInputs.map((event) => [event.inputType, event.data])).toEqual([]);
  expect(proof.externalInputCount).toBe(0);
  expect(proof.pureTyping).toBe(true);
}

for (const { how, put } of INTO_PALETTE) {
  test(`コマンドパレットの入力欄に${how}文字列は欄に入り、コードは変わらず、外部入力として記録しない`, async ({
    page,
  }) => {
    const editor = await openWithCode(page);
    const input = await openPalette(editor);
    await put(input, EXTERNAL);
    await expect(input).toHaveValue(`>${EXTERNAL}`);
    await editor.press('Escape');

    await expectNothingRecorded(editor);
  });

  test(`コマンドパレットの入力欄に${how}文字列を、欄でコピーか切り取りをしてコードに貼ると、外部の貼り付けになる`, async ({
    page,
  }) => {
    const editor = await openWithCode(page);
    // 既にコードにある文字列を貼ると内部の貼り付けになるので、操作ごとに違う文字列を使う
    const [copied, cut] = ['COPIED', 'CUT'];
    for (const [key, text, code] of [
      ['C', copied, `${CODE}>${copied}`],
      ['X', cut, `${CODE}>${copied}>${cut}`],
    ] as const) {
      const input = await openPalette(editor);
      await put(input, text);
      await expect(input).toHaveValue(`>${text}`);
      await input.press(`${CLIPBOARD_MODIFIER}+A`);
      expect(await editor.take(key)).toBe(`>${text}`);
      await editor.press('Escape');
      await expect(input).toBeHidden();
      await editor.paste(code);
    }

    const proof = await editor.export();
    expect(proof.copies).toEqual([]);
    expect(proof.pastes).toEqual([
      ['insertFromPaste', `>${copied}`],
      ['insertFromPaste', `>${cut}`],
    ]);
    expect(proof.externalInputCount).toBe(2);
    expect(proof.pureTyping).toBe(false);
  });
}

test('検索の窓のツールチップに落とした文字列は、コードに入らず、外部入力として記録しない', async ({ page }) => {
  const editor = await openWithCode(page);
  const find = new FindWidget(editor.app);
  await find.open();
  await find.showReplace();
  // 2 段目のボタンのツールチップは、エディタの中に出る (1 段目のものは、エディタの上のタブに重なる)
  await find.replaceAllButton.hover();
  const tooltip = page.locator('.workbench-hover');
  await expect(tooltip).toBeVisible();
  await dropOn(tooltip);
  await editor.expectCode(CODE);
  await find.close();

  await expectNothingRecorded(editor);
});

const REFUSING: ReadonlyArray<{ name: string; show: (editor: ClipboardEditor) => Promise<Locator> }> = [
  {
    name: 'コマンドパレットの一覧',
    show: async (editor) => {
      await editor.press('F1');
      return editor.app.page.locator('.quick-input-list .monaco-list-row').first();
    },
  },
  {
    name: '補完の候補',
    show: async (editor) => {
      await editor.press('Control+Space');
      return editor.app.page.locator('.suggest-widget .monaco-list-row').first();
    },
  },
  {
    name: '右クリックのメニュー',
    show: async (editor) => {
      await editor.press('Shift+F10');
      return editor.app.page.locator('.monaco-menu');
    },
  },
];

test(`${REFUSING.map(({ name }) => name).join('・')}に落とした文字列は、コードに入らず、外部入力として記録しない`, async ({
  page,
}) => {
  const editor = await openWithCode(page);
  for (const { name, show } of REFUSING) {
    await test.step(name, async () => {
      const part = await show(editor);
      await expect(part).toBeVisible();
      await dropOn(part);
      await editor.expectCode(CODE);
      await editor.press('Escape');
      await expect(part).toBeHidden();
    });
  }

  await expectNothingRecorded(editor);
});
