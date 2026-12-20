import { test, expect, type JSHandle, type Page } from '@playwright/test';
import { EditorApp, readProofEvents } from './helpers/app.js';
import { DROP_TARGET, STANDARD_DROP_TARGET, externalTextDrag, type Point } from './helpers/externalTextDrag.js';
import { runVerifyCli } from './helpers/verifyCli.js';

/**
 * エディタの外から文字列をコードへドロップしたときの、入る文字列と記録 (#1167)。落とした位置に**そのままの文字列**が
 * 入り (Monaco の標準のドロップは末尾に `$0` を付け、`$`・`}`・`\` の前に `\` を足す)、これまでどおり
 * `externalInput` / `insertFromDrop` の 1 件がコードの編集より先に記録され、export した証明が verify-cli を通る。
 * undo 1 回で戻ること、行番号の余白と最終行より下に落としたときの位置、落とす先の表示、読み取り専用の間は入らないことも見る。
 *
 * ドロップは CDP (`Input.dispatchDragEvent`) で起こす。OS のアプリからの実機のドラッグと Safari では確かめていない。
 * エディタの中のドラッグでの移動・複製と、ドロップの編集の原因は monaco-edit-reasons.spec.ts、ファイルのドロップは
 * scenarios/template.spec.ts、/author の Monaco は author-text-drop.spec.ts が見る。
 */

/** dev フック `__tcTestEditor` (Monaco のエディタ本体) のうち、この spec が使うもの */
interface EditorHandle {
  getScrolledVisiblePosition(position: object): { left: number; top: number; height: number };
  getDomNode(): HTMLElement;
  updateOptions(options: { readOnly: boolean }): void;
}

async function editorHandle(page: Page): Promise<JSHandle<EditorHandle>> {
  return page.evaluateHandle(() => {
    const hook = (window as unknown as { __tcTestEditor?: EditorHandle }).__tcTestEditor;
    if (!hook) throw new Error('__tcTestEditor not available (dev hook missing)');
    return hook;
  });
}

/**
 * 1 行目の 1 文字目の直後の、画面上の座標。DOM の行から測らない (編集の直後に Monaco が行の要素を差し替え、外れた
 * 要素の座標 (0, 0) を読むことがある)。フックの方は、溜まった描画を済ませてから答える
 */
async function afterFirstCharacter(page: Page): Promise<Point> {
  return (await editorHandle(page)).evaluate((editor) => {
    const position = editor.getScrolledVisiblePosition({ lineNumber: 1, column: 2 });
    const origin = editor.getDomNode().getBoundingClientRect();
    return { x: origin.left + position.left, y: origin.top + position.top + position.height / 2 };
  });
}

/** アクティブなタブの内容。改行は LF に揃える (`Desktop Chrome` は Windows の UA なので CRLF になる)。 */
async function content(app: EditorApp): Promise<string> {
  return (await app.snapshot()).tabs[0]!.content.replace(/\r\n/g, '\n');
}

test('外から落とした文字列は落とした位置にそのまま入り、insertFromDrop の外部入力が 1 件だけ編集より先に記録され、verify が pass する', async ({
  page,
}) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('abc');

  const at = await afterFirstCharacter(page);
  const drag = await externalTextDrag(page, 'DROPPED');
  await drag(at, 'dragEnter', 'dragOver');
  await expect(page.locator(DROP_TARGET), 'the drop target is shown while dragging').toHaveCount(1);
  await drag(at, 'drop');
  await expect.poll(() => content(app)).toBe('aDROPPEDbc');
  await expect(page.locator(DROP_TARGET)).toHaveCount(0);

  await app.waitForSynced();
  await app.expectConsistent();
  const zipPath = await app.exportAllTabs();
  const events = await readProofEvents(zipPath);
  const drops = events.filter((e) => e.inputType === 'insertFromDrop');
  expect(drops.map((e) => [e.type, e.data])).toEqual([['externalInput', 'DROPPED']]);
  const edits = events.filter((e) => e.type === 'contentChange' && e.data === 'DROPPED');
  expect(edits).toHaveLength(1);
  expect(events.indexOf(drops[0]!), 'the external input precedes the edit').toBeLessThan(events.indexOf(edits[0]!));
  const result = runVerifyCli(zipPath, ['--mode', 'fast']);
  expect(result.passed, result.stdout + result.stderr).toBe(true);
});

test('記号・改行・タブを含むコードも落としたとおりに入り、カーソルはその直後で、undo 1 回で戻る', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('abc');
  const undo = `${await app.monacoModifier()}+Z`;

  for (const text of ['if (x) { y; }', '"$HOME\\n"', '${1:x} $0 \\} \\\\', 'if (x) {\n\ty;\n\t\tz;\n}\n']) {
    const drag = await externalTextDrag(page, text);
    await drag(await afterFirstCharacter(page), 'dragEnter', 'dragOver', 'drop');
    await expect.poll(() => content(app), { message: `drop ${JSON.stringify(text)}` }).toBe(`a${text}bc`);

    // ドロップの後はエディタにフォーカスがあり、落とした文字列の直後から打てる
    await page.keyboard.type('!');
    await expect.poll(() => content(app)).toBe(`a${text}!bc`);
    await page.keyboard.press(undo);
    await expect.poll(() => content(app), { message: 'undo the typed character' }).toBe(`a${text}bc`);
    await page.keyboard.press(undo);
    await expect.poll(() => content(app), { message: 'undo the drop at once' }).toBe('abc');
  }
});

test('行番号の余白に落とすとその行の先頭に、最終行より下の空白に落とすと最終行の末尾に入る', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('abc\ndef');

  const { x, y } = await afterFirstCharacter(page);
  const editor = (await page.locator('#editor').boundingBox())!;
  const drag = await externalTextDrag(page, 'DROPPED');
  await drag({ x: editor.x + 15, y }, 'dragEnter', 'dragOver', 'drop');
  await expect.poll(() => content(app)).toBe('DROPPEDabc\ndef');
  await drag({ x, y: editor.y + editor.height - 40 }, 'dragEnter', 'dragOver', 'drop');
  await expect.poll(() => content(app)).toBe('DROPPEDabc\ndefDROPPED');
});

test('落とす先の表示は、落とさずにエディタの外へ出ると消え、コードは変わらない', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('abc');

  const drag = await externalTextDrag(page, 'DROPPED');
  await drag(await afterFirstCharacter(page), 'dragEnter', 'dragOver');
  await expect(page.locator(DROP_TARGET)).toHaveCount(1);
  await expect(page.locator(DROP_TARGET), 'the shared CSS is loaded').toHaveCSS('border-right-style', 'dotted');
  await expect(page.locator(STANDARD_DROP_TARGET), 'the standard drop of Monaco is off').toHaveCount(0);
  const tabs = (await page.locator('#editor-tabs').boundingBox())!;
  await drag({ x: tabs.x + 5, y: tabs.y + 5 }, 'dragOver');
  await expect(page.locator(DROP_TARGET)).toHaveCount(0);
  expect(await content(app)).toBe('abc');
});

test('読み取り専用の間は、ドロップしてもコードに入らず落とす先も出ず、解くと同じドロップが入る', async ({ page }) => {
  const app = new EditorApp(page);
  await app.openCasualFresh();
  await app.typeCode('abc');
  // アプリが読み取り専用にするのは、アイドルでの記録の停止と、別のタブに記録を譲ったとき (main.ts)。どちらも画面を
  // 覆うのでドロップが届かない。エディタ自身が断ることを見るために、dev フックで同じ状態を直接作る
  const editor = await editorHandle(page);
  const setReadOnly = (readOnly: boolean) =>
    editor.evaluate((e, value) => e.updateOptions({ readOnly: value }), readOnly);
  const at = await afterFirstCharacter(page);
  const drag = await externalTextDrag(page, 'DROPPED');

  await setReadOnly(true);
  await drag(at, 'dragEnter', 'dragOver');
  await expect(page.locator(DROP_TARGET)).toHaveCount(0);
  await drag(at, 'drop');
  await app.expectConsistent();
  expect(await content(app)).toBe('abc');

  await setReadOnly(false);
  await drag(at, 'dragEnter', 'dragOver');
  await expect(page.locator(DROP_TARGET)).toHaveCount(1);
  await drag(at, 'drop');
  await expect.poll(() => content(app)).toBe('aDROPPEDbc');
});
