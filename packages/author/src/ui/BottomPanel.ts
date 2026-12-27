/**
 * 作問画面の下のパネル (#799 / #1444): 「指摘」「ターミナル」「テスト結果」のタブと、閉じるボタン。中身は呼び出し側が渡す。
 *
 * - 状態契約: `#author-bottom` の `hidden` と `data-bottom-view` (`issues` / `terminal` / `verify`。最後に出したもの。始めは
 *   `issues` で、閉じても値は残す)。タブは `data-action` = `bottom-issues` / `bottom-terminal` / `bottom-verify` (`aria-selected`)、閉じるは
 *   `close-bottom`。「指摘」のタブは件数を `data-count` に持つ
 * - タブは WAI-ARIA の tablist: Tab で止まるのは選ばれたタブだけで、左右の矢印・Home・End で移ると、その中身に切り替わる
 */

import { t } from '../i18n/index.js';
import { el, iconButton } from './dom.js';
import { tabIndexAfterKey } from './tabKeys.js';

export type BottomView = 'issues' | 'terminal' | 'verify';

const TABS: readonly { view: BottomView; icon: string; label: string }[] = [
  { view: 'issues', icon: 'codicon codicon-warning', label: 'author.findings.tab' },
  { view: 'terminal', icon: 'codicon codicon-terminal', label: 'author.run.terminal' },
  { view: 'verify', icon: 'codicon codicon-beaker', label: 'author.verify.tab' },
];

export class BottomPanel {
  readonly element: HTMLElement;
  private readonly tabs = new Map<BottomView, HTMLButtonElement>();
  private readonly count = el('span', 'author-badge');

  constructor(
    private readonly panels: Readonly<Record<BottomView, HTMLElement>>,
    private readonly onShow: (view: BottomView | null) => void
  ) {
    const root = el('div', 'author-bottom');
    root.id = 'author-bottom';
    root.hidden = true;
    const head = el('div', 'author-bottom-tabs');
    const tablist = el('div', 'author-bottom-tablist');
    tablist.setAttribute('role', 'tablist');
    tablist.setAttribute('aria-label', t('author.findings.panels'));
    for (const { view, icon, label } of TABS) {
      const tab = el('button', 'author-bottom-tab');
      tab.type = 'button';
      tab.id = `author-bottom-tab-${view}`;
      tab.setAttribute('role', 'tab');
      tab.dataset.action = `bottom-${view}`;
      const panel = panels[view];
      tab.setAttribute('aria-controls', panel.id);
      panel.setAttribute('role', 'tabpanel');
      if (!panel.hasAttribute('aria-labelledby')) panel.setAttribute('aria-labelledby', tab.id);
      const glyph = el('i', icon);
      glyph.setAttribute('aria-hidden', 'true');
      tab.append(glyph, ' ', el('span', 'author-bottom-tab-label', t(label)));
      if (view === 'issues') tab.append(' ', this.count);
      tab.addEventListener('click', () => this.show(view));
      this.tabs.set(view, tab);
      tablist.append(tab);
    }
    tablist.addEventListener('keydown', (e) => this.onKeyDown(e));
    const close = iconButton('close-bottom', t('common.close'), 'codicon codicon-close', 'toggle-panel');
    close.id = 'author-bottom-close';
    close.classList.add('author-bottom-close');
    close.addEventListener('click', () => this.show(null));
    head.append(tablist, close);
    root.append(head, ...TABS.map(({ view }) => panels[view]));
    this.element = root;
    // 始めは「指摘」。ターミナルは、実行するまで中身が無い
    root.dataset.bottomView = 'issues';
    this.select('issues');
    this.setIssueCount(0);
  }

  /** 今出しているもの。閉じていれば null */
  get view(): BottomView | null {
    return this.element.hidden ? null : (this.element.dataset.bottomView as BottomView);
  }

  /** 出すものを切り替える。null で閉じる (最後に出したものは覚えておく) */
  show(view: BottomView | null): void {
    this.element.hidden = view === null;
    if (view !== null) {
      this.element.dataset.bottomView = view;
      this.select(view);
    }
    this.onShow(view);
  }

  /** 閉じる。閉じていれば、最後に出したものを出す (Ctrl/Cmd+J) */
  toggle(): void {
    this.show(this.element.hidden ? (this.element.dataset.bottomView as BottomView) : null);
  }

  setIssueCount(count: number): void {
    this.tabs.get('issues')!.dataset.count = String(count);
    this.count.textContent = String(count);
    this.count.hidden = count === 0;
  }

  private select(selected: BottomView): void {
    for (const [view, tab] of this.tabs) {
      const isSelected = view === selected;
      tab.setAttribute('aria-selected', String(isSelected));
      tab.tabIndex = isSelected ? 0 : -1;
      this.panels[view].hidden = !isSelected;
    }
  }

  private onKeyDown(e: KeyboardEvent): void {
    const index = TABS.findIndex(({ view }) => this.tabs.get(view) === e.target);
    const next = tabIndexAfterKey(e, index, TABS.length);
    if (next === undefined) return;
    e.preventDefault();
    const { view } = TABS[next]!;
    this.show(view);
    this.tabs.get(view)!.focus();
  }
}
