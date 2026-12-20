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
    <div id="editor"><div class="monaco-editor" id="code">
      <div class="native-edit-context"></div>
      <div class="find-widget"><div class="find-part"><textarea></textarea></div><div class="replace-part"><textarea></textarea></div></div>
      <div class="peekview-widget"><div class="monaco-editor"><div class="native-edit-context"></div></div></div>
    </div></div>`;
  calls = [];
  position = { lineNumber: 2, column: 7 };
  detector = new CopyDetector(
    {
      getContainerDomNode: () => el('#editor'),
      getDomNode: () => el('#code'),
      getPosition: () => ({ ...position }) as never,
    },
    (copied) => calls.push(copied)
  );
});

const CODE = '#code > .native-edit-context';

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
  it('reports the text that the editor put on the clipboard for a copy', () => {
    dispatch('copy', el(CODE), 'int a;\n');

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

  it.each([
    ['the find input', '.find-part textarea'],
    ['the replace input', '.replace-part textarea'],
    ['an editor opened inside the editor', '.peekview-widget .native-edit-context'],
  ])('reports neither a copy nor a cut made in %s', (_label, selector) => {
    dispatch('copy', el(selector), 'OUTSIDE');
    dispatch('cut', el(selector), 'OUTSIDE', edit);

    expect(calls).toEqual(['edit']);
  });
});
