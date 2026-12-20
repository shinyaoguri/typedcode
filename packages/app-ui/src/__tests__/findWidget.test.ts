// @vitest-environment happy-dom
/**
 * Monaco の検索・置換の窓 (#1217) と、コードに重なって出る部品 (#1244) の見分けのテスト。形は monaco-editor 0.57 に合わせる。
 * 今の Monaco がこの形であることは e2e の find-widget-paste.spec.ts・find-widget-drop.spec.ts・editor-overlay-drop.spec.ts が見る。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  isInEditorOverlay,
  isInFindWidget,
  isInFindWidgetReplaceInput,
  isInFindWidgetSearchInput,
} from '../findWidget.js';

beforeAll(() => {
  document.body.innerHTML = `<div id="editor">
    <div class="monaco-editor">
      <div class="overflow-guard">
        <div class="native-edit-context"></div>
        <div class="margin"></div>
        <div class="lines-content">
          <div class="view-lines"></div>
          <div class="contentWidgets"><div class="post-edit-widget"></div></div>
        </div>
        <div class="overlayWidgets">
          <div class="find-widget">
            <div class="button"></div>
            <div class="find-part"><textarea></textarea></div>
            <div class="replace-part"><textarea></textarea></div>
          </div>
          <div class="quick-input-widget"><input type="text"></div>
          <div class="peekview-widget"><div class="monaco-editor"><div class="overflow-guard">
            <div class="peeked-lines"></div>
          </div></div></div>
        </div>
        <div class="minimap"></div>
      </div>
      <div class="overflowingContentWidgets">
        <div class="suggest-widget"></div>
        <div class="monaco-hover"><div class="monaco-editor"><div class="overflow-guard"><div class="hovered-lines"></div></div></div></div>
      </div>
      <div class="shadow-root-host"></div>
    </div>
    <div class="context-view"><div class="workbench-hover"></div></div>
  </div>
  <div id="terminal"></div>`;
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

describe('editor overlay', () => {
  const inOverlay = (selector: string) =>
    isInEditorOverlay(document.querySelector(selector), document.getElementById('editor')!);

  it.each([
    ['the code', '.view-lines'],
    ['the input element of the code', '.native-edit-context'],
    ['the line number margin', '.margin'],
    ['the minimap', '.minimap'],
    ['an element outside the editor', '#terminal'],
  ])('does not count %s as a part over the code', (_label, selector) => {
    expect(inOverlay(selector)).toBe(false);
  });

  it.each([
    ['the find widget', '.find-part textarea'],
    ['the command palette', '.quick-input-widget input'],
    ['an editor opened inside a peek view', '.peeked-lines'],
    ['an editor shown inside a hover', '.hovered-lines'],
    ['a widget placed between the lines', '.post-edit-widget'],
    ['the suggestions', '.suggest-widget'],
    ['a context menu in a shadow root', '.shadow-root-host'],
    ['a tooltip', '.workbench-hover'],
  ])('counts %s as a part over the code', (_label, selector) => {
    expect(inOverlay(selector)).toBe(true);
  });
});
