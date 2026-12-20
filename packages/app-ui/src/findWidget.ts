/**
 * Monaco の検索・置換の窓の DOM の見分け。窓の上のドロップを欄に任せる側 (`externalTextDrop.ts`) と、欄への入力の記録を
 * 決める側 (editor の `tracking/findWidgetInput.ts`・`CopyDetector`・`FindReplaceTracker`) が、同じ範囲を見るために共有する。
 *
 * monaco-editor の findWidget.js が `.find-widget` の中に検索欄の `.find-part` と置換欄の `.replace-part` を
 * 兄弟として作る (0.57 で確認)
 */

const FIND_WIDGET_SELECTOR = '.find-widget';
const FIND_WIDGET_SEARCH_PART_SELECTOR = '.find-widget .find-part';
const FIND_WIDGET_REPLACE_PART_SELECTOR = '.find-widget .replace-part';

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
