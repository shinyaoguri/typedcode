/**
 * Monaco の検索・置換ウィジェットの入力欄への外部入力 (#732) と、コードに重なって出るほかの部品への外部入力 (#1244) の、
 * 記録の範囲。欄と部品の見分けは `@typedcode/app-ui/find-widget`。
 *
 * - paste / drop: 検索欄はコードを変えないので、そこへの貼り付けとドロップはコードへの外部入力として記録しない。置換欄は
 *   「すべて置換」で、貼った・落とした文字列がコードに入る。置換の文字列の出どころを編集に残せる typing-proof@2 のタブでは、
 *   実行した置換が外部入力になる (`FindReplaceTracker`。#1143) ので、貼った・落とした時点では記録しない。残せないタブ
 *   (typing-proof@1 と legacy) では、置換の編集が `replaceContent` で貼り付けとしては残らないので、その時点で
 *   外部入力として記録する。窓は全タブで共有なので、別のタブで入れた文字列を使って置換したときは、置換したタブにも
 *   その編集の前に記録する (`FindReplaceTracker`。#1195)
 * - drop は paste と違い、エディタ領域のドロップゾーンの capture で拾う。窓の上に落とした文字列をコードではなく欄に
 *   入れるのは `@typedcode/app-ui/external-text-drop` (#1217)
 * - コマンドパレットの入力欄: 入れた文字列はコードに入らないので、貼り付けもドロップも記録しない。名前の変更の欄など、決定すると
 *   コードに入る欄は、貼り付けを記録し、ドロップを断る
 * - copy / cut: 検索欄・置換欄・コマンドパレットなど、コードに重なって出る部品からの copy と cut は、内部のコピーとして登録も
 *   記録もしない (`CopyDetector`)。コードをコピーしたのではないうえ、検索欄とコマンドパレットへの貼り付けは記録しないので、
 *   そこで copy した外部の文字列を登録すると、コードへの貼り付けが `insertFromInternalPaste` になり外部の文字列を
 *   Pure Typing のまま持ち込める (洗浄の経路)
 */

import {
  isInEditorOverlay,
  isInFindWidget,
  isInFindWidgetReplaceInput,
  isInFindWidgetSearchInput,
  isInQuickInput,
} from '@typedcode/app-ui/find-widget';
import type { InputDetectorEventType } from './InputDetector.js';

/**
 * 拾う範囲に届いた外部入力のうち、検索・置換ウィジェットかコマンドパレットが target なので拾わないもの。コマンドパレットなど
 * ほかの部品へのドロップは、ファイルかどうかで分かれるので `isTextDropOnOverlay` が見る
 * @param recordsReplacementSource - 記録先のタブが、置換の文字列の出どころを編集に残せるか
 */
export function ignoreWidgetInput(
  eventType: InputDetectorEventType,
  target: EventTarget | null,
  recordsReplacementSource: boolean
): boolean {
  const ignoredInFindWidget =
    isInFindWidgetSearchInput(target) || (recordsReplacementSource && isInFindWidgetReplaceInput(target));
  switch (eventType) {
    case 'paste':
      return ignoredInFindWidget || isInQuickInput(target);
    case 'drop':
      return ignoredInFindWidget;
  }
}

/**
 * 検索・置換ウィジェットのほかの、コードに重なって出る部品 (コマンドパレットなど) への文字列のドロップか。欄に入るか断られるかで、
 * コードには入らないので拾わない。ファイルのドロップは、部品の上でもテンプレートの取込が受けるので拾う
 * @param container - Monaco に渡したコンテナ
 */
export function isTextDropOnOverlay(
  target: EventTarget | null,
  data: DataTransfer | null,
  container: HTMLElement
): boolean {
  return !data?.types.includes('Files') && !isInFindWidget(target) && isInEditorOverlay(target, container);
}
