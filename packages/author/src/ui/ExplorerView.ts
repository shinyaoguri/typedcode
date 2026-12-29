/**
 * 作問画面のエクスプローラー (#796)。教材フォルダを、実際のフォルダとファイルのツリーで出す (#1509)。
 *
 * - 何をどこに出すかは `explorerTree.ts`、行の並び・開閉・矢印キー・文字を打っての移動は `@typedcode/app-ui/file-tree` が持つ。
 *   ここは行の操作 (メニュー・キー・名前の入力・ドラッグ) と、見出しのボタンを持つ
 * - 行の操作は VS Code のエクスプローラーに合わせる: 右クリック・メニューのキー・Shift+F10 でメニュー、F2 で名前の変更 (問題は
 *   タイトル、それ以外はファイル名)、Delete (Mac は Cmd+Backspace も) で削除、Ctrl/Cmd+C・X・V でコピー・切り取り・貼り付け、
 *   Ctrl/Cmd+Z で最後の変更の取り消し (#1508 / #1509)。何をするかは `FileCommands.ts` が決める
 * - 参照先の無い行は開けないので、押すとメニューを出す
 * - 新しいものは、いまの行のフォルダに作る (`currentFolder`)。ファイルとフォルダの名前は、その場所に出る入力欄で決める
 * - 名前を入れている間は描き直しを待たせる (入力欄を失わない)
 * - 状態契約は `docs/state-contract.md`: 行は `data-explorer-path` と `data-role`。見出しのボタンは `data-action`
 */

import { FileTree } from '@typedcode/app-ui/file-tree';
import { escapeHtml } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import type { ProblemCheck } from '../verification/workspaceChecks.js';
import type { WorkspaceIndex } from '../workspace/authorWorkspace.js';
import { attachExplorerDrag, type ExplorerDragHandlers } from './explorerDrag.js';
import {
  buildExplorerTree,
  type ExplorerTarget,
  type ExplorerTree,
  type ExplorerTreeInput,
  fileId,
  folderId,
  folderOf,
} from './explorerTree.js';
import { type InlineEditOptions, startInlineCreate, startInlineEdit } from './inlineEdit.js';

export type { ExplorerTarget } from './explorerTree.js';

export interface ExplorerHandlers extends ExplorerDragHandlers {
  onOpenFile(path: string): void;
  onNewProblem(): void;
  onNewExam(): void;
  onNewFile(): void;
  onNewFolder(): void;
  onRefresh(): void;
  onOpenOther(): void;
  onAddPart(problemPath: string): void;
  onAssignPart(problemPath: string): void;
  /** 解答例をテストケースで検証する (#799) */
  onVerify(problemPath: string): void;
  /** 問題を参照ファイルごと別の教材フォルダへコピーする (#800) */
  onCopyProblem(problemPath: string): void;
  /** 行のメニューを (x, y) に出す (#1508)。行の無い所なら null */
  /** `targets` は、行の無い所なら空 */
  onMenu(targets: readonly ExplorerTarget[], x: number, y: number): void;
  onRename(target: ExplorerTarget): void;
  onDelete(targets: readonly ExplorerTarget[]): void;
  onCopy(targets: readonly ExplorerTarget[]): void;
  onCut(targets: readonly ExplorerTarget[]): void;
  onPaste(): void;
  onUndo(): void;
}

function iconButton(action: string, label: string, icon: string): string {
  const text = escapeHtml(label);
  return `<button type="button" class="icon-btn" data-action="${action}" title="${text}" aria-label="${text}"><i class="${icon}" aria-hidden="true"></i></button>`;
}

function sameTarget(a: ExplorerTarget, b: ExplorerTarget): boolean {
  return (
    a.path === b.path &&
    a.role === b.role &&
    a.part?.problem === b.part?.problem &&
    a.part?.reference === b.part?.reference
  );
}

export class ExplorerView {
  readonly element: HTMLElement;
  private readonly title: HTMLElement;
  private readonly body: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly list: HTMLElement;
  private readonly tree: FileTree;
  private input: ExplorerTreeInput = {
    index: { files: [], folders: [], problems: [], exams: [], examDefinitions: [], sebFiles: [] },
    checks: [],
    activePath: null,
  };
  private targets: ExplorerTree['targets'] = new Map();
  /** 名前を入れている間は描き直しを待たせる */
  private editing = false;

  constructor(private readonly handlers: ExplorerHandlers) {
    const el = document.createElement('aside');
    el.className = 'author-explorer author-files';
    el.id = 'author-explorer';
    el.setAttribute('aria-label', t('author.explorer.heading'));
    el.innerHTML = `
      <div class="pane-header">
        <span class="pane-title pane-title-name" id="author-explorer-folder"></span>
        <span class="pane-actions">
          ${iconButton('new-problem', t('author.explorer.newProblem'), 'codicon codicon-notebook')}
          ${iconButton('new-exam', t('author.explorer.newExam'), 'codicon codicon-mortar-board')}
          ${iconButton('new-file', t('author.explorer.newFile'), 'codicon codicon-new-file')}
          ${iconButton('new-folder', t('author.explorer.newFolder'), 'codicon codicon-new-folder')}
          ${iconButton('refresh', t('author.explorer.refresh'), 'codicon codicon-refresh')}
          ${iconButton('collapse-all', t('author.explorer.collapseAll'), 'codicon codicon-collapse-all')}
          ${iconButton('open-other', t('author.explorer.openOther'), 'codicon codicon-folder-opened')}
        </span>
      </div>
      <div class="author-explorer-body">
        <p class="author-explorer-empty" hidden>${escapeHtml(t('author.explorer.empty'))}</p>
        <div></div>
      </div>`;
    this.element = el;
    this.title = el.querySelector<HTMLElement>('#author-explorer-folder')!;
    this.body = el.querySelector<HTMLElement>('.author-explorer-body')!;
    this.empty = el.querySelector<HTMLElement>('.author-explorer-empty')!;
    this.list = this.empty.nextElementSibling as HTMLElement;
    const tools: Record<string, () => void> = {
      'new-problem': () => handlers.onNewProblem(),
      'new-exam': () => handlers.onNewExam(),
      'new-file': () => handlers.onNewFile(),
      'new-folder': () => handlers.onNewFolder(),
      refresh: () => handlers.onRefresh(),
      'collapse-all': () => this.tree.collapseAll(),
      'open-other': () => handlers.onOpenOther(),
    };
    for (const [action, run] of Object.entries(tools)) {
      el.querySelector(`[data-action="${action}"]`)!.addEventListener('click', run);
    }
    const actions: Record<string, (problemPath: string) => void> = {
      'add-part': (path) => handlers.onAddPart(path),
      'assign-part': (path) => handlers.onAssignPart(path),
      'copy-problem': (path) => handlers.onCopyProblem(path),
      verify: (path) => handlers.onVerify(path),
    };
    this.tree = new FileTree({
      container: this.list,
      label: t('author.explorer.heading'),
      multiple: true,
      onSelect: (id) => this.open(id),
      onAction: (id, action) => {
        const target = this.targets.get(id);
        if (target) actions[action]?.(target.path);
      },
    });
    this.body.addEventListener('keydown', (e) => this.onKeydown(e));
    this.body.addEventListener('contextmenu', (e) => {
      if ((e.target as HTMLElement).closest('input')) return;
      e.preventDefault();
      this.openMenu(this.tree.idAt(e.target), e.clientX, e.clientY);
    });
    attachExplorerDrag(this.body, {
      targetAt: (at) => this.targets.get(this.tree.idAt(at) ?? '') ?? null,
      draggedAt: (at) => this.selectedAt(this.tree.idAt(at)).filter(({ missing }) => !missing),
      folderRow: (path) => this.tree.rowElement(folderId(path)) ?? null,
      expand: (path) => this.tree.setExpanded(folderId(path), true),
      onMove: (targets, folder) => handlers.onMove(targets, folder),
      onImport: (files, folder) => handlers.onImport(files, folder),
    });
  }

  private open(id: string): void {
    const target = this.targets.get(id);
    if (!target) return;
    if (target.missing) this.openMenuBelow(id);
    else this.handlers.onOpenFile(target.path);
  }

  private onKeydown(e: KeyboardEvent): void {
    if (e.isComposing || (e.target as HTMLElement).closest('input')) return;
    const id = this.tree.idAt(e.target);
    const run = this.keyCommand(e, id === null ? null : (this.targets.get(id) ?? null), id);
    if (!run) return;
    e.preventDefault();
    run();
  }

  private keyCommand(e: KeyboardEvent, target: ExplorerTarget | null, id: string | null): (() => void) | null {
    const { handlers } = this;
    const mod = (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    const key = e.key.toLowerCase();
    if (mod && key === 'z') return () => handlers.onUndo();
    if (mod && key === 'v') return () => handlers.onPaste();
    if (!target || id === null) return null;
    if (mod && key === 'c') return () => handlers.onCopy(this.selectedAt(id));
    if (mod && key === 'x') return () => handlers.onCut(this.selectedAt(id));
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) return () => this.openMenuBelow(id);
    if (e.key === 'F2' && plain) return () => handlers.onRename(target);
    if ((e.key === 'Delete' && plain) || (e.key === 'Backspace' && e.metaKey)) {
      return () => handlers.onDelete(this.selectedAt(id));
    }
    return null;
  }

  /** この行への操作が効く行 (複数選んでいれば、その全部) */
  private selectedAt(id: string | null): ExplorerTarget[] {
    return id === null ? [] : this.tree.selectionAt(id).flatMap((row) => this.targets.get(row) ?? []);
  }

  private openMenuBelow(id: string): void {
    const rect = this.tree.rowElement(id)?.getBoundingClientRect();
    if (rect) this.openMenu(id, rect.left + 24, rect.bottom);
  }

  private openMenu(id: string | null, x: number, y: number): void {
    if (id !== null) this.tree.focus(id);
    this.handlers.onMenu(this.selectedAt(id), x, y);
  }

  /** 新しいものを作る・貼り付けるフォルダ (いまの行のフォルダ。根は空文字) */
  get currentFolder(): string {
    return folderOf(this.targets.get(this.tree.current ?? '') ?? null);
  }

  /** 行の名前をその場で変える。終わったら行へフォーカスを戻し、決めたかを返す。行が無ければ何もしない */
  editName(target: ExplorerTarget, options: Omit<InlineEditOptions, 'onEnd'>): Promise<boolean> {
    const id = this.idOf(target);
    const row = id === undefined ? undefined : this.tree.rowElement(id);
    if (id === undefined || !row) return Promise.resolve(false);
    return this.edit((onEnd) => startInlineEdit(row, { ...options, onEnd })).then((committed) => {
      if (document.activeElement === document.body && this.targets.has(id)) this.tree.focus(id);
      return committed;
    });
  }

  /** フォルダ (根は空文字) の中に、新しい名前の入力欄を出す */
  createName(folder: string, options: Omit<InlineEditOptions, 'onEnd' | 'initial'>): Promise<boolean> {
    const parent = folder === '' ? undefined : folderId(folder);
    if (parent !== undefined) {
      this.tree.reveal(parent);
      this.tree.setExpanded(parent, true);
    }
    const row = parent === undefined ? undefined : this.tree.rowElement(parent);
    return this.edit((onEnd) => {
      startInlineCreate(this.list, row ?? null, { ...options, initial: '', onEnd });
    }).then((committed) => {
      if (!committed && document.activeElement === document.body && this.tree.current !== null) {
        this.tree.focus(this.tree.current);
      }
      return committed;
    });
  }

  private edit(start: (onEnd: (committed: boolean) => void) => void): Promise<boolean> {
    if (this.editing) return Promise.resolve(false);
    this.editing = true;
    return new Promise((resolve) => {
      start((committed) => {
        this.editing = false;
        this.draw();
        resolve(committed);
      });
    });
  }

  /** このパスの行へフォーカスを移す (一覧の外にフォーカスがあるときは動かさない) */
  focusPath(path: string): void {
    const active = document.activeElement;
    if (active !== null && active !== document.body && !this.body.contains(active)) return;
    const id = this.idOfPath(path);
    if (id !== undefined) this.tree.focus(id);
  }

  /** 名前を決めた後に、そのパスの行へフォーカスを移す。保存を待つ間に一覧の別の行などへ移っていたら動かさない (#1597) */
  focusEdited(path: string): void {
    // 入力欄にいたままなら、欄が外れてフォーカスはどこにも無い
    if (document.activeElement === null || document.activeElement === document.body) this.focusPath(path);
  }

  /** このパスの行を見える所に出して、フォーカスを移す */
  reveal(path: string): void {
    const id = this.idOfPath(path);
    if (id !== undefined) this.tree.focus(id);
  }

  /** 一覧へフォーカスを移す */
  focus(): void {
    if (this.tree.current !== null) this.tree.focus(this.tree.current);
  }

  private idOfPath(path: string): string | undefined {
    const own = [folderId(path), fileId(path)].find((id) => this.targets.has(id));
    return own ?? [...this.targets].find(([, target]) => target.path === path)?.[0];
  }

  private idOf(target: ExplorerTarget): string | undefined {
    return [...this.targets].find(([, other]) => sameTarget(other, target))?.[0];
  }

  render(index: WorkspaceIndex, folderName: string, activePath: string | null): void {
    this.title.textContent = folderName;
    this.title.title = folderName;
    this.input = { ...this.input, index, activePath };
    this.draw();
  }

  /** 開いている文書を選択中の行にする。変わったときは、閉じたフォルダの中でも見える所に出す (VS Code と同じ) */
  setActive(path: string | null): void {
    if (path === this.input.activePath) return;
    this.input = { ...this.input, activePath: path };
    this.draw();
    if (path === null || [...this.targets].some(([id, target]) => target.path === path && this.tree.rowElement(id))) {
      return;
    }
    const id = this.idOfPath(path);
    if (id !== undefined) this.tree.reveal(id);
  }

  /** 問題ごとの確認の状態を出す (#1444) */
  setChecks(checks: readonly ProblemCheck[]): void {
    this.input = { ...this.input, checks };
    this.draw();
  }

  private draw(): void {
    if (this.editing) return;
    const { nodes, targets } = buildExplorerTree(this.input);
    this.targets = targets;
    this.empty.hidden = nodes.length > 0;
    this.tree.render(nodes);
  }
}
