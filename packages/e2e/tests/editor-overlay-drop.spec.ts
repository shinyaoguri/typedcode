import { test, expect, type Locator, type Page } from '@playwright/test';
import { ClipboardEditor } from './helpers/clipboardEditor.js';
import { centerOf, externalTextDrag } from './helpers/externalTextDrag.js';
import { FindWidget } from './helpers/findWidget.js';

/**
 * コードに重なって出る Monaco の部品へ、外から落とした文字列 (#1244)。コードは変わらず、外部入力も記録しない。
 *
 * - コマンドパレットの入力欄: 落とした文字列が欄に入る
 * - 欄でない所 (パレットの一覧・ツールチップ・補完の候補・右クリックのメニュー): ドロップを断る
 *
 * 検索・置換の窓は find-widget-drop.spec.ts、コードの上は external-text-drop.spec.ts、/author は author-text-drop.spec.ts が
 * 見る。ドロップは CDP で起こす (OS のアプリからの実機のドラッグでは確かめていない)。
 */

const EXTERNAL = 'xy';
const CODE = 'abcdef ab';

async function openWithCode(page: Page): Promise<ClipboardEditor> {
  const editor = await ClipboardEditor.open(page, 'typing-proof@1');
  await editor.app.typeCode(CODE);
  return editor;
}

/** 部品の中央に落とす */
async function dropOn(target: Locator): Promise<void> {
  const drag = await externalTextDrag(target.page(), EXTERNAL);
  // 別の要素に移った最初の 1 回は、Chromium は dragenter だけを起こす (実際のドラッグでは dragOver が続けて届く)
  await drag(await centerOf(target), 'dragEnter', 'dragOver', 'dragOver', 'drop');
}

async function expectNothingRecorded(editor: ClipboardEditor): Promise<void> {
  await editor.expectCode(CODE);
  await editor.app.expectConsistent();
  const proof = await editor.export();
  const externalInputs = proof.events.filter((event) => event.type === 'externalInput');
  expect(externalInputs.map((event) => [event.inputType, event.data])).toEqual([]);
  expect(proof.externalInputCount).toBe(0);
  expect(proof.pureTyping).toBe(true);
}

test('コマンドパレットの入力欄に落とした文字列は欄に入り、コードは変わらず、外部入力として記録しない', async ({
  page,
}) => {
  const editor = await openWithCode(page);
  await editor.press('F1');
  const input = page.locator('.quick-input-widget input[type="text"]');
  await expect(input).toHaveValue('>');
  await dropOn(input);
  await expect(input).toHaveValue(`>${EXTERNAL}`);
  await editor.press('Escape');

  await expectNothingRecorded(editor);
});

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
