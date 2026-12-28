/**
 * ModeBadge (#644 / #1548) — 試験のときだけ、titlebar に「試験」の札を出す。
 *
 * モードは配布物と教員のリンクが決め、学生は選ばない (ADR-0046)。練習・授業・課題の名前は、知っても次の操作が
 * 変わらないので出さない (#1548)。試験は、受験者と監督者が試験中であることを確かめられるように残す。
 * ボタンでもメニューでもなく、押しても何も起きない。見た目は `.feature-badge` (styles/components/_feature-accent.css) を使う。
 *
 * 状態契約: 試験では `.mode-badge[data-mode="exam"]`。ほかのモードでは要素そのものが無い (今のモードは `html[data-mode]` で読む)。
 */

import { escapeHtml } from '@typedcode/shared';
import { t } from '../../i18n/index.js';
import type { EditorMode } from '../../core/mode.js';

/** 試験なら札を作って `parent` (既定は titlebar の左端) に足し、その要素を返す。ほかのモードでは何も足さずに null を返す。 */
export function renderModeBadge(
  mode: EditorMode,
  parent: Element | null = document.querySelector('.titlebar-left')
): HTMLElement | null {
  if (mode !== 'exam') return null;
  const badge = document.createElement('span');
  badge.className = 'feature-badge mode-badge';
  badge.dataset.mode = mode;
  badge.innerHTML = `<i class="fas fa-lock" aria-hidden="true"></i><span class="mode-badge-label">${escapeHtml(
    t('feature.exam')
  )}</span>`;
  parent?.appendChild(badge);
  return badge;
}
