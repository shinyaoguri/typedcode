import { test, expect, type Page } from '@playwright/test';
import type { ProofEvent } from './helpers/app.js';
import { ClipboardEditor, CLIPBOARD_MODIFIER } from './helpers/clipboardEditor.js';

/**
 * 右クリックのメニューとコマンドパレットからの貼り付けが、キーで貼ったときと同じに記録される (#1219)。
 *
 * Monaco のメニューは、DOM の `paste` イベントを起こさずにクリップボードを読んで本文へ入れる。editor はそのイベントで貼り付けを
 * 知るので、外部の 1 行が記録に残らず、Pure Typing のまま検証に合格していた。期待する記録は、同じ操作をキーでしたときのもの。
 */

const SPECS = ['legacy', 'typing-proof@1', 'typing-proof@2'] as const;

type Paste = (editor: ClipboardEditor) => Promise<void>;

const byKey: Paste = ({ app }) => app.page.keyboard.press(`${CLIPBOARD_MODIFIER}+V`);

/** カーソルと選択を動かさないように、メニューはキーで開く */
const byMenu: Paste = async (editor) => {
  await editor.app.page.keyboard.press('Shift+F10');
  await editor.chooseFromContextMenu('Paste');
};

const byPalette =
  (command: string): Paste =>
  async ({ app: { page } }) => {
    await page.keyboard.press('F1');
    const input = page.locator('.quick-input-widget input[type="text"]');
    await input.fill(`>${command}`);
    const row = page.locator('.quick-input-list .monaco-list-row').first();
    await expect(row.locator('.label-name').first()).toHaveText(command);
    await input.press('Enter');
  };

const copyFromOutside = (page: Page, text: string) =>
  page.evaluate((value) => navigator.clipboard.writeText(value), text);

/** 貼り付けの記録と、入った編集。キーとメニューで比べるので、時刻や番号のように毎回変わるものは除く */
const pasteRecords = (events: ProofEvent[]) =>
  events
    .filter((event) => event.type === 'externalInput' || event.type === 'contentChange')
    .map((event) => [event.type, event.inputType, event.data, (event.edit as { kind?: string } | undefined)?.kind]);

for (const spec of SPECS) {
  test(`${spec}: メニューとコマンドパレットから外部の 1 行を貼ると、編集より前に外部入力が 1 件ずつ残る`, async ({
    page,
  }) => {
    const editor = await ClipboardEditor.open(page, spec);
    const pasteFromRightClick: Paste = async () => {
      await editor.openContextMenu();
      await editor.chooseFromContextMenu('Paste');
    };
    const ways: [string, Paste][] = [
      ['FROM_RIGHT_CLICK', pasteFromRightClick],
      ['FROM_PALETTE', byPalette('Paste as Text')],
    ];
    await editor.app.typeCode('int a;');
    for (const [text, paste] of ways) {
      await copyFromOutside(page, text);
      await paste(editor);
      await expect.poll(() => editor.code()).toContain(text);
    }

    const proof = await editor.export();
    expect(proof.pastes).toEqual(ways.map(([text]) => ['insertFromPaste', text]));
    expect(proof.externalInputCount).toBe(ways.length);
    expect(proof.pureTyping).toBe(false);
    for (const [text] of ways) {
      const recorded = proof.events.filter((event) => event.data === text).map((event) => event.type);
      expect(recorded, 'the paste is recorded before the edit').toEqual(['externalInput', 'contentChange']);
    }
  });

  test(`${spec}: 自分のコードをコピーしてメニューから貼ると、内部の貼り付けになり、Pure Typing のまま`, async ({
    page,
  }) => {
    const editor = await ClipboardEditor.open(page, spec);
    await editor.app.typeCode('int a;');
    await editor.press('Mod+A');
    const copied = await editor.take('C');
    await editor.press('ArrowRight');
    await byMenu(editor);
    await editor.expectCode('int a;int a;');

    const proof = await editor.export();
    expect(proof.pastes).toEqual([['insertFromInternalPaste', copied]]);
    expect(proof.externalInputCount).toBe(0);
    expect(proof.pureTyping).toBe(true);
  });

  test(`${spec}: 選択の置き換え・複数行・複数カーソルも、メニューからの貼り付けの記録がキーと同じになる`, async ({
    page,
  }) => {
    const editor = await ClipboardEditor.open(page, spec);
    // 2 行を打ち、両方の行頭にカーソルを置く
    const twoCursors = async () => {
      await editor.app.typeCode('a\nb');
      await editor.expectCode('a\r\nb');
      await editor.press('Home', 'Mod+Alt+ArrowUp');
    };
    const selectAll = async () => {
      await editor.app.typeCode('old');
      await editor.press('Mod+A');
    };
    const scenarios = [
      { prepare: selectAll, text: 'NEW', code: 'NEW' },
      { prepare: selectAll, text: 'int x;\nint y;', code: 'int x;\r\nint y;' },
      { prepare: twoCursors, text: 'SAME', code: 'SAMEa\r\nSAMEb' },
      // 行の数がカーソルの数と同じなら、Monaco は 1 行ずつ配る
      { prepare: twoCursors, text: 'ONE\nTWO', code: 'ONEa\r\nTWOb' },
    ];
    const run = async (paste: Paste) => {
      for (const { prepare, text, code } of scenarios) {
        await prepare();
        await copyFromOutside(page, text);
        await paste(editor);
        await editor.expectCode(code);
        await editor.press('Escape', 'Mod+A', 'Backspace');
        await editor.expectCode('');
      }
    };
    await run(byKey);
    await run(byMenu);

    const records = pasteRecords((await editor.export()).events);
    const half = records.length / 2;
    expect(records.slice(half)).toEqual(records.slice(0, half));
    expect(records.filter(([type]) => type === 'externalInput').map(([, , data]) => data)).toEqual(
      [...scenarios, ...scenarios].map(({ text }) => text)
    );
  });
}

test('「Paste As…」で貼っても、選択画面を出さずにキーと同じに貼られ、外部入力が 1 件残る', async ({ page }) => {
  const editor = await ClipboardEditor.open(page, 'typing-proof@2');
  await editor.app.typeCode('int a;');
  await copyFromOutside(page, 'PASTE_AS');
  await byPalette('Paste As...')(editor);
  await editor.expectCode('int a;PASTE_AS');

  const proof = await editor.export();
  expect(pasteRecords(proof.events).slice(-2)).toEqual([
    ['externalInput', 'insertFromPaste', 'PASTE_AS', undefined],
    ['contentChange', 'insertReplacementText', 'PASTE_AS', 'paste'],
  ]);
  expect(proof.externalInputCount).toBe(1);
  expect(proof.pureTyping).toBe(false);
});
