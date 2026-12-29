/** 状況ページ (#1506) の描画の部品。`view.ts` と `timelineView.ts` が使う */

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
export function appLinks(tag: 'div' | 'span', links: readonly AppLink[], where: string): HTMLElement {
  return element(
    tag,
    'status-app-links',
    ...links.map(({ app, url }) => {
      const link = externalLink(url, app);
      link.dataset.app = app;
      link.setAttribute('aria-label', `${where}の ${app} を開く`);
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

/** 印とコミットのリンク。印だけでは読み上げで意味が分からないので、名前を付ける。印の無いコミットでは `label` は null */
export function commitLine(tag: 'div' | 'span', label: string | null, commit: string): HTMLElement {
  const link = commitLink(commit);
  if (label === null) return element(tag, 'status-commit-line', link);
  const mark = element('span', 'status-mark', label);
  mark.title = `コミットの印 ${label}`;
  return element(tag, 'status-commit-line', mark, link);
}
