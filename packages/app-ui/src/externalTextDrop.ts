/**
 * エディタの外から Monaco への文字列のドロップ (#1167)。落とした位置に、落とした文字列をそのまま入れる。
 *
 * Monaco の標準のドロップ (`dropIntoEditor`) は、エディタを作る側 (editor の main.ts と /author の EditorArea.ts) が
 * 切っておく。標準のドロップは文字列をスニペットとして組み立て (`$`・`}`・`\` の前に `\` を足し、末尾に `$0` を付ける)、
 * 単体で使うときの編集サービスがそれを解かずに入れるので、コードが壊れる (monaco-editor 0.57 で確認)。標準の
 * ドロップが出していた落とす先の表示も、ここで出す。
 *
 * ここは証明に何も記録しない。editor では、外部入力 (`externalInput` / `insertFromDrop`) の記録を `InputDetector` が
 * ドロップゾーン (`.workbench`) の capture で行うので、ここ (コンテナの bubble) の編集より必ず先になる。エディタの中の
 * ドラッグでの移動・複製は Monaco がマウスのイベントで行い (`dragAndDrop`)、ここを通らない。
 */

import type * as monaco from 'monaco-editor';

/**
 * ドロップの編集に付ける名前。Monaco の変更イベントの `detailedReasons` に `{ source: 'unknown', name }` として出るので、
 * 編集の原因だけで外からのドロップを見分けられる
 */
export const EXTERNAL_DROP_EDIT_SOURCE = 'typedcode.externalDrop';

/** 落とす先の表示の class (styles/components/_external-text-drop.css) */
const DROP_TARGET_CLASS = 'external-drop-target';

/** コンテナへの文字列のドロップを受け付ける。`dropIntoEditor` を切ったエディタに 1 回だけ付ける */
export function attachExternalTextDrop(editor: monaco.editor.IStandaloneCodeEditor): void {
  const container = editor.getContainerDomNode();
  const dropTarget = editor.createDecorationsCollection();

  /** 落とす先の空の範囲。読み取り専用 (記録の停止中など) と、コードの外 (検索欄など) では null */
  const rangeAt = (event: DragEvent) => {
    if (editor.getRawOptions().readOnly) return null;
    const position = editor.getTargetAtClientPoint(event.clientX, event.clientY)?.position;
    if (!position) return null;
    const { lineNumber, column } = position;
    return { startLineNumber: lineNumber, startColumn: column, endLineNumber: lineNumber, endColumn: column };
  };

  // dragover を受け付けること (preventDefault) は、dropIntoEditor を切っても Monaco が行う
  container.addEventListener('dragover', (event) => {
    const range = event.dataTransfer?.types.includes('text/plain') ? rangeAt(event) : null;
    if (!range) {
      dropTarget.clear();
      return;
    }
    dropTarget.set([{ range, options: { className: DROP_TARGET_CLASS } }]);
    editor.revealPosition({ lineNumber: range.startLineNumber, column: range.startColumn });
  });

  // コンテナの中の要素をまたぐだけの dragleave では消さない
  container.addEventListener('dragleave', (event) => {
    if (event.relatedTarget instanceof Node && container.contains(event.relatedTarget)) return;
    dropTarget.clear();
  });

  container.addEventListener('drop', (event) => {
    dropTarget.clear();
    // editor の InputDetector が記録するのと同じ文字列。ファイルだけのドロップでは空
    const text = event.dataTransfer?.getData('text');
    const range = text ? rangeAt(event) : null;
    if (!text || !range) return;

    // ブラウザの既定の動作 (リンクのドロップなら、そのページを開く) を止める
    event.preventDefault();
    editor.focus();
    editor.setPosition({ lineNumber: range.startLineNumber, column: range.startColumn });
    // 前後の打鍵と混ぜず、undo 1 回でドロップだけを戻せるようにする
    editor.pushUndoStop();
    editor.executeEdits(EXTERNAL_DROP_EDIT_SOURCE, [{ range, text }]);
    editor.pushUndoStop();
  });
}
