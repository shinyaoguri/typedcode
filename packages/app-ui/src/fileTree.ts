/**
 * ファイルの一覧 (ツリー) の部品 (#1394)。editor のエクスプローラーと、`/author` の「解答例の確認」(#1444) が使う。
 *
 * 項目は呼び出し側が `render` で渡し、ここはフォルダの開閉とフォーカスだけを持つ (アプリの状態や翻訳を import しない)。
 * 名前は利用者やプログラムが決めた文字列なので、`textContent` と属性の API だけで入れ、HTML として組み立てない。
 *
 * - a11y: `role="tree"` の中に、行を平らに並べる (`aria-level` / `aria-setsize` / `aria-posinset` で階層を示す)。
 *   Tab で止まるのは 1 行だけ (roving tabindex)
 * - キー: 上下・Home・End で移動、右でフォルダを開くか最初の子へ、左で閉じるか親へ、Enter と Space でクリックと同じ。
 *   修飾キーの付いた打鍵は扱わない (Ctrl+Enter の実行などを奪わない)
 * - 文字を打つと、続く行のうち、その文字で始まる名前の行へ移る (#1509)
 * - 子を持ち、それ自身も開ける項目 (`opens`。VS Code の「入れ子のファイル」) は、クリックと Enter で開き、開閉は左の印と
 *   左右の矢印で行う (#1509)
 * - `multiple` を渡すと、複数の行を選べる (#1578。VS Code と同じ): Ctrl/Cmd+クリックで 1 行ずつ、Shift+クリックと Shift+上下で
 *   範囲、修飾キーの無いクリックと Escape で解く。選んだ行は `aria-selected` で示し、選んでいない間は `selected` の項目を示す
 * - 行の操作ボタン (`actions`) は、フォーカスのある行のものだけが Tab で届く
 * - 描き直しても、変わらない行の要素は使い回す (押している途中・ドラッグの途中で行が入れ替わらないように)。一覧の中にあったフォーカスは同じ項目 (ボタンにあれば同じボタン) へ戻す。項目が消えていれば、同じ位置の項目へ移す
 */

import { sharedIcon } from './icons.js';

/** 画像か、アイコンのクラス (アプリが読むアイコンの組のもの) */
export type FileTreeIcon = { src: string } | { className: string };

/** 行の右端に出すボタン */
export interface FileTreeAction {
  /** `onAction` に渡し、ボタンの `data-action` にも付ける */
  id: string;
  /** ボタンの名前 (支援技術向けと title) */
  label: string;
  /** アイコンのクラス */
  icon: string;
  /** ボタンに付ける `data-*` */
  dataset?: Readonly<Record<string, string>>;
}

export interface FileTreeNode {
  /** 一覧の中で一意な id。描き直しの前後で同じ項目を見分ける */
  id: string;
  label: string;
  /** 名前の右に薄く出す説明 (大きさなど) */
  description?: string;
  icon: FileTreeIcon;
  title?: string;
  /** いま開いている項目。フォルダには使わない */
  selected?: boolean;
  /** 行の要素に付ける `data-*` (状態契約) */
  dataset?: Readonly<Record<string, string>>;
  actions?: readonly FileTreeAction[];
  /** 子の項目。空でも、あればフォルダとして扱う */
  children?: readonly FileTreeNode[];
  /** 名前の中で強調する所 (検索で一致した文字。#1512) */
  highlight?: readonly [start: number, end: number];
  /** 子を持つが、それ自身もファイルとして開ける */
  opens?: boolean;
  draggable?: boolean;
  /** 利用者が開閉するまで、フォルダを閉じておく (#1444)。開閉した後は利用者の選んだ状態を保つ */
  startsCollapsed?: boolean;
}

export interface FileTreeOptions {
  /** 一覧にする要素 (`role="tree"` を付ける) */
  container: HTMLElement;
  /** 一覧の名前 (支援技術向け) */
  label: string;
  /** ファイルの項目が選ばれた */
  onSelect: (id: string) => void;
  /** 行のボタンが押された */
  onAction?: (id: string, action: string) => void;
  /** 複数の行を選べるようにする。選んだ行は `selectionAt` で読む */
  multiple?: boolean;
}

/** 画面に出ている 1 行 */
interface Row {
  node: FileTreeNode;
  parentId: string | null;
  element: HTMLElement;
  /** 要素を作ったときの中身 (同じなら使い回す) */
  key: string;
}

/** 続けて打った文字を 1 つの語とみなす間隔 */
const TYPE_AHEAD_MS = 800;

export class FileTree {
  private nodes: readonly FileTreeNode[] = [];
  /** 画面に出ている行 (上から順。閉じたフォルダの中は入らない) */
  private rows: Row[] = [];
  /** 利用者が開閉したフォルダの状態 (id → 開いているか) */
  private readonly toggled = new Map<string, boolean>();
  /** Tab で止まる行 */
  private currentId: string | null = null;
  private typed = { text: '', at: 0 };
  /** 利用者が選んだ行 (`multiple` のときだけ)。見えなくなった行は外す */
  private picked = new Set<string>();
  /** 範囲で選ぶときの始まりの行 */
  private anchorId: string | null = null;

  constructor(private readonly options: FileTreeOptions) {
    const { container, label } = options;
    container.setAttribute('role', 'tree');
    container.setAttribute('aria-label', label);
    if (options.multiple) container.setAttribute('aria-multiselectable', 'true');
    container.classList.add('file-tree');
    container.addEventListener('click', (e) => {
      const row = this.rowOf(e.target);
      if (!row) return;
      const action = actionOf(e.target);
      if (action) this.options.onAction?.(row.node.id, action);
      else if (e.target instanceof Element && e.target.closest('.file-tree-chevron')) this.toggle(row.node);
      else if (options.multiple && e.shiftKey) this.pickRange(row);
      else if (options.multiple && (e.ctrlKey || e.metaKey)) this.pickOne(row);
      else this.activate(row);
    });
    container.addEventListener('focusin', (e) => {
      const row = this.rowOf(e.target);
      if (row) this.setCurrent(row);
    });
    container.addEventListener('keydown', (e) => this.onKeyDown(e));
  }

  render(nodes: readonly FileTreeNode[]): void {
    // 同じ中身なら要素を作り直さない (開いているダイアログが、起点のボタンへフォーカスを戻せるように)
    if (JSON.stringify(nodes) === JSON.stringify(this.nodes)) return;
    const opened = selectedId(nodes);
    if (opened !== selectedId(this.nodes)) this.unpick(opened);
    this.nodes = nodes;
    this.redraw();
  }

  /** この行への操作が効く行 (上から順)。選んだ行の 1 つなら選んだ行のすべて、そうでなければこの行だけ */
  selectionAt(id: string): string[] {
    if (!this.picked.has(id)) return [id];
    return this.rows.flatMap(({ node }) => (this.picked.has(node.id) ? [node.id] : []));
  }

  /** いまの行 (最後にフォーカスのあった行か、選択中の項目) の id */
  get current(): string | null {
    return this.currentId;
  }

  /** この要素を含む行の id */
  idAt(target: EventTarget | null): string | null {
    return this.rowOf(target)?.node.id ?? null;
  }

  /** 画面に出ている行の要素。無い・閉じたフォルダの中なら undefined */
  rowElement(id: string): HTMLElement | undefined {
    return this.rows.find(({ node }) => node.id === id)?.element;
  }

  /** 閉じたフォルダの中にあれば開いて、見える所に出す */
  reveal(id: string): void {
    const closed = pathTo(this.nodes, id)
      ?.slice(0, -1)
      .filter((node) => !this.isExpanded(node));
    if (!closed) return;
    for (const node of closed) this.toggled.set(node.id, true);
    if (closed.length > 0) this.redraw();
    this.rowElement(id)?.scrollIntoView?.({ block: 'nearest' });
  }

  focus(id: string): void {
    this.reveal(id);
    this.rowElement(id)?.focus();
  }

  setExpanded(id: string, expanded: boolean): void {
    this.toggled.set(id, expanded);
    this.redraw();
  }

  /** すべてのフォルダを閉じる */
  collapseAll(): void {
    const close = (nodes: readonly FileTreeNode[]): void => {
      for (const { id, children } of nodes) {
        if (!children) continue;
        this.toggled.set(id, false);
        close(children);
      }
    };
    close(this.nodes);
    this.redraw();
  }

  private redraw(): void {
    const { container } = this.options;
    const hadFocus = container.contains(document.activeElement);
    const focusedAction = hadFocus ? actionOf(document.activeElement) : null;
    const previousIndex = this.rows.findIndex(({ node }) => node.id === this.currentId);

    const previous = new Map(this.rows.map((row) => [row.node.id, row]));
    this.rows = [];
    this.collect(this.nodes, 1, null, previous);
    container.replaceChildren(...this.rows.map(({ element }) => element));
    if (this.options.multiple) this.paintSelection();

    const same = this.rows.find(({ node }) => node.id === this.currentId);
    const selected = this.rows.find(({ node }) => node.selected);
    const nearest = this.rows[Math.min(Math.max(previousIndex, 0), this.rows.length - 1)];
    // 一覧を操作している間は位置を保ち、そうでなければ、次に Tab で入ったときに選択中の項目から始める
    const next = hadFocus ? (same ?? nearest) : (selected ?? same ?? nearest);
    this.currentId = null;
    if (!next) return;
    this.setCurrent(next);
    if (hadFocus) (buttonsOf(next).find(({ dataset }) => dataset.action === focusedAction) ?? next.element).focus();
  }

  private collect(
    nodes: readonly FileTreeNode[],
    level: number,
    parentId: string | null,
    previous: ReadonlyMap<string, Row>
  ): void {
    nodes.forEach((node, index) => {
      const { children, ...own } = node;
      const key = JSON.stringify([own, level, children && this.isExpanded(node)]);
      const kept = previous.get(node.id);
      const element = kept?.key === key ? kept.element : this.createRow(node, level);
      element.setAttribute('aria-setsize', String(nodes.length));
      element.setAttribute('aria-posinset', String(index + 1));
      this.rows.push({ node, parentId, element, key });
      if (node.children && this.isExpanded(node)) this.collect(node.children, level + 1, node.id, previous);
    });
  }

  private createRow(node: FileTreeNode, level: number): HTMLElement {
    const row = document.createElement('div');
    row.className = 'file-tree-row';
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', String(level));
    row.style.setProperty('--file-tree-level', String(level));
    row.tabIndex = -1;
    if (node.title !== undefined) row.title = node.title;
    Object.assign(row.dataset, node.dataset);

    if (node.children) {
      const expanded = this.isExpanded(node);
      row.setAttribute('aria-expanded', String(expanded));
      const chevron = document.createElement('i');
      chevron.className = `${sharedIcon(expanded ? 'expanded' : 'collapsed')} file-tree-chevron`;
      chevron.setAttribute('aria-hidden', 'true');
      row.append(chevron);
    }
    if (!node.children || node.opens) row.setAttribute('aria-selected', String(node.selected ?? false));
    if (node.draggable) row.draggable = true;

    const label = document.createElement('span');
    label.className = 'file-tree-label';
    if (node.highlight) {
      const [start, end] = node.highlight;
      const mark = document.createElement('mark');
      mark.textContent = node.label.slice(start, end);
      label.append(node.label.slice(0, start), mark, node.label.slice(end));
    } else {
      label.textContent = node.label;
    }
    row.append(createIcon(node.icon), label);
    if (node.description !== undefined) {
      const description = document.createElement('span');
      description.className = 'file-tree-description';
      description.textContent = node.description;
      // 空白を挟み、読み上げる名前 (aria-label) と画面の文字を同じ並びにする
      row.append(' ', description);
    }
    if (node.actions?.length) {
      // 行の名前に、中のボタンの名前を混ぜない
      row.setAttribute('aria-label', [node.label, node.description].filter(Boolean).join(' '));
      row.append(...node.actions.map(createActionButton));
    }
    return row;
  }

  private rowOf(target: EventTarget | null): Row | null {
    const element = target instanceof Element ? target.closest('.file-tree-row') : null;
    return this.rows.find((row) => row.element === element) ?? null;
  }

  private setCurrent(row: Row): void {
    for (const other of this.rows) {
      const tabIndex = other === row ? 0 : -1;
      for (const element of [other.element, ...buttonsOf(other)]) element.tabIndex = tabIndex;
    }
    this.currentId = row.node.id;
  }

  /** 1 行を足す・外す。まだ選んでいなければ、直前に押した行か開いている項目から始める */
  private pickOne({ node: { id } }: Row): void {
    if (this.picked.size === 0) {
      const from = this.anchorId ?? selectedId(this.nodes);
      if (from !== null && from !== id && this.rowElement(from)) this.picked.add(from);
    }
    if (!this.picked.delete(id)) this.picked.add(id);
    this.anchorId = id;
    this.paintSelection();
  }

  /** 始まりの行からこの行までを選ぶ */
  private pickRange(row: Row): void {
    const to = this.rows.indexOf(row);
    let from = this.rows.findIndex(({ node }) => node.id === (this.anchorId ?? selectedId(this.nodes)));
    if (from === -1) from = to;
    this.anchorId = this.rows[from]!.node.id;
    this.picked = new Set(this.rows.slice(Math.min(from, to), Math.max(from, to) + 1).map(({ node }) => node.id));
    this.paintSelection();
  }

  private unpick(anchor: string | null): void {
    this.picked.clear();
    this.anchorId = anchor;
    if (this.options.multiple) this.paintSelection();
  }

  private paintSelection(): void {
    const visible = new Set(this.rows.map(({ node }) => node.id));
    for (const id of this.picked) if (!visible.has(id)) this.picked.delete(id);
    for (const { node, element } of this.rows) {
      const selected = this.picked.size > 0 ? this.picked.has(node.id) : (node.selected ?? false);
      element.setAttribute('aria-selected', String(selected));
    }
  }

  private activate({ node }: Row): void {
    this.unpick(node.id);
    if (node.children && !node.opens) this.toggle(node);
    else this.options.onSelect(node.id);
  }

  private toggle(node: FileTreeNode): void {
    this.setExpanded(node.id, !this.isExpanded(node));
  }

  private isExpanded(node: FileTreeNode): boolean {
    return this.toggled.get(node.id) ?? !node.startsCollapsed;
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    const row = this.rowOf(e.target);
    if (!row || e.target !== row.element) return;
    const action =
      this.pickAction(e, row) ?? (e.shiftKey ? null : this.keyAction(e.key, row)) ?? this.typeAhead(e.key, row);
    if (!action) return;
    e.preventDefault();
    action();
  }

  /** 選ぶキー (Shift+上下・Escape) */
  private pickAction({ key, shiftKey }: KeyboardEvent, row: Row): (() => void) | null {
    if (!this.options.multiple) return null;
    if (key === 'Escape' && !shiftKey && this.picked.size > 0) return () => this.unpick(row.node.id);
    if (!shiftKey || (key !== 'ArrowDown' && key !== 'ArrowUp')) return null;
    return () => {
      // 選んでいる範囲の外から打ち始めたら、今の行から選び直す
      if (!this.picked.has(row.node.id)) this.anchorId = row.node.id;
      const next = this.rows[this.rows.indexOf(row) + (key === 'ArrowDown' ? 1 : -1)] ?? row;
      this.pickRange(next);
      next.element.focus();
    };
  }

  /** 続けて打った文字で始まる名前の行へ移る。1 文字目は次の行から、続きの文字は今の行から探す */
  private typeAhead(key: string, row: Row): (() => void) | null {
    if (key.length !== 1 || key === ' ') return null;
    const now = Date.now();
    const continued = now - this.typed.at < TYPE_AHEAD_MS;
    const text = (continued ? this.typed.text : '') + key.toLowerCase();
    // 同じ文字の連打は、その文字で始まる行を順に回る
    const repeated = [...text].every((char) => char === text[0]);
    const word = repeated ? text.charAt(0) : text;
    this.typed = { text, at: now };
    const from = this.rows.indexOf(row) + (word.length === 1 ? 1 : 0);
    const next = [...this.rows.slice(from), ...this.rows.slice(0, from)].find(({ node }) =>
      node.label.toLowerCase().startsWith(word)
    );
    return next ? () => next.element.focus() : null;
  }

  private keyAction(key: string, row: Row): (() => void) | null {
    const index = this.rows.indexOf(row);
    const focusAt = (i: number) => () => this.rows[i]?.element.focus();
    const isFolder = row.node.children !== undefined;
    const isOpen = isFolder && this.isExpanded(row.node);
    switch (key) {
      case 'ArrowDown':
        return focusAt(index + 1);
      case 'ArrowUp':
        return focusAt(index - 1);
      case 'Home':
        return focusAt(0);
      case 'End':
        return focusAt(this.rows.length - 1);
      case 'ArrowRight':
        if (!isFolder) return null;
        if (!isOpen) return () => this.setExpanded(row.node.id, true);
        return row.node.children?.length ? focusAt(index + 1) : null;
      case 'ArrowLeft':
        if (isOpen) return () => this.setExpanded(row.node.id, false);
        return focusAt(this.rows.findIndex(({ node }) => node.id === row.parentId));
      case 'Enter':
      case ' ':
        return () => this.activate(row);
      default:
        return null;
    }
  }
}

/** 開いている項目の id */
function selectedId(nodes: readonly FileTreeNode[]): string | null {
  for (const { id, selected, children } of nodes) {
    const found = selected ? id : selectedId(children ?? []);
    if (found !== null) return found;
  }
  return null;
}

/** 根から `id` の項目までの道のり (項目自身を含む)。無ければ null */
function pathTo(nodes: readonly FileTreeNode[], id: string): FileTreeNode[] | null {
  for (const node of nodes) {
    if (node.id === id) return [node];
    const rest = pathTo(node.children ?? [], id);
    if (rest) return [node, ...rest];
  }
  return null;
}

function createIcon(icon: FileTreeIcon): HTMLElement {
  if ('src' in icon) {
    const image = document.createElement('img');
    image.className = 'file-tree-icon';
    image.src = icon.src;
    image.alt = '';
    return image;
  }
  const glyph = document.createElement('i');
  glyph.className = `${icon.className} file-tree-icon`;
  glyph.setAttribute('aria-hidden', 'true');
  return glyph;
}

function createActionButton({ id, label, icon, dataset }: FileTreeAction): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'file-tree-action';
  Object.assign(button.dataset, dataset, { action: id });
  button.title = label;
  button.setAttribute('aria-label', label);
  const glyph = document.createElement('i');
  glyph.className = icon;
  glyph.setAttribute('aria-hidden', 'true');
  button.append(glyph);
  return button;
}

const buttonsOf = ({ element }: Row): HTMLButtonElement[] => [
  ...element.querySelectorAll<HTMLButtonElement>('.file-tree-action'),
];

/** 押された・フォーカスのあるボタンの `FileTreeAction.id` (ボタンでなければ null) */
function actionOf(target: EventTarget | null): string | null {
  const button = target instanceof Element ? target.closest<HTMLElement>('.file-tree-action') : null;
  return button?.dataset.action ?? null;
}
