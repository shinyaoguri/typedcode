/**
 * メニューとコマンドからの貼り付けを、キーと同じ paste イベントに乗せる (#1219)。
 * 実際のメニューからの記録は packages/e2e/tests/menu-paste-recording.spec.ts が見る
 *
 * @vitest-environment happy-dom
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const monaco = vi.hoisted(() => ({
  commands: new Map<string, () => unknown>(),
  editors: [] as { hasTextFocus(): boolean; focus(): void }[],
}));
vi.mock('monaco-editor', () => ({
  editor: {
    registerCommand: (id: string, handler: () => unknown) => {
      monaco.commands.set(id, handler);
      return { dispose: () => {} };
    },
    getEditors: () => monaco.editors,
  },
}));

const { routePasteCommandThroughPasteEvent } = await import('../pasteCommand.js');

const readText = vi.fn<() => Promise<string>>();
const focus = vi.fn();
/** コンテナで聞いた paste の、起きた要素と文字列 */
let pasted: { target: EventTarget | null; text: string | undefined; cancelable: boolean }[] = [];
let codeHasFocus = true;

const input = (id: string) => document.querySelector<HTMLTextAreaElement>(`#${id}`)!;

/** コマンドを実行し、クリップボードを読んだ後の処理まで進める。`returned` はコマンドが返した値そのもの */
async function runPasteCommand(): Promise<{ returned: unknown }> {
  const returned = monaco.commands.get('editor.action.clipboardPasteAction')!();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { returned };
}

beforeEach(() => {
  document.body.innerHTML = '<div id="editor"><textarea id="code"></textarea><textarea id="find"></textarea></div>';
  Object.defineProperty(navigator, 'clipboard', { value: { readText }, configurable: true });
  readText.mockReset().mockResolvedValue('OUTSIDE');
  focus.mockReset();
  pasted = [];
  codeHasFocus = true;
  monaco.commands.clear();
  monaco.editors = [
    { hasTextFocus: () => false, focus: () => expect.unreachable('another editor must not be focused') },
    { hasTextFocus: () => codeHasFocus, focus },
  ];
  document.getElementById('editor')!.addEventListener('paste', (event) => {
    const text = event.clipboardData?.getData('text/plain');
    pasted.push({ target: event.target, text, cancelable: event.cancelable });
  });
  routePasteCommandThroughPasteEvent();
  input('code').focus();
});

describe('routePasteCommandThroughPasteEvent', () => {
  it('raises one cancelable paste event with the clipboard text on the focused code input', async () => {
    await runPasteCommand();
    expect(pasted).toEqual([{ target: input('code'), text: 'OUTSIDE', cancelable: true }]);
  });

  it('gives the focus back to the editor before the paste, on the input that had it', async () => {
    focus.mockImplementation(() => expect(pasted).toEqual([]));
    readText.mockImplementation(async () => {
      input('code').blur();
      return 'OUTSIDE';
    });
    await runPasteCommand();
    expect(focus).toHaveBeenCalledOnce();
    expect(pasted.map(({ target }) => target)).toEqual([input('code')]);
  });

  it('does not make the caller wait for the paste', async () => {
    expect((await runPasteCommand()).returned).toBeUndefined();
    expect(pasted).toHaveLength(1);
  });

  it('does nothing when no code input has the focus (the find widget, for example)', async () => {
    codeHasFocus = false;
    input('find').focus();
    await runPasteCommand();
    expect(readText).not.toHaveBeenCalled();
    expect(pasted).toEqual([]);
  });

  it('does nothing when the clipboard is empty', async () => {
    readText.mockResolvedValue('');
    await runPasteCommand();
    expect(pasted).toEqual([]);
    expect(focus).not.toHaveBeenCalled();
  });

  it('does nothing when the clipboard cannot be read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    readText.mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    await runPasteCommand();
    expect(pasted).toEqual([]);
    expect(error).toHaveBeenCalledOnce();
    error.mockRestore();
  });
});
