import type { Locator, Page } from '@playwright/test';

/**
 * エディタの外からの文字列のドラッグを、CDP (`Input.dispatchDragEvent`) で起こす (#1167)。
 *
 * `dragCancel` は `dragleave` を出さないので、落とさずに離れる操作は「エディタの外の座標への `dragOver`」で起こす。
 * 置くもの: 段階と位置を指定してドラッグを起こす操作・要素の中央の位置・落とす先の表示 (自前 / Monaco の標準) のセレクタ。
 */

export interface Point {
  x: number;
  y: number;
}

/**
 * 落とす先の表示 (packages/app-ui/src/externalTextDrop.ts)。Monaco の decoration には data-* を付けられないので、
 * class で見る
 */
export const DROP_TARGET = '.monaco-editor .external-drop-target';

/** Monaco の標準のドロップが出す表示。標準のドロップ (`dropIntoEditor`) を切り忘れると、上の表示と一緒に出る */
export const STANDARD_DROP_TARGET = '.monaco-editor .dnd-target';

/** 画面に出ている要素の中央 */
export async function centerOf(target: Locator): Promise<Point> {
  const box = await target.boundingBox();
  if (!box) throw new Error('the drop target is not visible');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** 外からの文字列のドラッグを、段階と位置を指定して起こす関数を作る。 */
export async function externalTextDrag(page: Page, text: string) {
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [{ mimeType: 'text/plain', data: text }], dragOperationsMask: 1 };
  return async (at: Point, ...phases: ('dragEnter' | 'dragOver' | 'drop')[]) => {
    for (const type of phases) await cdp.send('Input.dispatchDragEvent', { type, ...at, data });
  };
}
