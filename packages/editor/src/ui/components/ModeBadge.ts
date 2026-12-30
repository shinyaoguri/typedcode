/**
 * ModeBadge (#644 / #1548 / #1554) — 試験のときだけ、下のバーの左端のアプリの名前を「TypedCode 試験」に変える。
 *
 * モードは配布物と教員のリンクが決め、学生は選ばない (ADR-0046)。練習・授業・課題の名前は、知っても次の操作が
 * 変わらないので出さない (#1548)。試験は、受験者と監督者が試験中であることを確かめられるように残す。
 * SEB を指定した試験を SEB の中で開いたときは「TypedCode 試験 (SEB)」にする (#1625)。色だけでは見分けられない人のためで、
 * SEB で正しく受けたことの保証ではない (`isInsideSafeExamBrowser` は偽装できる)。
 * ボタンでもメニューでもなく、押しても何も起きない。見た目は `.mode-badge` (styles/components/_exam-accent.css)。
 *
 * 状態契約: 試験では `.mode-badge[data-mode="exam"]`。ほかのモードでは要素そのものが無い (今のモードは `html[data-mode]` で読む)。
 */

import { t } from '../../i18n/index.js';
import type { EditorMode, SebMode } from '../../core/mode.js';

/** 試験なら `item` (既定は下のバーの左端の、アプリの名前) を試験の表示に変えて返す。ほかのモードでは何も変えずに null を返す。 */
export function renderModeBadge(
  mode: EditorMode,
  sebMode: SebMode,
  item: HTMLElement | null = document.querySelector<HTMLElement>('.statusbar .status-remote')
): HTMLElement | null {
  if (mode !== 'exam' || !item) return null;
  item.classList.add('mode-badge');
  item.dataset.mode = mode;
  const icon = document.createElement('i');
  icon.className = 'codicon codicon-lock';
  icon.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'mode-badge-label';
  label.textContent = `TypedCode ${t('feature.exam')}${sebMode === 'inside' ? ' (SEB)' : ''}`;
  item.replaceChildren(icon, label);
  return item;
}
