/** 状況ページ (#1506) の描画の部品。`view.ts` と `gapView.ts` が使う */

import { APP_NAMES } from './model.js';
import type { AppLink } from './revisions.js';

export const REPOSITORY_URL = 'https://github.com/shinyaoguri/typedcode';
const SHORT_COMMIT = 7;

/** 要素を作る。文字列の子は、テキストとして入る (外から来た文字列をマークアップにしない) */
export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  el.append(...children);
  return el;
}

export function required(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`status page: #${id} is missing from status/index.html`);
  return el;
}

export function externalLink(href: string, text: string): HTMLAnchorElement {
  const link = element('a', '', text);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

/** 動いているアプリを開くリンクの並び。`where` は、読み上げで行き先を区別する名前 (「ベータ版」など) */
export function appLinks(links: readonly AppLink[], where: string, linkClass: string): HTMLElement {
  return element(
    'span',
    'status-app-links',
    ...links.map(({ app, url }) => {
      const link = externalLink(url, APP_NAMES[app]);
      link.className = linkClass;
      link.dataset.app = app;
      link.setAttribute('aria-label', `${where}の${APP_NAMES[app]}を開く`);
      return link;
    })
  );
}

/** コミットのリンク (短縮形) */
export function commitLink(commit: string): HTMLAnchorElement {
  const link = externalLink(`${REPOSITORY_URL}/commit/${commit}`, commit.slice(0, SHORT_COMMIT));
  link.classList.add('status-commit');
  return link;
}

export const formatCount = (count: number): string => count.toLocaleString('ja-JP');
