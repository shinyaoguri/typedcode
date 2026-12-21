/**
 * SebOutsideNotice (#1054 / ADR-0064 の Decision 5) — Safe Exam Browser (SEB) で受ける指定の試験を、SEB の外で開いたときの
 * 常時の警告。
 *
 * 締め出さない (ADR-0008 の「止めない」原則): 能力は SEB の指定が無いときと同じで、SEB で受ける指定であることと、SEB の外で
 * 開いたことが記録に残ることだけを伝える。閉じるボタンは無く、ページにいる間は出たまま (フルスクリーンの警告と同じ常時の帯)。
 * 文はリンクを持たない (SEB を入手するページなどへ移る導線は出さない)。
 *
 * 状態契約: root に `data-banner="seb-outside"`。出ている = DOM にある。`data-dialog` にしないのは、出ていても
 * `openDialogs()` が空の前提を崩さないため (練習の規約通知と同じ)。
 */

import { escapeHtml } from '@typedcode/shared';
import { t } from '../../i18n/index.js';

export const SEB_OUTSIDE_NOTICE_ID = 'seb-outside-banner';

/** 警告を出して返す。既に出ていればそれを返す。差し込む先は既定で titlebar の直後 (無ければ #app の先頭) */
export function showSebOutsideNotice(): HTMLElement {
  const existing = document.getElementById(SEB_OUTSIDE_NOTICE_ID);
  if (existing) return existing;

  const banner = document.createElement('section');
  banner.id = SEB_OUTSIDE_NOTICE_ID;
  banner.className = 'seb-outside-banner';
  banner.dataset.banner = 'seb-outside';
  // 文言を名前にした region にしてランドマークの中に置く (画面共有のオプトアウトの帯と同じ。#738)
  banner.setAttribute('aria-labelledby', 'seb-outside-banner-text');
  // 言語を切り替えたら data-i18n で訳し直される
  banner.innerHTML = `
    <i class="fas fa-triangle-exclamation" aria-hidden="true"></i>
    <span class="seb-outside-banner-text" id="seb-outside-banner-text" data-i18n="exam.sebOutsideWarning">${escapeHtml(
      t('exam.sebOutsideWarning')
    )}</span>
  `;

  const titlebar = document.querySelector('#app > .titlebar');
  if (titlebar) titlebar.after(banner);
  else (document.getElementById('app') ?? document.body).prepend(banner);
  return banner;
}
