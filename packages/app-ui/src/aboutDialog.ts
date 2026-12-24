/**
 * About (バージョン情報) ダイアログの骨組み (#1339)。editor と検証 Web が使う。
 *
 * ロゴ・アプリの名前・版・作者・項目の表・GitHub へのリンクを並べ、閉じる経路 (閉じるボタン・外側のクリック・Escape) を
 * 1 つの冪等な close に集める。文言・項目の中身・リンク先は呼び出し側が渡す (翻訳もビルド情報もここでは読まない)。
 * 見た目は各アプリの `.modal-about` の CSS。
 */

import { attachDialogA11y } from './dialogA11y.js';

export interface AboutRow {
  label: string;
  /** 値。配列なら 1 つずつ改行して並べ、`href` があれば別のタブで開くリンクにする */
  value: string | readonly string[] | { text: string; href: string };
}

export interface AboutDialogContent {
  /** ダイアログの名前にもなる */
  appName: string;
  /** 名前の下に出す版 */
  version: string;
  author: { name: string; url: string };
  rows: readonly AboutRow[];
  repository: { label: string; url: string };
  /** 閉じるボタンの名前 */
  closeLabel: string;
}

export interface AboutDialogBehavior {
  /**
   * 開いている間だけ overlay に付けるクラス (検証 Web の `visible`)。渡さなければ、閉じるときに `hidden` を付ける (editor)。
   * どちらも各アプリの `.modal-overlay` の CSS がフェードに使う
   */
  openClassName?: string;
  /** 別のページへ移るだけの項目 (作者と GitHub) に `data-page-exit` を付ける (editor。SEB の中では CSS が隠す。#1054) */
  markPageExits?: boolean;
  /** 閉じた後に戻すフォーカス先 (`attachDialogA11y` の同名の引数) */
  returnFocusTo?: HTMLElement | null;
  /** false なら role を付けず、フォーカスも動かさず、Escape で閉じるだけにする (検証 Web。#1340 で外す)。既定は true */
  manageFocus?: boolean;
}

/** ISO 形式の日時を、`locale` の短い表記にする。空なら `-` */
export function formatAboutDate(isoDate: string, locale: string): string {
  if (!isoDate) return '-';
  try {
    return new Date(isoDate).toLocaleDateString(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return isoDate;
  }
}

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

function icon(className: string): HTMLElement {
  const el = element('i', className);
  el.setAttribute('aria-hidden', 'true');
  return el;
}

/** 新しいタブで開くリンク */
function externalLink(href: string, ...children: (Node | string)[]): HTMLAnchorElement {
  const link = element('a', '', ...children);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function valueNodes(value: AboutRow['value']): (Node | string)[] {
  if (typeof value === 'string') return [value];
  if ('href' in value) return [externalLink(value.href, value.text)];
  return value.flatMap((line, index) => (index === 0 ? [line] : [document.createElement('br'), line]));
}

/** ダイアログを開く。 */
export function openAboutDialog(content: AboutDialogContent, behavior: AboutDialogBehavior = {}): void {
  const { openClassName, markPageExits = false, returnFocusTo, manageFocus = true } = behavior;

  const closeBtn = element('button', 'modal-close-btn', icon('fas fa-times'));
  closeBtn.setAttribute('aria-label', content.closeLabel);

  const logo = element('img', 'about-logo');
  logo.src = '/icon-192.png';
  logo.alt = content.appName;
  const heading = element('h2', 'about-app-name', content.appName);
  const header = element(
    'div',
    'about-header',
    logo,
    element('div', 'about-title-section', heading, element('p', 'about-version', content.version))
  );

  const author = element(
    'div',
    'about-author',
    externalLink(content.author.url, icon('fab fa-github'), ` ${content.author.name}`)
  );
  const rows = content.rows.map(({ label, value }) =>
    element(
      'div',
      'about-info-row',
      element('span', 'about-info-label', label),
      element('span', 'about-info-value', ...valueNodes(value))
    )
  );
  const repository = externalLink(content.repository.url, icon('fab fa-github'), ` ${content.repository.label}`);
  repository.className = 'about-github-link';
  const links = element('div', 'about-links', repository);
  if (markPageExits) for (const el of [author, links]) el.dataset.pageExit = '';

  const dialog = element(
    'div',
    'modal-dialog modal-about',
    closeBtn,
    element('div', 'about-dialog-content', header, author, element('div', 'about-info-grid', ...rows), links)
  );
  const overlay = element('div', 'modal-overlay', dialog);
  if (openClassName) overlay.classList.add(openClassName);
  document.body.appendChild(overlay);

  // 閉じる (冪等: どの経路から何度呼ばれても片付けは 1 回)。document の keydown リスナーはここで解放する
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    keyboard.close();
    if (openClassName) overlay.classList.remove(openClassName);
    else overlay.classList.add('hidden');
    setTimeout(() => overlay.remove(), 200);
  };
  const keyboard = manageFocus
    ? attachDialogA11y(dialog, {
        labelledBy: heading,
        initialFocus: closeBtn,
        returnFocusTo,
        onRequestClose: close,
      })
    : closeOnEscapeOnly(close);

  closeBtn.addEventListener('click', close);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
}

/** フォーカスを扱わず、Escape だけを聞く */
function closeOnEscapeOnly(onEscape: () => void): { close(): void } {
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') onEscape();
  };
  document.addEventListener('keydown', onKeyDown);
  return { close: () => document.removeEventListener('keydown', onKeyDown) };
}
