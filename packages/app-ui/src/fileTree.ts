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
 * - 行の操作ボタン (`actions`) は、フォーカスのある行のものだけが Tab で届く
 * - 描き直しても、一覧の中にあったフォーカスは同じ項目 (ボタンにあれば同じボタン) へ戻す。項目が消えていれば、同じ位置の項目へ移す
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
  /** 利用者が開閉したフォルダの状態 (id → 開いているか) */
  private readonly toggled = new Map<string, boolean>();
  /** Tab で止まる行 */
  private currentId: string | null = null;

  constructor(private readonly options: FileTreeOptions) {
    const { container, label } = options;
    container.setAttribute('role', 'tree');
    container.setAttribute('aria-label', label);
    container.classList.add('file-tree');
    container.addEventListener('click', (e) => {
      const row = this.rowOf(e.target);
      if (!row) return;
      const action = actionOf(e.target);
      if (action) this.options.onAction?.(row.node.id, action);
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
    this.nodes = nodes;
    this.redraw();
  }

  private redraw(): void {
    const { container } = this.options;
    const hadFocus = container.contains(document.activeElement);
    const focusedAction = hadFocus ? actionOf(document.activeElement) : null;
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
    if (hadFocus) (buttonsOf(next).find(({ dataset }) => dataset.action === focusedAction) ?? next.element).focus();
  }

  private collect(nodes: readonly FileTreeNode[], level: number, parentId: string | null): void {
    nodes.forEach((node, index) => {
      const element = this.createRow(node, level);
      element.setAttribute('aria-setsize', String(nodes.length));
      element.setAttribute('aria-posinset', String(index + 1));
      this.rows.push({ node, parentId, element });
      if (node.children && this.isExpanded(node)) this.collect(node.children, level + 1, node.id);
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
    } else {
      row.setAttribute('aria-selected', String(node.selected ?? false));
    }

    const label = document.createElement('span');
    label.className = 'file-tree-label';
    label.textContent = node.label;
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

  private activate({ node }: Row): void {
    if (node.children) this.setExpanded(node.id, !this.isExpanded(node));
    else this.options.onSelect(node.id);
  }

  private isExpanded(node: FileTreeNode): boolean {
    return this.toggled.get(node.id) ?? !node.startsCollapsed;
  }

  private setExpanded(id: string, expanded: boolean): void {
    this.toggled.set(id, expanded);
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

function createActionButton({ id, label, icon }: FileTreeAction): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'file-tree-action';
  button.dataset.action = id;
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
