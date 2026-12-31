/**
 * ファイル名で開く (Ctrl/Cmd+P。#1512 / #1636)。画面の上に、入力欄と候補の一覧を出す。動きは VS Code の Quick Open に合わせる。
 * 入口はタイトルバーの中央の欄 (`.command-center`)。3 つのアプリが使い、何を候補に出すかと、どう開くかはアプリが持つ。
 *
 * - 何も打っていなければ、最近開いた順に出す。今のファイルは後ろに回すので、開いてすぐ Enter で 1 つ前のファイルに戻れる
 * - 上下の矢印で選び (端で反対側へ回る)、Enter で開く。Escape・外を押す・別の所へ移ると閉じる。出ている間に同じキーを押すと次へ移る
 * - フォーカスは入力欄に置いたままにし、選んでいる候補は `aria-activedescendant` で示す
 * - 状態契約: `#quick-open` の `hidden`、候補 `[data-quick-path]` (選んでいるものは `aria-selected="true"`)、
 *   候補の数 `data-count`
 */

import { type FileChoice, filterFiles, splitPath } from './fileFilter.js';

export { type FileChoice, RecentFiles } from './fileFilter.js';

/** 一度に出す候補の数 */
const MAX_SHOWN = 100;

export interface QuickOpenHost<C extends FileChoice> {
  readonly labels: {
    /** 欄と一覧の名前 (「ファイル名で開く」) */
    readonly label: string;
    readonly placeholder: string;
    /** 合うものが無いとき */
    readonly empty: string;
  };
  /** 開けるファイル (先に出したい順) */
  choices(): readonly C[];
  open(choice: C): void;
}

const IS_MAC = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '');

export class QuickOpen<C extends FileChoice = FileChoice> {
  readonly element: HTMLElement;
  private readonly input = el('input', 'text-input');
  private readonly list = el('div', 'quick-open-list');
  private readonly empty = el('p', 'quick-open-empty');
  private choices: readonly C[] = [];
  private shown: readonly C[] = [];
  private selected = 0;
  /** 閉じたときに戻す所 */
  private returnTo: HTMLElement | null = null;

  constructor(private readonly host: QuickOpenHost<C>) {
    const root = el('div', 'quick-open');
    root.id = 'quick-open';
    root.hidden = true;
    const { input, list, empty } = this;
    const { labels } = host;
    input.type = 'text';
    input.placeholder = labels.placeholder;
    input.autocomplete = 'off';
    input.spellcheck = false;
    list.id = 'quick-open-list';
    list.setAttribute('role', 'listbox');
    for (const element of [input, list]) element.setAttribute('aria-label', labels.label);
    for (const [name, value] of Object.entries({
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-autocomplete': 'list',
      'aria-controls': list.id,
    })) {
      input.setAttribute(name, value);
    }
    empty.textContent = labels.empty;
    empty.setAttribute('role', 'status');
    root.append(input, list, empty);
    this.element = root;

    input.addEventListener('input', () => this.filter());
    input.addEventListener('keydown', (e) => this.onKeydown(e));
    input.addEventListener('blur', () => {
      if (document.hasFocus()) this.close(false);
    });
    // 押しても入力欄からフォーカスを外さない (外れると、click の前に閉じる)
    list.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => {
      const row = (e.target as Element).closest('[data-quick-path]');
      if (row) this.accept([...list.children].indexOf(row));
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

  private accept(index: number): void {
    const choice = this.shown[index];
    if (!choice) return;
    this.close(false);
    this.host.open(choice);
  }

  private filter(): void {
    this.shown = filterFiles(this.choices, this.input.value).slice(0, MAX_SHOWN);
    this.list.replaceChildren(
      ...this.shown.map(({ path, title }, index) => {
        const row = el('div', 'quick-open-row');
        row.id = `quick-open-${index}`;
        row.setAttribute('role', 'option');
        row.dataset.quickPath = path;
        row.title = path;
        const { folder, name } = splitPath(path);
        const detail = [title, folder].filter(Boolean).join(' — ');
        row.append(el('span', 'quick-open-name', name), ' ', el('span', 'quick-open-detail', detail));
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
      Enter: () => this.accept(this.selected),
    };
    const action = actions[e.key];
    if (!action) return;
    e.preventDefault();
    action();
  }
}

/**
 * タイトルバーの欄 `button` と Ctrl/Cmd+P で `quickOpen` を出す (editor と検証 Web。作問画面はキーの割り当ての表を自分で持つ)。
 *
 * 一覧は欄の隣 (タイトルバーの中) に置く。画面の領域 (ランドマーク) の外に出さないため。
 * ブラウザの印刷は、一覧を出せないときも出さない。Monaco より先に受けるため capture で読む。`isReady` は、一覧を出してよいか
 */
export function wireQuickOpen<C extends FileChoice>(
  quickOpen: QuickOpen<C>,
  button: HTMLElement,
  label: string,
  isReady: () => boolean = () => true
): void {
  button.after(quickOpen.element);
  button.title = `${label} (${IS_MAC ? '⌘P' : 'Ctrl+P'})`;
  button.setAttribute('aria-keyshortcuts', IS_MAC ? 'Meta+P' : 'Control+P');
  button.addEventListener('click', () => quickOpen.show());
  document.addEventListener(
    'keydown',
    (e) => {
      if (!isQuickOpenKey(e)) return;
      e.preventDefault();
      if (isReady() && !hasOpenDialog()) quickOpen.show();
    },
    true
  );
}

/** Mac の Ctrl+P は、文字の入力欄でカーソルを上へ動かすキーなので奪わない */
export function isQuickOpenKey(e: KeyboardEvent, isMac = IS_MAC): boolean {
  if (e.altKey || e.shiftKey || e.isComposing || e.key.toLowerCase() !== 'p') return false;
  return isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

function hasOpenDialog(): boolean {
  return [...document.querySelectorAll('[aria-modal="true"]')].some((dialog) => dialog.getClientRects().length > 0);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
