/**
 * Monaco の検索・置換の窓と、コードに重なって出る部品の DOM の見分け。部品の上のドロップを欄に任せるか断る側
 * (`externalTextDrop.ts`) と、外部入力の記録を決める側 (editor の `tracking/findWidgetInput.ts`・`CopyDetector`・
 * `FindReplaceTracker`) が、同じ範囲を見るために共有する。
 *
 * monaco-editor の findWidget.js が `.find-widget` の中に検索欄の `.find-part` と置換欄の `.replace-part` を
 * 兄弟として作る (0.57 で確認)
 */

const FIND_WIDGET_SELECTOR = '.find-widget';
const FIND_WIDGET_SEARCH_PART_SELECTOR = '.find-widget .find-part';
const FIND_WIDGET_REPLACE_PART_SELECTOR = '.find-widget .replace-part';
const QUICK_INPUT_SELECTOR = '.quick-input-widget';
/** エディタの本体がコードを表示する領域 (コンテナから見た位置)。行番号の余白・ミニマップ・最終行より下の空白も入る */
const CODE_AREA_SELECTOR = ':scope > .monaco-editor > .overflow-guard';
/** コードを表示する領域の中で、重なる部品が置かれる層 */
const WIDGET_LAYER_SELECTOR = '.overlayWidgets, .contentWidgets';

function isInside(target: EventTarget | null, selector: string): boolean {
  return target instanceof Element && target.closest(selector) !== null;
}

/** target が Monaco の検索・置換ウィジェットの検索欄 (置換欄を除く) の中にあるか */
export function isInFindWidgetSearchInput(target: EventTarget | null): boolean {
  return isInside(target, FIND_WIDGET_SEARCH_PART_SELECTOR);
}

/** target が Monaco の検索・置換ウィジェットの置換欄の中にあるか */
export function isInFindWidgetReplaceInput(target: EventTarget | null): boolean {
  return isInside(target, FIND_WIDGET_REPLACE_PART_SELECTOR);
}

/** target が Monaco の検索・置換ウィジェット (検索欄・置換欄を含む) の中にあるか */
export function isInFindWidget(target: EventTarget | null): boolean {
  return isInside(target, FIND_WIDGET_SELECTOR);
}

/** target が Monaco のコマンドパレット (行への移動など、同じ窓を使うものを含む) の中にあるか */
export function isInQuickInput(target: EventTarget | null): boolean {
  return isInside(target, QUICK_INPUT_SELECTOR);
}

/**
 * target がエディタのコンテナの中の、コードに重なって出る部品 (検索・置換の窓・コマンドパレット・ツールチップ・補完の候補・
 * メニューなど) の中にあるか。部品によって置かれる所が違うので名前は並べず、コードを表示する領域の外をすべて部品とみなす
 */
export function isInEditorOverlay(target: EventTarget | null, container: HTMLElement): boolean {
  if (!(target instanceof Node) || !container.contains(target)) return false;
  const codeArea = container.querySelector(CODE_AREA_SELECTOR);
  return !codeArea?.contains(target) || isInside(target, WIDGET_LAYER_SELECTOR);
}
