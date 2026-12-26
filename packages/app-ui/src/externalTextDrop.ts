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
 *
 * コードに重なって出る部品の上では、コードに入れない。検索・置換の窓の欄 (#1217) とコマンドパレットの入力欄 (#1244) では、
 * 欄の標準の動作 (落とした文字列が欄に入る) に任せ、それ以外の所 (ボタン・一覧・ツールチップなど) では断る。
 */

import type * as monaco from 'monaco-editor';
import { isInEditorOverlay, isInFindWidget, isInQuickInput } from './findWidget.js';

/**
 * ドロップの編集に付ける名前。Monaco の変更イベントの `detailedReasons` に `{ source: 'unknown', name }` として出るので、
 * 編集の原因だけで外からのドロップを見分けられる
 */
export const EXTERNAL_DROP_EDIT_SOURCE = 'typedcode.externalDrop';

/** 落とす先の表示の class (styles/components/_external-text-drop.css) */
const DROP_TARGET_CLASS = 'external-drop-target';

/**
 * 落とした文字列を、ブラウザの標準の動作で入れてよい欄か。ほかの部品の欄は、名前の変更のように、入れた文字列が、落とした記録の
 * 無いままコードに入りうるので断る
 */
const takesDroppedText = (target: EventTarget | null): boolean =>
  (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement) &&
  (isInFindWidget(target) || isInQuickInput(target));

/**
 * コンテナへの文字列のドロップを受け付ける。`dropIntoEditor` を切ったエディタに 1 回だけ付ける
 * @param accepts - いま受け付けるか。偽の間は、落とす先も出さない (貼り付けを禁止した試験。#1322)
 */
export function attachExternalTextDrop(
  editor: monaco.editor.IStandaloneCodeEditor,
  accepts: () => boolean = () => true
): void {
  const container = editor.getContainerDomNode();
  const dropTarget = editor.createDecorationsCollection();

  /** 落とす先の空の範囲。受け付けないときと、読み取り専用 (記録の停止中など) と、コードの外では null */
  const rangeAt = (event: DragEvent) => {
    // Monaco は、検索の窓のために先頭に空けた余白 (view zone) の位置として、窓やツールチップの上でも 1 行目の先頭を返す
    if (!accepts() || editor.getRawOptions().readOnly || isInEditorOverlay(event.target, container)) return null;
    const position = editor.getTargetAtClientPoint(event.clientX, event.clientY)?.position;
    if (!position) return null;
    const { lineNumber, column } = position;
    return { startLineNumber: lineNumber, startColumn: column, endLineNumber: lineNumber, endColumn: column };
  };

  // Monaco は、コンテナの中のどこの上の dragover も bubble で preventDefault し、欄の標準のドロップを効かなくする。部品の上では
  // その前に止める。ファイル (一緒に文字列を渡すものもある) は、エディタ領域のテンプレートの取込に任せる
  container.addEventListener(
    'dragover',
    (event) => {
      const { dataTransfer, target } = event;
      if (!dataTransfer?.types.includes('text/plain') || dataTransfer.types.includes('Files')) return;
      if (!isInEditorOverlay(target, container)) return;
      event.stopPropagation();
      dropTarget.clear();
      if (takesDroppedText(target)) return;
      // 受け付けないだけだと、リンクのドロップで、ブラウザがそのページを開く
      event.preventDefault();
      dataTransfer.dropEffect = 'none';
    },
    true
  );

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
