// @vitest-environment happy-dom
/**
 * Monaco の検索・置換の窓の見分けのテスト (#1217)。窓の形は monaco-editor 0.57 の findWidget.js に合わせる。今の Monaco が
 * この形であることは e2e の find-widget-paste.spec.ts と find-widget-drop.spec.ts が見る。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { isInFindWidget, isInFindWidgetReplaceInput, isInFindWidgetSearchInput } from '../findWidget.js';

beforeAll(() => {
  document.body.innerHTML = `<div class="monaco-editor"><div class="view-lines"></div><div class="find-widget">
    <div class="button"></div>
    <div class="find-part"><textarea></textarea></div>
    <div class="replace-part"><textarea></textarea></div>
  </div></div>`;
});

describe('find widget', () => {
  it.each([
    ['the find input', '.find-part textarea', { widget: true, search: true, replace: false }],
    ['the replace input', '.replace-part textarea', { widget: true, search: false, replace: true }],
    ['a button of the widget', '.find-widget .button', { widget: true, search: false, replace: false }],
    ['the code', '.view-lines', { widget: false, search: false, replace: false }],
  ])('tells where %s is', (_label, selector, expected) => {
    const target = document.querySelector(selector);

    expect({
      widget: isInFindWidget(target),
      search: isInFindWidgetSearchInput(target),
      replace: isInFindWidgetReplaceInput(target),
    }).toEqual(expected);
  });
});
