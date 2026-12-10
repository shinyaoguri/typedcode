/**
 * Monaco の検索・置換ウィジェットの検索欄の見分け (#732)。
 *
 * 検索欄はコードを変えないので、そこへの貼り付けはコードへの外部入力として記録しない。置換欄は
 * 「すべて置換」で貼った文字列がコードに入る (置換の編集は `replaceContent` で、貼り付けとしては残らない)
 * ので見分けの対象にせず、今までどおり外部ペーストとして記録する。検索・置換の操作そのものを proof に
 * 載せる本来の形は #964。
 */

/**
 * 検索欄を含む部分。monaco-editor の findWidget.js が `.find-widget` の中に検索欄の `.find-part` と
 * 置換欄の `.replace-part` を兄弟として作る (0.57 で確認)
 */
const FIND_WIDGET_SEARCH_PART_SELECTOR = '.find-widget .find-part';

/** target が Monaco の検索・置換ウィジェットの検索欄 (置換欄を除く) の中にあるか */
export function isInFindWidgetSearchInput(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(FIND_WIDGET_SEARCH_PART_SELECTOR) !== null;
}
