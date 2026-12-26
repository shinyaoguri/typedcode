/**
 * StandingNotice - 試験の条件について、ページにいる間ずっと出しておく帯。
 *
 * - `seb-outside` (#1054 / ADR-0064 の Decision 5): Safe Exam Browser (SEB) で受ける指定の試験を、SEB の外で開いた
 * - `input-conditions-unknown` (#1322 / ADR-1017 の決定 4): 再開した試験の問題パッケージを読めず、入力条件を確かめられない
 *
 * どちらも締め出さない (ADR-0008 の「止めない」原則)。閉じるボタンは無く、文はリンクを持たない (別のページへ移る導線は
 * 出さない)。
 *
 * 状態契約: root に `data-banner="<名前>"`。出ている = DOM にある。`data-dialog` にしないのは、出ていても
 * `openDialogs()` が空の前提を崩さないため (練習の規約通知と同じ)。
 */

import { escapeHtml } from '@typedcode/shared';
import { t } from '../../i18n/index.js';

const MESSAGE_KEYS = {
  'seb-outside': 'exam.sebOutsideWarning',
  'input-conditions-unknown': 'exam.inputConditions.unknown',
} as const;

export type StandingNoticeName = keyof typeof MESSAGE_KEYS;

/** 帯を出して返す。既に出ていればそれを返す。差し込む先は titlebar の直後 (無ければ #app の先頭) */
export function showStandingNotice(name: StandingNoticeName): HTMLElement {
  const id = `${name}-banner`;
  const existing = document.getElementById(id);
  if (existing) return existing;

  const banner = document.createElement('section');
  banner.id = id;
  banner.className = 'standing-notice';
  banner.dataset.banner = name;
  // 文言を名前にした region にしてランドマークの中に置く (画面共有のオプトアウトの帯と同じ。#738)
  banner.setAttribute('aria-labelledby', `${id}-text`);
  // 言語を切り替えたら data-i18n で訳し直される
  banner.innerHTML = `
    <i class="fas fa-triangle-exclamation" aria-hidden="true"></i>
    <span id="${id}-text" data-i18n="${MESSAGE_KEYS[name]}">${escapeHtml(t(MESSAGE_KEYS[name]))}</span>
  `;

  const titlebar = document.querySelector('#app > .titlebar');
  if (titlebar) titlebar.after(banner);
  else (document.getElementById('app') ?? document.body).prepend(banner);
  return banner;
}
