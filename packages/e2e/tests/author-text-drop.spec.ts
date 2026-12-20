import { test, expect, type Page } from '@playwright/test';
import {
  TWO_PROBLEMS,
  documentState,
  editorGroup,
  openAuthorFolder,
  openFromExplorer,
  readFolderFile,
  tab,
} from './helpers/author.js';
import {
  DROP_TARGET,
  STANDARD_DROP_TARGET,
  centerOf,
  externalTextDrag,
  type Point,
} from './helpers/externalTextDrag.js';

/**
 * `/author` の Monaco へ、外から文字列をドロップしたときに入る文字列 (#1167)。落とした位置に**そのままの文字列**が入り
 * (Monaco の標準のドロップは末尾に `$0` を付け、`$`・`}`・`\` の前に `\` を足す)、保存したファイルも同じ内容になる。
 * undo 1 回で戻ること、分割した右の群でも同じこと、落とす先の表示が出て消えること、コマンドパレットの入力欄に落とすと
 * 文書ではなく欄に入ること (#1244) も見る。
 *
 * 入れる処理は editor と同じ部品 (packages/app-ui/src/externalTextDrop.ts)。記録との順番と読み取り専用の間の扱いは
 * editor だけの話なので external-text-drop.spec.ts が見る。ドロップは CDP で起こす (OS のアプリからの実機のドラッグと
 * Safari では確かめていない)。
 */

const FOLDER = 'e2e-material-1167';
const SOLUTION = 'p1-解答.c';
/** 改行で終わるので、入る改行も LF のまま (改行の無い文書では、Monaco が OS の既定の改行を選ぶ。Enter でも同じ) */
const FILES = { ...TWO_PROBLEMS, [SOLUTION]: 'abc\n' };

/** 群のエディタの 1 行目 (描画が `text` になるのを待つ) の、1 文字目の直後の画面上の座標 */
async function afterFirstCharacter(page: Page, text: string, group: 0 | 1 = 0): Promise<Point> {
  let point: Point | null = null;
  await expect
    .poll(async () => {
      // 編集の直後は Monaco が行の要素を差し替えるので、探すのと測るのを 1 回の中で済ませる
      point = await editorGroup(page, group).evaluate((root, text) => {
        const lines = [...root.querySelectorAll<HTMLElement>('.view-line')];
        const first = lines.sort((a, b) => a.offsetTop - b.offsetTop)[0];
        const node = first && document.createTreeWalker(first, NodeFilter.SHOW_TEXT).nextNode();
        if (!node || first.textContent?.replaceAll('\u00a0', ' ') !== text) return null;
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, 1);
        const rect = range.getBoundingClientRect();
        return rect.width > 0 ? { x: rect.right, y: rect.top + rect.height / 2 } : null;
      }, text);
      return point !== null;
    })
    .toBe(true);
  return point!;
}

async function text(page: Page): Promise<string | undefined> {
  return (await documentState(page, SOLUTION))?.text;
}

test('/author: 外から落としたコードは落とした位置にそのまま入り、undo 1 回で戻り、保存したファイルも同じ内容になる', async ({
  page,
}) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, SOLUTION, 'solution');

  for (const dropped of ['if (x) { y; }', '${1:x} $0 \\} "\\n"', 'if (x) {\n\ty;\n\t\tz;\n}\n']) {
    const drag = await externalTextDrag(page, dropped);
    await drag(await afterFirstCharacter(page, 'abc'), 'dragEnter', 'dragOver', 'drop');
    await expect.poll(() => text(page), { message: `drop ${JSON.stringify(dropped)}` }).toBe(`a${dropped}bc\n`);
    await page.keyboard.press('ControlOrMeta+s');
    await expect(tab(page, SOLUTION)).toHaveAttribute('data-dirty', 'false');
    expect(await readFolderFile(page, FOLDER, SOLUTION)).toBe(`a${dropped}bc\n`);

    // ドロップの後はエディタにフォーカスがあるので、そのまま undo できる
    await page.keyboard.press('Control+z');
    await expect.poll(() => text(page), { message: 'undo the drop at once' }).toBe('abc\n');
  }
});

test('/author: 分割した右の群でも、落とす先が表示されてそのままの文字列が入り、外へ出ると表示が消える', async ({
  page,
}) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, SOLUTION, 'solution');
  await page.locator('#author-split-btn').click();
  await expect(editorGroup(page, 1)).toHaveAttribute('data-active-path', SOLUTION);
  const targets = (group: 0 | 1) => editorGroup(page, group).locator(DROP_TARGET);

  const at = await afterFirstCharacter(page, 'abc', 1);
  const drag = await externalTextDrag(page, 'if (x) { y; }');
  await drag(at, 'dragEnter', 'dragOver');
  await expect(targets(1)).toHaveCount(1);
  await expect(targets(1), 'the shared CSS is loaded').toHaveCSS('border-right-style', 'dotted');
  await expect(targets(0)).toHaveCount(0);
  await expect(page.locator(STANDARD_DROP_TARGET), 'the standard drop of Monaco is off').toHaveCount(0);
  // 落とさずにエディタの外 (タブの並び) へ出る
  const tabBox = (await tab(page, SOLUTION, 1).boundingBox())!;
  await drag({ x: tabBox.x + 5, y: tabBox.y + 5 }, 'dragOver');
  await expect(targets(1)).toHaveCount(0);
  expect(await text(page)).toBe('abc\n');

  await drag(at, 'dragOver', 'drop');
  await expect.poll(() => text(page)).toBe('aif (x) { y; }bc\n');
  await expect(targets(1)).toHaveCount(0);
});

test('/author: コマンドパレットの入力欄に落とした文字列は欄に入り、文書は変わらない', async ({ page }) => {
  await openAuthorFolder(page, FOLDER, FILES);
  await openFromExplorer(page, SOLUTION, 'solution');
  await editorGroup(page, 0).locator('.view-line').first().click();
  await page.keyboard.press('F1');
  const input = editorGroup(page, 0).locator('.quick-input-widget input[type="text"]');
  await expect(input).toHaveValue('>');

  const drag = await externalTextDrag(page, 'DROPPED');
  await drag(await centerOf(input), 'dragEnter', 'dragOver', 'drop');
  await expect(input).toHaveValue('>DROPPED');
  expect(await text(page)).toBe('abc\n');
  await expect(tab(page, SOLUTION)).toHaveAttribute('data-dirty', 'false');
});
