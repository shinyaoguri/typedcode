import { expect, test } from '@playwright/test';
import { ClipboardEditor } from './helpers/clipboardEditor.js';

/**
 * 自分で打った行を Alt+↑ / Alt+↓ で動かしても、Pure Typing のまま (#1310)。
 *
 * Monaco は隣の行を反対側へ移す 2 つの編集で出し、改行の付く端が変わる。どの編集を許すかの細かい場合分けは shared の
 * `movedLine.test.ts` が持ち、ここでは実エディタの記録が verify-cli でそう判定されることを見る。
 */

const LINES = ['int a;', 'int b;', 'int c;', 'int d;'];

/** カーソルは 4 行目の行末から始まる */
const MOVES = [
  { name: '1 行を下へ', keys: ['ArrowUp', 'ArrowUp', 'ArrowUp', 'Alt+ArrowDown'], order: [1, 0, 2, 3] },
  {
    name: '2 行の選択を最終行より下へ',
    keys: ['ArrowUp', 'Shift+ArrowUp', 'Alt+ArrowDown'],
    order: [0, 3, 1, 2],
  },
  { name: '1 行を先頭へ', keys: ['ArrowUp', 'ArrowUp', 'Alt+ArrowUp'], order: [1, 0, 2, 3] },
  { name: '2 行の選択を先頭へ', keys: ['ArrowUp', 'Shift+ArrowUp', 'Alt+ArrowUp'], order: [1, 2, 0, 3] },
];

for (const spec of ['typing-proof@1', 'typing-proof@2'] as const) {
  test(`${spec}: 手で打った行を Alt+↑ / Alt+↓ で動かしても Pure Typing: YES を保つ (#1310)`, async ({ page }) => {
    const editor = await ClipboardEditor.open(page, spec);
    const newline = await editor.app.monacoNewline();
    const code = LINES.join(newline);
    await editor.app.typeCode(LINES.join('\n'));
    await editor.expectCode(code);

    for (const { name, keys, order } of MOVES) {
      await test.step(name, async () => {
        await editor.press(...keys);
        await editor.expectCode(order.map((index) => LINES[index]).join(newline));
        // 次の操作のために、行の並びとカーソルを元に戻す
        await editor.press('Mod+Z');
        await editor.expectCode(code);
        await editor.press('Mod+End');
      });
    }

    const { pureTyping, externalInputCount } = await editor.export();
    expect({ pureTyping, externalInputCount }).toEqual({ pureTyping: true, externalInputCount: 0 });
  });
}
