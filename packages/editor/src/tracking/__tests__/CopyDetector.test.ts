// @vitest-environment happy-dom
/**
 * CopyDetector のテスト (#1210)。
 *
 * Monaco は `copy` / `cut` イベントの中でクリップボードへ書き、切り取りでは本文を消す。消す時点は、EditContext では同じ
 * イベントの中、textarea では後のタスク。ここではその順を偽の Monaco で再現する。実物の順は e2e の
 * `copied-text-recording.spec.ts` (EditContext は Chromium、textarea は WebKit) が見る。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { CopyDetector, type CopiedText } from '../CopyDetector.js';

/** 起きた順: 知らせたコピー・切り取りと、本文を消す編集 */
let calls: Array<CopiedText | 'edit'>;
let position: { lineNumber: number; column: number };
let detector: CopyDetector;

beforeEach(() => {
  document.body.innerHTML = `
    <div id="editor"><div class="monaco-editor">
      <div class="overflow-guard" id="code">
        <div class="native-edit-context"></div>
        <textarea class="inputarea"></textarea>
        <div class="overlayWidgets">
          <div class="find-widget"><div class="find-part"><textarea></textarea></div><div class="replace-part"><textarea></textarea></div></div>
          <div class="quick-input-widget"><input type="text"></div>
          <div class="peekview-widget"><div class="monaco-editor"><div class="overflow-guard"><div class="native-edit-context"></div></div></div></div>
        </div>
      </div>
      <div class="overflowingContentWidgets">
        <div class="monaco-hover"><div class="monaco-tokenized-source"></div></div>
        <div class="rename-box"><input type="text"></div>
      </div>
    </div></div>`;
  calls = [];
  position = { lineNumber: 2, column: 7 };
  detector = new CopyDetector(
    {
      getContainerDomNode: () => el('#editor'),
      getPosition: () => ({ ...position }) as never,
    },
    (copied) => calls.push(copied)
  );
});

/** コードの入力要素 (EditContext の div と、それが無いブラウザの textarea) */
const CODE = '#code > .native-edit-context';
const CODE_TEXTAREA = '#code > .inputarea';

function el(selector: string): HTMLElement {
  return document.querySelector<HTMLElement>(selector)!;
}

/** 本文を消す編集。カーソルが動いた後に、記録の直前の呼び出しが来る (EditorController) */
function edit(): void {
  position = { lineNumber: 1, column: 1 };
  detector.reportPendingCut();
  calls.push('edit');
}

/** `target` が、入力要素の処理として `text` をクリップボードへ書く (`then` は続けてすること) */
function dispatch(type: 'copy' | 'cut', target: HTMLElement, text: string, then?: (event: Event) => void): void {
  target.addEventListener(
    type,
    (event) => {
      (event as ClipboardEvent).clipboardData!.setData('text/plain', text);
      then?.(event);
    },
    { once: true }
  );
  target.dispatchEvent(new ClipboardEvent(type, { clipboardData: new DataTransfer(), bubbles: true }));
}

describe('CopyDetector', () => {
  it.each([
    ['the EditContext', CODE],
    ['the textarea', CODE_TEXTAREA],
  ])('reports the text that the editor put on the clipboard for a copy in %s of the code', (_label, selector) => {
    dispatch('copy', el(selector), 'int a;\n');

    expect(calls).toEqual([{ text: 'int a;\n', position: { lineNumber: 2, column: 7 } }]);
  });

  it('reports a cut once, before the edit that removes the text inside the cut event', () => {
    dispatch('cut', el(CODE), 'int a;', edit);

    expect(calls).toEqual([{ text: 'int a;', position: { lineNumber: 2, column: 7 } }, 'edit']);
  });

  it('reports a cut once, before the edit that removes the text after the cut event', () => {
    dispatch('cut', el(CODE), 'int a;');
    edit();

    expect(calls).toEqual([{ text: 'int a;', position: { lineNumber: 2, column: 7 } }, 'edit']);
  });

  it.each(['copy', 'cut'] as const)('reports nothing for a %s that left the clipboard empty', (type) => {
    dispatch(type, el(CODE), '', edit);

    expect(calls).toEqual(['edit']);
  });

  it('does not report a cut that never reached the container with a later edit', () => {
    dispatch('cut', el(CODE), 'int a;', (event) => event.stopPropagation());
    edit();

    expect(calls).toEqual(['edit']);
  });

  // 欄の既定のコピーでは、イベントの中のデータは空で、元々知らせない。書いてあっても知らせないことを見る
  it.each([
    ['the find input', '.find-part textarea'],
    ['the replace input', '.replace-part textarea'],
    ['the input of the command palette', '.quick-input-widget input'],
    ['the input that renames a symbol', '.rename-box input'],
    ['the text of a hover', '.monaco-tokenized-source'],
    ['an editor opened inside the editor', '.peekview-widget .native-edit-context'],
  ])('reports neither a copy nor a cut made in %s', (_label, selector) => {
    dispatch('copy', el(selector), 'OUTSIDE');
    dispatch('cut', el(selector), 'OUTSIDE', edit);

    expect(calls).toEqual(['edit']);
  });
});
