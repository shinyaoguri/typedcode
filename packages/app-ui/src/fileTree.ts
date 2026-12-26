/**
 * ファイルの一覧 (ツリー) の部品 (#1394)。editor のエクスプローラーが使う。
 *
 * 項目は呼び出し側が `render` で渡し、ここはフォルダの開閉とフォーカスだけを持つ (アプリの状態や翻訳を import しない)。
 * 名前は利用者やプログラムが決めた文字列なので、`textContent` と属性の API だけで入れ、HTML として組み立てない。
 *
 * - a11y: `role="tree"` の中に、行を平らに並べる (`aria-level` / `aria-setsize` / `aria-posinset` で階層を示す)。
 *   Tab で止まるのは 1 行だけ (roving tabindex)
 * - キー: 上下・Home・End で移動、右でフォルダを開くか最初の子へ、左で閉じるか親へ、Enter と Space でクリックと同じ。
 *   修飾キーの付いた打鍵は扱わない (Ctrl+Enter の実行などを奪わない)
 * - 描き直しても、一覧の中にあったフォーカスは同じ項目へ戻す。項目が消えていれば、同じ位置の項目へ移す
 */

/** 画像か、Font Awesome のクラス */
export type FileTreeIcon = { src: string } | { className: string };

export interface FileTreeNode {
  /** 一覧の中で一意な id。描き直しの前後で同じ項目を見分ける */
  id: string;
  label: string;
  icon: FileTreeIcon;
  title?: string;
  /** いま開いている項目。フォルダには使わない */
  selected?: boolean;
  /** 行の要素に付ける `data-*` (状態契約) */
  dataset?: Readonly<Record<string, string>>;
  /** 子の項目。空でも、あればフォルダとして扱う */
  children?: readonly FileTreeNode[];
}

export interface FileTreeOptions {
  /** 一覧にする要素 (`role="tree"` を付ける) */
  container: HTMLElement;
  /** 一覧の名前 (支援技術向け) */
  label: string;
  /** ファイルの項目が選ばれた */
  onSelect: (id: string) => void;
}

/** 画面に出ている 1 行 */
interface Row {
  node: FileTreeNode;
  parentId: string | null;
  element: HTMLElement;
}

export class FileTree {
  private nodes: readonly FileTreeNode[] = [];
  /** 画面に出ている行 (上から順。閉じたフォルダの中は入らない) */
  private rows: Row[] = [];
  private readonly collapsed = new Set<string>();
  /** Tab で止まる行 */
  private currentId: string | null = null;

  constructor(private readonly options: FileTreeOptions) {
    const { container, label } = options;
    container.setAttribute('role', 'tree');
    container.setAttribute('aria-label', label);
    container.classList.add('file-tree');
    container.addEventListener('click', (e) => {
      const row = this.rowOf(e.target);
      if (row) this.activate(row);
    });
    container.addEventListener('focusin', (e) => {
      const row = this.rowOf(e.target);
      if (row) this.setCurrent(row);
    });
    container.addEventListener('keydown', (e) => this.onKeyDown(e));
  }

  render(nodes: readonly FileTreeNode[]): void {
    this.nodes = nodes;
    this.redraw();
  }

  private redraw(): void {
    const { container } = this.options;
    const hadFocus = container.contains(document.activeElement);
    const previousIndex = this.rows.findIndex(({ node }) => node.id === this.currentId);

    this.rows = [];
    this.collect(this.nodes, 1, null);
    container.replaceChildren(...this.rows.map(({ element }) => element));

    const same = this.rows.find(({ node }) => node.id === this.currentId);
    const selected = this.rows.find(({ node }) => node.selected);
    const nearest = this.rows[Math.min(Math.max(previousIndex, 0), this.rows.length - 1)];
    // 一覧を操作している間は位置を保ち、そうでなければ、次に Tab で入ったときに選択中の項目から始める
    const next = hadFocus ? (same ?? nearest) : (selected ?? same ?? nearest);
    this.currentId = null;
    if (!next) return;
    this.setCurrent(next);
    if (hadFocus) next.element.focus();
  }

  private collect(nodes: readonly FileTreeNode[], level: number, parentId: string | null): void {
    nodes.forEach((node, index) => {
      const element = this.createRow(node, level);
      element.setAttribute('aria-setsize', String(nodes.length));
      element.setAttribute('aria-posinset', String(index + 1));
      this.rows.push({ node, parentId, element });
      if (node.children && !this.collapsed.has(node.id)) this.collect(node.children, level + 1, node.id);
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
      const expanded = !this.collapsed.has(node.id);
      row.setAttribute('aria-expanded', String(expanded));
      const chevron = document.createElement('i');
      chevron.className = `fas ${expanded ? 'fa-chevron-down' : 'fa-chevron-right'} file-tree-chevron`;
      chevron.setAttribute('aria-hidden', 'true');
      row.append(chevron);
    } else {
      row.setAttribute('aria-selected', String(node.selected ?? false));
    }

    const label = document.createElement('span');
    label.className = 'file-tree-label';
    label.textContent = node.label;
    row.append(createIcon(node.icon), label);
    return row;
  }

  private rowOf(target: EventTarget | null): Row | null {
    const element = target instanceof Element ? target.closest('.file-tree-row') : null;
    return this.rows.find((row) => row.element === element) ?? null;
  }

  private setCurrent(row: Row): void {
    for (const { element } of this.rows) element.tabIndex = -1;
    row.element.tabIndex = 0;
    this.currentId = row.node.id;
  }

  private activate({ node }: Row): void {
    if (node.children) this.setExpanded(node.id, this.collapsed.has(node.id));
    else this.options.onSelect(node.id);
  }

  private setExpanded(id: string, expanded: boolean): void {
    if (expanded) this.collapsed.delete(id);
    else this.collapsed.add(id);
    this.redraw();
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const row = this.rowOf(e.target);
    if (!row || e.target !== row.element) return;
    const action = this.keyAction(e.key, row);
    if (!action) return;
    e.preventDefault();
    action();
  }

  private keyAction(key: string, row: Row): (() => void) | null {
    const index = this.rows.indexOf(row);
    const focusAt = (i: number) => () => this.rows[i]?.element.focus();
    const isFolder = row.node.children !== undefined;
    const isOpen = isFolder && !this.collapsed.has(row.node.id);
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
