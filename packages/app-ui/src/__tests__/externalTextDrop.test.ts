// @vitest-environment happy-dom
/**
 * 外からの文字列のドロップのうち、コードに入れずブラウザに任せるものと、入れたときに止めるブラウザの動作のテスト (#1167)。
 * 入る文字列・位置・undo・読み取り専用は、実物の Monaco を動かす e2e の
 * external-text-drop.spec.ts (editor) と author-text-drop.spec.ts (/author) が見る。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { attachExternalTextDrop, EXTERNAL_DROP_EDIT_SOURCE } from '../externalTextDrop.js';

const executeEdits = vi.fn();
const setDropTarget = vi.fn();
/** 落とした所のコードの位置。null はコードの外 (検索・置換ウィジェットの入力欄など) */
let position: { lineNumber: number; column: number } | null;
let container: HTMLElement;

beforeEach(() => {
  executeEdits.mockClear();
  setDropTarget.mockClear();
  position = { lineNumber: 1, column: 2 };
  container = document.createElement('div');
  attachExternalTextDrop({
    getContainerDomNode: () => container,
    createDecorationsCollection: () => ({ set: setDropTarget, clear: () => {} }),
    getRawOptions: () => ({}),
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
});
