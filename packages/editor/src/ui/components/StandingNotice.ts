/**
 * StandingNotice - 試験の条件について、ページにいる間ずっと出しておく帯。
 *
 * - `seb-outside` (#1054 / ADR-0064 の Decision 5): Safe Exam Browser (SEB) で受ける指定の試験を、SEB の外で開いた
 * - `input-conditions-unknown` (#1322 / ADR-1017 の決定 4): 再開した試験の問題パッケージを読めず、入力条件を確かめられない
 * - `external-text-refused`・`external-text-inserted`・`save-failed` (#1326 / ADR-1027): 試験の途中で起きたこと。直ると消える
 *
 * どれも締め出さない (ADR-0008 の「止めない」原則)。文はリンクを持たない (別のページへ移る導線は出さない)。操作のボタンは
 * `ExamNotices` が足す。並びは `MESSAGE_KEYS` の順で、保存の失敗をいちばん上に出す。
 *
 * 状態契約: root に `data-banner="<名前>"`。出ている = DOM にある。`data-dialog` にしないのは、出ていても
 * `openDialogs()` が空の前提を崩さないため (練習の規約通知と同じ)。
 */

import { escapeHtml } from '@typedcode/shared';
import { t } from '../../i18n/index.js';

const MESSAGE_KEYS = {
  'save-failed': 'exam.consultation.saveFailed',
  'seb-outside': 'exam.sebOutsideWarning',
  'external-text-inserted': 'exam.consultation.externalTextInserted',
  'external-text-refused': 'exam.consultation.externalTextRefused',
  'input-conditions-unknown': 'exam.inputConditions.unknown',
} as const;

export type StandingNoticeName = keyof typeof MESSAGE_KEYS;

/** 帯を出して返す。既に出ていればそれを返す。差し込む先は #app の先頭 (beta の印があればその直後) で、帯どうしは種類の順に並ぶ */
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

  const names = Object.keys(MESSAGE_KEYS);
  const above = names
    .slice(0, names.indexOf(name))
    .map((other) => document.getElementById(`${other}-banner`))
    .filter((other) => other !== null)
    .at(-1);
  const anchor = above ?? document.querySelector('#app > .beta-notice');
  if (anchor) anchor.after(banner);
  else (document.getElementById('app') ?? document.body).prepend(banner);
  return banner;
}

export function hideStandingNotice(name: StandingNoticeName): void {
  document.getElementById(`${name}-banner`)?.remove();
}

/** 帯の文 */
export function noticeText(banner: HTMLElement): string {
  return document.getElementById(`${banner.id}-text`)?.textContent ?? '';
}
