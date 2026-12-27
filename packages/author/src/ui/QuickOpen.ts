/**
 * ファイル名で開く (Ctrl/Cmd+P。#1512)。画面の上に、入力欄と候補の一覧を出す。動きは VS Code の Quick Open に合わせる。
 *
 * - 何も打っていなければ、最近開いた順に出す。今のファイルは後ろに回すので、開いてすぐ Enter で 1 つ前のファイルに戻れる
 * - 上下の矢印で選び (端で反対側へ回る)、Enter で開く。Escape・外を押す・別の所へ移ると閉じる。出ている間に同じキーを押すと次へ移る
 * - フォーカスは入力欄に置いたままにし、選んでいる候補は `aria-activedescendant` で示す
 * - 状態契約: `#author-quick-open` の `hidden`、候補 `[data-quick-path]` (選んでいるものは `aria-selected="true"`)、
 *   候補の数 `data-count`
 */

import { t } from '../i18n/index.js';
import { parentPath, workspaceBasename } from '../workspace/paths.js';
import { el } from './dom.js';
import { type FileChoice, filterFiles } from './fileFilter.js';

/** 一度に出す候補の数 */
const MAX_SHOWN = 100;

export interface QuickOpenHost {
  /** 開けるファイル (先に出したい順) */
  choices(): readonly FileChoice[];
  open(path: string): void;
}

export class QuickOpen {
  readonly element: HTMLElement;
  private readonly input = el('input', 'author-input');
  private readonly list = el('div', 'author-quick-list');
  private readonly empty = el('p', 'author-quick-empty', t('author.quickOpen.empty'));
  private choices: readonly FileChoice[] = [];
  private shown: readonly FileChoice[] = [];
  private selected = 0;
  /** 閉じたときに戻す所 */
  private returnTo: HTMLElement | null = null;

  constructor(private readonly host: QuickOpenHost) {
    const root = el('div', 'author-quick-open');
    root.id = 'author-quick-open';
    root.hidden = true;
    const { input, list } = this;
    input.type = 'text';
    input.placeholder = t('author.quickOpen.placeholder');
    input.autocomplete = 'off';
    input.spellcheck = false;
    list.id = 'author-quick-list';
    list.setAttribute('role', 'listbox');
    for (const element of [input, list]) element.setAttribute('aria-label', t('author.quickOpen.label'));
    for (const [name, value] of Object.entries({
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-autocomplete': 'list',
      'aria-controls': list.id,
    })) {
      input.setAttribute(name, value);
    }
    this.empty.setAttribute('role', 'status');
    root.append(input, list, this.empty);
    this.element = root;

    input.addEventListener('input', () => this.filter());
    input.addEventListener('keydown', (e) => this.onKeydown(e));
    input.addEventListener('blur', () => {
      if (document.hasFocus()) this.close(false);
    });
    // 押しても入力欄からフォーカスを外さない (外れると、click の前に閉じる)
    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => {
      const path = (e.target as Element).closest<HTMLElement>('[data-quick-path]')?.dataset.quickPath;
      if (path !== undefined) this.accept(path);
    });
  }

  /** 出す。もう出ていれば、次の候補へ移る */
  show(): void {
    if (!this.element.hidden) {
      this.select(this.selected + 1);
      return;
    }
    this.returnTo = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.choices = this.host.choices();
    this.element.hidden = false;
    this.input.value = '';
    this.filter();
    this.input.focus();
  }

  private close(restoreFocus: boolean): void {
    if (this.element.hidden) return;
    this.element.hidden = true;
    if (restoreFocus) this.returnTo?.focus();
    this.returnTo = null;
  }

  private accept(path: string): void {
    this.close(false);
    this.host.open(path);
  }

  private filter(): void {
    this.shown = filterFiles(this.choices, this.input.value).slice(0, MAX_SHOWN);
    this.list.replaceChildren(
      ...this.shown.map(({ path, title }, index) => {
        const row = el('div', 'author-quick-row');
        row.id = `author-quick-${index}`;
        row.setAttribute('role', 'option');
        row.dataset.quickPath = path;
        row.title = path;
        const detail = [title, parentPath(path)].filter(Boolean).join(' — ');
        row.append(
          el('span', 'author-quick-name', workspaceBasename(path)),
          ' ',
          el('span', 'author-quick-detail', detail)
        );
        return row;
      })
    );
    this.element.dataset.count = String(this.shown.length);
    this.list.hidden = this.shown.length === 0;
    this.empty.hidden = this.shown.length > 0;
    this.select(0);
  }

  private select(index: number): void {
    const count = this.shown.length;
    this.selected = count === 0 ? 0 : (index + count) % count;
    for (const [i, row] of [...this.list.children].entries())
      row.setAttribute('aria-selected', String(i === this.selected));
    const current = this.list.children[this.selected];
    if (current) this.input.setAttribute('aria-activedescendant', current.id);
    else this.input.removeAttribute('aria-activedescendant');
    current?.scrollIntoView?.({ block: 'nearest' });
  }

  private onKeydown(e: KeyboardEvent): void {
    if (e.isComposing) return;
    const actions: Record<string, () => void> = {
      ArrowDown: () => this.select(this.selected + 1),
      ArrowUp: () => this.select(this.selected - 1),
      Escape: () => this.close(true),
      Enter: () => {
        const choice = this.shown[this.selected];
        if (choice) this.accept(choice.path);
      },
    };
    const action = actions[e.key];
    if (!action) return;
    e.preventDefault();
    action();
  }
}
