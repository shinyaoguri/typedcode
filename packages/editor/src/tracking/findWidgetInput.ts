/**
 * Monaco の検索・置換ウィジェットの入力欄の見分け (#732)。
 *
 * - paste: 検索欄はコードを変えないので、そこへの貼り付けはコードへの外部入力として記録しない。置換欄は
 *   「すべて置換」で貼った文字列がコードに入る。置換の文字列の出どころを編集に残せる typing-proof@2 のタブでは、
 *   実行した置換が外部入力になる (`FindReplaceTracker`。#1143) ので、貼った時点では記録しない。残せないタブ
 *   (typing-proof@1 と legacy) では、置換の編集が `replaceContent` で貼り付けとしては残らないので、貼った時点で
 *   外部ペーストとして記録する。窓は全タブで共有なので、別のタブで貼った文字列を使って置換したときは、置換したタブにも
 *   その編集の前に記録する (`FindReplaceTracker`。#1195)
 * - copy: ウィジェットの入力欄 (検索欄・置換欄) からの copy は、内部のコピーとして登録も記録もしない。
 *   コードをコピーしたのではないうえ、検索欄への貼り付けは記録しないので、検索欄で copy した外部の文字列を
 *   登録すると、コードへの貼り付けが `insertFromInternalPaste` になり外部の文字列を Pure Typing のまま
 *   持ち込める (洗浄の経路)
 */

import type { InputDetectorEventType } from './InputDetector.js';

/**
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

/**
 * Monaco のコンテナで拾う外部入力のうち、検索・置換ウィジェットが target なので拾わないもの
 * @param recordsReplacementSource - 記録先のタブが、置換の文字列の出どころを編集に残せるか
 */
export function ignoreFindWidgetInput(
  eventType: InputDetectorEventType,
  target: EventTarget | null,
  recordsReplacementSource: boolean
): boolean {
  switch (eventType) {
    case 'paste':
      return isInFindWidgetSearchInput(target) || (recordsReplacementSource && isInFindWidgetReplaceInput(target));
    case 'copy':
      return isInFindWidget(target);
    default:
      return false;
  }
}
