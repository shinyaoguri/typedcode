// @vitest-environment happy-dom
/**
 * 外からの文字列のドロップのうち、コードに入れずブラウザに任せるものと、入れたときに止めるブラウザの動作のテスト (#1167)。
 * 落とす先の表示を出す・消す条件と、読み取り専用の間に何もしないことも見る。入る文字列・位置・undo は、実物の Monaco を
 * 動かす e2e の external-text-drop.spec.ts (editor) と author-text-drop.spec.ts (/author) が見る。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { attachExternalTextDrop, EXTERNAL_DROP_EDIT_SOURCE } from '../externalTextDrop.js';

const executeEdits = vi.fn();
const setDropTarget = vi.fn();
const clearDropTarget = vi.fn();
/** 落とした所のコードの位置。null はコードの外 (検索・置換ウィジェットの入力欄など) */
let position: { lineNumber: number; column: number } | null;
let readOnly: boolean;
let container: HTMLElement;

beforeEach(() => {
  executeEdits.mockClear();
  setDropTarget.mockClear();
  position = { lineNumber: 1, column: 2 };
  readOnly = false;
  container = document.createElement('div');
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

/** happy-dom の DragEvent は dataTransfer を持たないので、ブラウザと同じ形に足す */
function drag(type: 'dragover' | 'drop', types: string[], text = ''): DragEvent {
  const event = new DragEvent(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: { types, getData: () => text } });
  container.dispatchEvent(event);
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

  it('leaves a text drop outside the code, such as on the find input, to the browser', () => {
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
});
