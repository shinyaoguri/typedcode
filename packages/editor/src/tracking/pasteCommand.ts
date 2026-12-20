/**
 * pasteCommand - メニューとコマンドからの貼り付けを、キーでの貼り付けと同じ経路に乗せる (#1219)
 *
 * Monaco の貼り付けのコマンド (右クリックのメニュー・コマンドパレットの「Paste as Text」など) は、クリップボードを自分で
 * 読んで本文へ直接入れ、DOM の `paste` イベントを起こさない。editor は貼り付けをそのイベントで知る (`InputDetector`) ので、
 * 外部の文字列が記録に残らず、Pure Typing のまま通っていた。コマンドを、読んだ文字列の `paste` イベントを起こすものに
 * 差し替える。記録・内部かどうかの判定・本文への反映は、キーで貼ったときの処理がそのまま行う。
 */

import * as monaco from 'monaco-editor';

/**
 * Monaco の貼り付けのコマンド。「Paste as …」も中でこれを呼ぶ。名前が変わると差し替えが効かなくなるので、
 * `packages/e2e/tests/menu-paste-recording.spec.ts` が実際のメニューで見張る
 */
const PASTE_COMMAND = 'editor.action.clipboardPasteAction';

/** 同じ名前のコマンドは、後から登録した方が使われる */
export function routePasteCommandThroughPasteEvent(): monaco.IDisposable {
  return monaco.editor.registerCommand(PASTE_COMMAND, () => {
    // Monaco と同じく、コードの入力欄にフォーカスがあるときだけ貼る (検索・置換の窓の入力欄などでは何もしない)
    const editor = monaco.editor.getEditors().find((candidate) => candidate.hasTextFocus());
    const input = document.activeElement;
    // 貼り終わるのを待たせない。「Paste as …」は待っている間の `paste` を選択画面に回すので、記録だけ残って貼られないことがある
    if (editor && input) void pasteFromClipboard(editor, input);
  });
}

async function pasteFromClipboard(editor: monaco.editor.ICodeEditor, input: Element): Promise<void> {
  const text = await readClipboardText();
  if (text === '') return;

  // 読む許可を求める画面などでフォーカスが外れていると、Monaco は貼り付けを本文に入れない
  editor.focus();
  const clipboardData = new DataTransfer();
  clipboardData.setData('text/plain', text);
  input.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
}

/** 読めないとき (許可が無いなど) は、Monaco と同じく空として扱い、何も貼らない */
async function readClipboardText(): Promise<string> {
  try {
    return await navigator.clipboard.readText();
  } catch (error) {
    console.error('[pasteCommand] Failed to read the clipboard:', error);
    return '';
  }
}
