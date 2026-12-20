// @vitest-environment happy-dom
/**
 * 外からの文字列のドロップのうち、コードに入れずブラウザに任せるものと、入れたときに止めるブラウザの動作のテスト (#1167)。
 * 落とす先の表示を出す・消す条件と、読み取り専用の間・コードに重なって出る部品の上で何もしないことも見る。入る文字列・位置・
 * undo は、実物の Monaco を動かす e2e の external-text-drop.spec.ts (editor) と author-text-drop.spec.ts (/author)、部品の欄に
 * 入ることは find-widget-drop.spec.ts と editor-overlay-drop.spec.ts が見る。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { attachExternalTextDrop, EXTERNAL_DROP_EDIT_SOURCE } from '../externalTextDrop.js';

const FIND_INPUT = '.find-part textarea';
const FIND_BUTTON = '.find-widget .button';
const PALETTE_INPUT = '.quick-input-widget input';
const TOOLTIP = '.workbench-hover';

const executeEdits = vi.fn();
const setDropTarget = vi.fn();
const clearDropTarget = vi.fn();
/** 落とした所のコードの位置。null はコードの外 */
let position: { lineNumber: number; column: number } | null;
let readOnly: boolean;
let container: HTMLElement;

beforeEach(() => {
  executeEdits.mockClear();
  setDropTarget.mockClear();
  position = { lineNumber: 1, column: 2 };
  readOnly = false;
  container = document.createElement('div');
  container.innerHTML = `<div class="monaco-editor">
    <div class="overflow-guard">
      <div class="view-lines"></div>
      <div class="overlayWidgets">
        <div class="find-widget"><div class="find-part"><textarea></textarea></div><div class="button"></div></div>
        <div class="quick-input-widget"><input type="text"><div class="quick-input-list"></div></div>
      </div>
    </div>
    <div class="overflowingContentWidgets"><div class="rename-box"><input type="text"></div></div>
  </div>
  <div class="context-view"><div class="workbench-hover"></div></div>`;
  // Monaco は、エディタを作るときにこれを付ける (コンテナの中のどこの上でも止める)
  container.addEventListener('dragover', (event) => event.preventDefault());
  attachExternalTextDrop({
    getContainerDomNode: () => container,
    createDecorationsCollection: () => ({ set: setDropTarget, clear: clearDropTarget }),
    getRawOptions: () => ({ readOnly }),
    getTargetAtClientPoint: () => ({ position }),
    revealPosition: () => {},
    focus: () => {},
    setPosition: () => {},
    pushUndoStop: () => true,
    executeEdits,
  } as unknown as Parameters<typeof attachExternalTextDrop>[0]);
});

/** happy-dom の DragEvent は dataTransfer を持たないので、ブラウザと同じ形に足す。`on` はコンテナの中の落とす先 */
function drag(type: 'dragover' | 'drop', types: string[], text = '', on = '.view-lines'): DragEvent {
  const event = new DragEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { types, getData: () => text, dropEffect: 'copy' } });
  container.querySelector(on)!.dispatchEvent(event);
  return event;
}

/** `to` (次に入る要素) へ移る dragleave */
function leaveTo(to: Element | null): void {
  const event = new DragEvent('dragleave', { bubbles: true });
  Object.defineProperty(event, 'relatedTarget', { value: to });
  container.dispatchEvent(event);
}

describe('attachExternalTextDrop', () => {
  it('stops the browser from opening a dropped link when its text is inserted', () => {
    const event = drag('drop', ['text/uri-list', 'text/plain'], 'https://example.com/');

    expect(executeEdits).toHaveBeenCalledWith(EXTERNAL_DROP_EDIT_SOURCE, [
      expect.objectContaining({ text: 'https://example.com/' }),
    ]);
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves a file drop without text to the template import and the browser', () => {
    const event = drag('drop', ['Files']);

    expect(executeEdits).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('leaves a text drop outside the code to the browser', () => {
    position = null;

    const event = drag('drop', ['text/plain'], 'term');

    expect(executeEdits).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it('shows the drop target for a text drag but not for a file drag', () => {
    drag('dragover', ['Files']);
    expect(setDropTarget).not.toHaveBeenCalled();

    drag('dragover', ['text/plain']);
    expect(setDropTarget).toHaveBeenCalledTimes(1);
  });

  it('keeps the drop target while the drag moves between elements of the editor and clears it on leaving', () => {
    const line = container.appendChild(document.createElement('div'));
    drag('dragover', ['text/plain']);
    clearDropTarget.mockClear();

    leaveTo(line);
    expect(clearDropTarget).not.toHaveBeenCalled();

    leaveTo(document.createElement('div'));
    expect(clearDropTarget).toHaveBeenCalledTimes(1);
  });

  it('neither shows a drop target nor inserts text while the editor is read-only', () => {
    readOnly = true;

    drag('dragover', ['text/plain']);
    drag('drop', ['text/plain'], 'DROPPED');

    expect(setDropTarget).not.toHaveBeenCalled();
    expect(executeEdits).not.toHaveBeenCalled();
  });

  // Monaco は窓の欄の上でもコードの位置を返す。欄に入れるのはブラウザの標準の動作なので、どちらのイベントも止めない
  it.each([
    ['the find widget', FIND_INPUT],
    ['the command palette', PALETTE_INPUT],
  ])('leaves a text drag and drop on an input of %s to the browser', (_label, on) => {
    const over = drag('dragover', ['text/plain'], '', on);
    const drop = drag('drop', ['text/plain'], 'term', on);

    expect([over.defaultPrevented, drop.defaultPrevented]).toEqual([false, false]);
    expect(setDropTarget).not.toHaveBeenCalled();
    expect(executeEdits).not.toHaveBeenCalled();
  });

  // 名前の変更の欄に入れた文字列は、決定するとコードに入る。落としたことはどこにも残らないので、欄でも断る
  it.each([
    ['the find widget outside its inputs', FIND_BUTTON],
    ['the list of the command palette', '.quick-input-list'],
    ['a tooltip', TOOLTIP],
    ['the input that renames a symbol in the code', '.rename-box input'],
  ])('refuses a text drag over %s and inserts nothing', (_label, on) => {
    const over = drag('dragover', ['text/plain'], '', on);
    drag('drop', ['text/plain'], 'term', on);

    expect(over.defaultPrevented).toBe(true);
    expect(over.dataTransfer?.dropEffect).toBe('none');
    expect(setDropTarget).not.toHaveBeenCalled();
    expect(executeEdits).not.toHaveBeenCalled();
  });

  it('clears the drop target when the drag moves from the code to the find widget', () => {
    drag('dragover', ['text/plain']);
    clearDropTarget.mockClear();

    drag('dragover', ['text/plain'], '', FIND_INPUT);

    expect(clearDropTarget).toHaveBeenCalled();
  });

  // Linux のファイルマネージャは、ファイルと一緒に text/plain も渡す
  it.each([
    ['an input of the find widget', FIND_INPUT],
    ['a button of the find widget', FIND_BUTTON],
    ['the input of the command palette', PALETTE_INPUT],
    ['a tooltip', TOOLTIP],
  ])('keeps accepting a file drag over %s for the template import', (_label, on) => {
    const over = drag('dragover', ['text/plain', 'Files'], '', on);
    drag('drop', ['text/plain', 'Files'], '/tmp/template.yaml', on);

    expect(over.defaultPrevented).toBe(true);
    expect(over.dataTransfer?.dropEffect).toBe('copy');
    expect(executeEdits).not.toHaveBeenCalled();
  });
});
