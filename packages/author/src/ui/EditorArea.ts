/**
 * 作問画面のタブと分割エディタ (#796)。
 *
 * - 配置 (どの群でどの文書を開いているか・群ごとの表示) は `EditorLayout` が持ち、ここは描くだけ
 * - Monaco のモデルは文書ごとに 1 つ (両方の群で同じ文書を開くと同じモデルを見る)。打鍵は `AuthorWorkspace.setText` へ
 *   流し、状態の側の変更 (読み直し・問題定義の書き戻し) はモデルへ戻す
 * - 文書の表示はファイルの種類ごとに `documentViews.ts` に登録したもの (Markdown の編集 / プレビュー、試験定義の
 *   フォーム / テキスト / 学生プレビューなど)。`edit` は Monaco、それ以外は群の表示領域に部品が描く (#797)
 * - 状態契約: 群 `[data-editor-group]` (`0` / `1`) に `data-active-path` (空文字 = 何も開いていない) と `data-view`
 *   (表示の名前。種類の既定は `documentViews.ts`)。表示が 2 つ以上ある種類だけ、群のツールに切り替えのボタン
 *   `data-action="view-<名前>"` を出す。タブ `.editor-tab` に `data-path` / `data-dirty` / `data-active` / `data-group`
 *   を持ち、その中に `role="tab"` の本体 (`.author-tab-main`) と閉じるボタンを並べる。閉じるボタンを `role="tab"` の中に
 *   入れると、支援技術が 1 つの部品として読んで気付けない (#1488)。`tablist` の子は `tab` だけなので、一覧は空の要素が
 *   `aria-owns` で本体だけを持つ
 * - タブにフォーカスがあるとき、左右の矢印・Home・End で移ると、開いている文書も切り替わる (下のパネルのタブと同じ。#1495)。
 *   Enter と Space は、選んでエディタへフォーカスを移す
 *
 * - タブはドラッグで並べ替え、分割したもう片方の群へも動かせる (`@typedcode/app-ui/tab-drag-reorder`)。タブ列の右クリック・
 *   メニューのキー・Shift+F10 でメニューを出す (項目は `TabCommands.ts`)。閉じたタブは `reopenClosed` で戻す (#1576)
 *
 * タブを閉じる (未保存なら確かめる) かどうかはページが決めるので、閉じる操作は `onRequestClose` で渡す。
 */

import * as monaco from 'monaco-editor';
import { attachExternalTextDrop } from '@typedcode/app-ui/external-text-drop';
import { TabDragReorder } from '@typedcode/app-ui/tab-drag-reorder';
import { escapeHtml } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import type { AuthorWorkspace, WorkspaceChange } from '../workspace/authorWorkspace.js';
import { workspaceBasename } from '../workspace/paths.js';
import { documentKindFor, resolveView, type ViewInstance } from './documentViews.js';
import { EditorLayout, type GroupIndex, MAX_GROUPS } from './editorLayout.js';
import { isMarkdownPath, monacoLanguageFor } from './fileKinds.js';
import { tabIndexAfterKey } from './tabKeys.js';

export interface EditorAreaHandlers {
  /** アクティブな文書・群・未保存の印が変わった */
  onStateChange(): void;
  /** タブの × (未保存なら確かめてから `close` を呼ぶのはページ)。`keepFocus` は `close` にそのまま渡す */
  onRequestClose(path: string, group: GroupIndex, keepFocus: boolean): void;
  /** タブ列のメニューを (x, y) に出す。タブの無い所なら `path` は null */
  onTabMenu(path: string | null, group: GroupIndex, x: number, y: number): void;
  /** 分割を閉じる (その群にしか無い未保存の文書を確かめるのはページ) */
  onRequestCloseGroup(group: GroupIndex): void;
  /** 試験の設定の「配布物を書き出す」 */
  onOpenExport(path: string): void;
  /** 表示からのファイルの取り込み (`ViewContext.importFile`) */
  onImportFile(file: File, folder: string): Promise<string | null>;
}

interface GroupSlot {
  readonly element: HTMLElement;
  readonly tabs: HTMLElement;
  readonly tools: HTMLElement;
  readonly host: HTMLElement;
  /** Monaco 以外の表示を描く領域 */
  readonly view: HTMLElement;
  readonly empty: HTMLElement;
  readonly drag: TabDragReorder;
  editor: monaco.editor.IStandaloneCodeEditor | null;
  /** 表示領域に描いている表示 (どの文書のどの表示か) */
  mounted: { path: string; view: string; instance: ViewInstance } | null;
}

const TAB_ICONS: Record<string, string> = {
  markdown: 'codicon codicon-file-text',
  yaml: 'codicon codicon-file-code',
};

export class EditorArea {
  readonly element: HTMLElement;
  readonly layout = new EditorLayout();
  private readonly slots: GroupSlot[] = [];
  private readonly models = new Map<string, monaco.editor.ITextModel>();
  private readonly modelListeners = new Map<string, monaco.IDisposable>();
  private workspace: AuthorWorkspace | null = null;
  private unsubscribe: (() => void) | null = null;
  /** 状態の側からモデルへ書き戻している間は、打鍵として流し返さない */
  private applyingFromWorkspace = false;

  constructor(
    private readonly handlers: EditorAreaHandlers,
    private readonly theme: () => string
  ) {
    const el = document.createElement('div');
    el.className = 'author-groups';
    el.id = 'author-groups';
    this.element = el;
    for (let i = 0; i < MAX_GROUPS; i++) this.slots.push(this.createSlot(i as GroupIndex));
    this.render();
  }

  get activePath(): string | null {
    return this.layout.activePath;
  }

  /** 開いたフォルダを差し替える (前のフォルダのタブとモデルは捨てる) */
  setWorkspace(workspace: AuthorWorkspace | null): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const slot of this.slots) {
      slot.editor?.setModel(null);
      this.unmountView(slot);
    }
    for (const listener of this.modelListeners.values()) listener.dispose();
    for (const model of this.models.values()) model.dispose();
    this.modelListeners.clear();
    this.models.clear();
    this.layout.reset();
    this.workspace = workspace;
    if (workspace) this.unsubscribe = workspace.onChange((change) => this.onWorkspaceChange(change));
    this.render();
  }

  /** 文書を開いて (既定はアクティブな群で) アクティブにする。開けなければ理由を返す */
  async open(path: string, group?: GroupIndex): Promise<{ ok: true; path: string } | { ok: false; cause: unknown }> {
    const workspace = this.workspace;
    if (!workspace) return { ok: false, cause: new Error('no folder is open') };
    const opened = await workspace.open(path);
    if (!opened.ok) return { ok: false, cause: opened.cause };
    if (workspace !== this.workspace) return { ok: false, cause: new Error('folder changed') };
    const actual = opened.document.path;
    this.ensureModel(actual, opened.document.text);
    this.layout.open(actual, group);
    this.render();
    return { ok: true, path: actual };
  }

  /**
   * 群からタブを外す。どの群でも開いていなければモデルを捨て、文書を閉じる。`keepFocus` なら、群に残ったタブのうち選ばれたものへ
   * フォーカスを移す (キーボードで閉じると、押した × が無くなってフォーカスを失う。#1495)
   */
  close(paths: readonly string[], group: GroupIndex, keepFocus: boolean): void {
    // 最後のタブを閉じた群は無くなり、もう片方の群が同じ番号になることがある
    const tabsRemain = this.layout.group(group)?.tabs.some((other) => !paths.includes(other)) === true;
    for (const path of paths) this.layout.close(path, group);
    for (const path of paths) this.disposeIfUnused(path);
    this.render();
    if (keepFocus && tabsRemain) this.focusSelectedTab(group);
  }

  /** タブを群 `to` の `at` 番目 (このタブを除いて数える) へ動かす */
  moveTab(path: string, from: GroupIndex, to: GroupIndex, at: number): void {
    this.layout.move(path, from, to, at);
    this.render();
    this.focusSelectedTab(this.layout.activeGroup);
  }

  /** 最後に閉じたタブを、元の群と位置に開き直す。もう開けないファイルは飛ばす */
  async reopenClosed(): Promise<void> {
    const workspace = this.workspace;
    if (!workspace) return;
    for (let tab = this.layout.lastClosed(); tab; tab = this.layout.lastClosed()) {
      const opened = await workspace.open(tab.path);
      if (workspace !== this.workspace) return;
      if (!opened.ok) {
        this.layout.forget(tab.path);
        continue;
      }
      this.ensureModel(opened.document.path, opened.document.text);
      this.layout.reopen(tab);
      this.render();
      this.focusSelectedTab(this.layout.activeGroup);
      return;
    }
  }

  split(): void {
    if (this.layout.split()) this.render();
  }

  /** 群を閉じたときに、どの群でも開かなくなる文書 (未保存の確認に使う) */
  pathsOnlyIn(group: GroupIndex): string[] {
    const other = this.layout.group(group === 0 ? 1 : 0)?.tabs ?? [];
    return (this.layout.group(group)?.tabs ?? []).filter((path) => !other.includes(path));
  }

  closeGroup(group: GroupIndex): void {
    const paths = this.layout.group(group)?.tabs ?? [];
    this.layout.closeGroup(group);
    // 閉じた群にしか無かった文書も閉じる
    for (const path of paths) this.disposeIfUnused(path);
    this.render();
  }

  /** どの群でも開いていない文書のモデルを捨て、文書を閉じる */
  private disposeIfUnused(path: string): void {
    if (this.layout.isOpen(path)) return;
    this.modelListeners.get(path)?.dispose();
    this.modelListeners.delete(path);
    const model = this.models.get(path);
    // 先に editor から外す (表示中のモデルを dispose しない)
    for (const slot of this.slots) {
      if (model && slot.editor?.getModel() === model) slot.editor.setModel(null);
    }
    model?.dispose();
    this.models.delete(path);
    this.workspace?.close(path);
  }

  /** アクティブな群のエディタにフォーカスを戻す。エディタを出していない表示 (フォームなど) では、そのタブへ移す */
  focusActive(): void {
    const slot = this.slots[this.layout.activeGroup];
    if (slot?.editor && !slot.host.hidden) slot.editor.focus();
    else this.focusSelectedTab(this.layout.activeGroup);
  }

  /** アクティブな文書をテキストの表示にし、その場所を選んで見える所に出す (検索の結果から開く。#1512) */
  selectRange({ line, column, endColumn }: { line: number; column: number; endColumn: number }): void {
    this.showActive('edit');
    const editor = this.slots[this.layout.activeGroup]?.editor;
    if (!editor) return;
    // 隠していたエディタは大きさがまだ 0 なので、先に測り直す
    editor.layout();
    const range = new monaco.Range(line, column, line, endColumn);
    editor.setSelection(range);
    editor.revealRangeInCenterIfOutsideViewport(range);
    editor.focus();
  }

  /** エディタで選んでいる文字 (1 行の中だけ)。選んでいない・エディタにフォーカスが無ければ空文字 */
  get selectedText(): string {
    const editor = this.slots[this.layout.activeGroup]?.editor;
    const selection = editor?.getSelection();
    if (!editor?.hasTextFocus() || !selection || selection.startLineNumber !== selection.endLineNumber) return '';
    return editor.getModel()?.getValueInRange(selection) ?? '';
  }

  /** 選ばれているタブへフォーカスを移す (タブは描くたびに作り直されるので、`render` の後に呼ぶ) */
  private focusSelectedTab(group: GroupIndex): void {
    this.slots[group]?.tabs.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }

  private ensureModel(path: string, text: string): monaco.editor.ITextModel {
    const existing = this.models.get(path);
    if (existing) return existing;
    const model = monaco.editor.createModel(text, monacoLanguageFor(path));
    this.models.set(path, model);
    this.listenToModel(path, model);
    return model;
  }

  private listenToModel(path: string, model: monaco.editor.ITextModel): void {
    this.modelListeners.get(path)?.dispose();
    this.modelListeners.set(
      path,
      model.onDidChangeContent(() => {
        if (this.applyingFromWorkspace) return;
        // 文書の変更の通知 (`onWorkspaceChange`) で表示とタブを描き直す
        this.workspace?.setText(path, model.getValue());
      })
    );
  }

  /** ファイルの名前が変わった: タブの位置・元に戻す履歴・カーソルを保って、新しいパスに付け替える (#1508) */
  private renamePath(from: string, to: string): void {
    this.layout.rename(from, to);
    const model = this.models.get(from);
    if (!model) return;
    this.models.delete(from);
    this.models.set(to, model);
    this.modelListeners.get(from)?.dispose();
    this.modelListeners.delete(from);
    this.listenToModel(to, model);
    monaco.editor.setModelLanguage(model, monacoLanguageFor(to));
    this.render();
  }

  private onWorkspaceChange(change: WorkspaceChange): void {
    if (change.kind === 'moved') {
      this.renamePath(change.from, change.to);
      return;
    }
    if (change.kind === 'removed') {
      const open = this.layout.isOpen(change.path);
      this.layout.remove(change.path);
      if (!open) return;
      this.disposeIfUnused(change.path);
      this.render();
      return;
    }
    if (change.kind === 'document') {
      const model = this.models.get(change.path);
      const doc = this.workspace?.document(change.path);
      if (model && doc && model.getValue() !== doc.text) {
        this.applyingFromWorkspace = true;
        try {
          applyText(model, doc.text);
        } finally {
          this.applyingFromWorkspace = false;
        }
      }
    }
    // 表示は他の文書や索引も読む (学生プレビュー・フォームの一覧) ので、どの変更でも知らせる
    for (const slot of this.slots) slot.mounted?.instance.update();
    if (change.kind === 'document') {
      this.renderTabs();
      this.handlers.onStateChange();
    }
  }

  private createSlot(index: GroupIndex): GroupSlot {
    const element = document.createElement('section');
    element.className = 'author-group';
    element.dataset.editorGroup = String(index);
    element.dataset.activePath = '';
    element.dataset.view = 'edit';
    element.innerHTML = `
      <div class="editor-tabs-container">
        <div class="editor-tabs"></div>
        <span class="author-group-tools"></span>
      </div>
      <div class="author-group-body">
        <div class="author-monaco"></div>
        <div class="author-preview" hidden></div>
        <p class="author-group-empty">${escapeHtml(t('author.editor.empty'))}</p>
      </div>`;
    const tabs = element.querySelector<HTMLElement>('.editor-tabs')!;
    const slot: GroupSlot = {
      element,
      tabs,
      drag: this.createTabDrag(tabs, index),
      tools: element.querySelector<HTMLElement>('.author-group-tools')!,
      host: element.querySelector<HTMLElement>('.author-monaco')!,
      view: element.querySelector<HTMLElement>('.author-preview')!,
      empty: element.querySelector<HTMLElement>('.author-group-empty')!,
      editor: null,
      mounted: null,
    };
    slot.tabs.addEventListener('click', (e) => this.onTabClick(e, index));
    slot.tabs.addEventListener('keydown', (e) => this.onTabKeydown(e, index));
    // 中クリックで閉じる (#1512)。mousedown を止めないと、Windows では自動スクロールが始まる
    slot.tabs.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });
    slot.tabs.addEventListener('auxclick', (e) => {
      const path = (e.target as HTMLElement).closest<HTMLElement>('.editor-tab')?.dataset.path;
      if (e.button === 1 && path) this.handlers.onRequestClose(path, index, false);
    });
    slot.tabs.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const path = (e.target as HTMLElement).closest<HTMLElement>('.editor-tab')?.dataset.path;
      this.handlers.onTabMenu(path ?? null, index, e.clientX, e.clientY);
    });
    slot.tools.addEventListener('click', (e) => this.onToolClick(e, index));
    // 群のどこを触っても、その群をアクティブにする
    element.addEventListener('focusin', () => this.focusGroup(index));
    element.addEventListener('mousedown', () => this.focusGroup(index));
    this.element.appendChild(element);
    return slot;
  }

  private createTabDrag(container: HTMLElement, index: GroupIndex): TabDragReorder {
    const other: GroupIndex = index === 0 ? 1 : 0;
    return new TabDragReorder({
      container,
      tabSelector: '.editor-tab',
      tabIdOf: (tab) => tab.dataset.path,
      ignoreSelector: '.tab-close-btn',
      ghost: { className: 'editor-tab-ghost', parts: ['.tab-icon', '.tab-filename'] },
      placeholderClassName: 'editor-tab-placeholder',
      order: () => this.layout.group(index)?.tabs ?? [],
      reorder: (from, to) => this.moveTab(this.layout.group(index)!.tabs[from]!, index, index, to),
      other: {
        container: () => (this.layout.group(other) ? this.slots[other]!.tabs : null),
        onDrop: (path, before) => {
          const tabs = this.layout.group(other)!.tabs.filter((tab) => tab !== path);
          this.moveTab(path, index, other, before === null ? tabs.length : tabs.indexOf(before));
        },
      },
      onClick: (path) => {
        this.layout.open(path, index);
        this.render();
      },
      render: () => this.renderTabs(),
    });
  }

  private focusGroup(index: GroupIndex): void {
    if (this.layout.activeGroup === index || index >= this.layout.groupCount) return;
    this.layout.focus(index);
    // タブは作り直さない (#1083): mousedown / focusin の中で押した・フォーカスしたタブや × を DOM から外すと、
    // click が届かず (反対側の群のタブの 1 回目のクリックが効かない)、キーボードのフォーカスも失う
    this.renderGroupSelection();
    this.handlers.onStateChange();
  }

  private onTabClick(e: MouseEvent, index: GroupIndex): void {
    const tab = (e.target as HTMLElement).closest<HTMLElement>('.editor-tab');
    const path = tab?.dataset.path;
    if (!path) return;
    if ((e.target as HTMLElement).closest('.tab-close-btn')) {
      // キーボード (と支援技術) からの click は detail が 0
      this.handlers.onRequestClose(path, index, e.detail === 0);
      return;
    }
    this.layout.open(path, index);
    this.render();
  }

  private onTabKeydown(e: KeyboardEvent, index: GroupIndex): void {
    const tab = (e.target as HTMLElement).closest<HTMLElement>('.editor-tab');
    const path = tab?.dataset.path;
    if (!path) return;
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const { left, bottom } = tab.getBoundingClientRect();
      this.handlers.onTabMenu(path, index, left, bottom);
      return;
    }
    if ((e.target as HTMLElement).closest('.tab-close-btn')) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      this.layout.open(path, index);
      this.render();
      this.focusActive();
      return;
    }
    const tabs = this.layout.group(index)?.tabs ?? [];
    const next = tabIndexAfterKey(e, tabs.indexOf(path), tabs.length);
    if (next === undefined) return;
    e.preventDefault();
    this.layout.open(tabs[next]!, index);
    this.render();
    this.focusSelectedTab(index);
  }

  private onToolClick(e: Event, index: GroupIndex): void {
    const button = (e.target as HTMLElement).closest<HTMLElement>('button');
    const action = button?.dataset.action;
    const path = this.layout.group(index)?.active;
    if (action === 'close-group') {
      this.handlers.onRequestCloseGroup(index);
      return;
    }
    if (!path || !action?.startsWith('view-')) return;
    this.setView(path, index, action.slice('view-'.length));
  }

  /** 群の表示を切り替える (その種類に無い表示なら何もしない) */
  private setView(path: string, index: GroupIndex, view: string): void {
    if (!documentKindFor(path).views.some((v) => v.name === view)) return;
    this.layout.setView(path, index, view);
    this.render();
  }

  /** アクティブな群の文書を、その表示に切り替える。描いた場所を返す */
  showActive(view: string): HTMLElement {
    const { activeGroup, activePath } = this.layout;
    if (activePath !== null) this.setView(activePath, activeGroup, view);
    return this.slots[activeGroup]!.view;
  }

  private unmountView(slot: GroupSlot): void {
    slot.mounted?.instance.dispose();
    slot.mounted = null;
    slot.view.className = 'author-preview';
  }

  render(): void {
    this.slots.forEach((slot, i) => {
      this.renderSlot(slot, i as GroupIndex);
    });
    this.renderTabs();
    this.handlers.onStateChange();
  }

  /** アクティブな群の印 (分割しているときだけ) を付け直す。タブの中身はアクティブな群に依存しないので触れない */
  private renderGroupSelection(): void {
    this.slots.forEach((slot, i) => {
      slot.element.classList.toggle('active', this.layout.activeGroup === i && this.layout.groupCount > 1);
    });
  }

  /** タブ (未保存の印・アクティブ) だけを描き直す (打鍵のたびに呼ぶので Monaco には触れない) */
  renderTabs(): void {
    this.renderGroupSelection();
    this.slots.forEach((slot, i) => {
      const index = i as GroupIndex;
      const group = this.layout.group(index);
      if (!group) {
        slot.tabs.innerHTML = '';
        return;
      }
      const tabId = (at: number) => `author-tab-${index}-${at}`;
      const tabs = group.tabs
        .map((path, at) => {
          const active = path === group.active;
          const doc = this.workspace?.document(path);
          const dirty = doc?.dirty === true;
          const missing = doc?.missing === true;
          const icon = TAB_ICONS[monacoLanguageFor(path)] ?? 'codicon codicon-file-code';
          const name = escapeHtml(workspaceBasename(path));
          return `
            <div class="editor-tab${active ? ' active' : ''}${dirty ? ' dirty' : ''}${missing ? ' missing' : ''}"
              data-path="${escapeHtml(path)}" data-dirty="${dirty}"${missing ? ' data-missing="true"' : ''} data-active="${active}" data-group="${index}">
              <div class="author-tab-main" role="tab" id="${tabId(at)}" tabindex="${active ? '0' : '-1'}" aria-selected="${active}" title="${escapeHtml(missing ? `${path} — ${t('author.editor.missing')}` : path)}">
                <i class="${icon} tab-icon" aria-hidden="true"></i>
                <span class="tab-filename">${name}</span>
                ${missing ? `<span class="visually-hidden">${escapeHtml(t('author.editor.missing'))}</span>` : ''}
                ${dirty ? `<span class="author-tab-dirty" title="${escapeHtml(t('author.editor.unsaved'))}" aria-label="${escapeHtml(t('author.editor.unsaved'))}">●</span>` : ''}
              </div>
              <button type="button" class="icon-btn tab-close-btn" title="${escapeHtml(t('author.editor.closeTab'))}" aria-label="${escapeHtml(`${t('author.editor.closeTab')}: ${workspaceBasename(path)}`)}"><i class="codicon codicon-close" aria-hidden="true"></i></button>
            </div>`;
        })
        .join('');
      const owned = group.tabs.map((_, at) => tabId(at)).join(' ');
      const focused =
        document.activeElement?.matches('[role="tab"]') === true && slot.tabs.contains(document.activeElement);
      slot.tabs.innerHTML = owned && `<div role="tablist" aria-owns="${owned}"></div>${tabs}`;
      for (const tab of slot.tabs.querySelectorAll<HTMLElement>('.editor-tab'))
        slot.drag.attach(tab, tab.dataset.path!);
      if (focused) this.focusSelectedTab(index);
    });
  }

  private renderSlot(slot: GroupSlot, index: GroupIndex): void {
    const group = this.layout.group(index);
    slot.element.hidden = group === undefined;
    if (!group) {
      slot.editor?.setModel(null);
      this.unmountView(slot);
      slot.element.dataset.activePath = '';
      slot.element.dataset.view = 'edit';
      return;
    }
    const path = group.active;
    const model = path ? this.models.get(path) : undefined;
    const markdown = path !== null && isMarkdownPath(path);
    const kind = documentKindFor(path ?? '');
    const definition = resolveView(kind, path ? this.layout.view(path, index, kind.defaultView) : undefined);
    const view = model ? definition.name : 'edit';
    slot.element.dataset.activePath = path ?? '';
    slot.element.dataset.view = view;

    slot.tools.innerHTML = [
      model && kind.views.length > 1
        ? `<span class="author-seg" role="group">${kind.views
            .map(
              (v) =>
                `<button type="button" class="author-seg-btn${v.name === view ? ' active' : ''}" data-action="view-${v.name}" aria-pressed="${v.name === view}">${escapeHtml(v.label())}</button>`
            )
            .join('')}</span>`
        : '',
      this.layout.groupCount > 1
        ? `<button type="button" class="icon-btn" data-action="close-group" title="${escapeHtml(t('author.editor.closeGroup'))}" aria-label="${escapeHtml(t('author.editor.closeGroup'))}"><i class="codicon codicon-close" aria-hidden="true"></i></button>`
        : '',
    ].join('');

    const custom = model !== undefined && path !== null && definition.mount !== undefined;
    slot.empty.hidden = model !== undefined;
    slot.host.hidden = model === undefined || custom;
    slot.view.hidden = !custom;
    if (!custom || slot.mounted?.path !== path || slot.mounted.view !== view) this.unmountView(slot);
    if (custom && path !== null && !slot.mounted) {
      if (definition.className) slot.view.classList.add(definition.className);
      const instance = definition.mount!({
        path,
        host: slot.view,
        workspace: this.workspace!,
        setView: (next) => this.setView(path, index, next),
        openExport: () => this.handlers.onOpenExport(path),
        importFile: (file, folder) => this.handlers.onImportFile(file, folder),
      });
      slot.mounted = { path, view, instance };
    }
    if (model && !slot.editor) {
      slot.editor = monaco.editor.create(slot.host, {
        theme: this.theme(),
        minimap: { enabled: false },
        automaticLayout: true,
        fontSize: 13,
        // 外からの文字列のドロップは下の attachExternalTextDrop が入れる (標準のドロップはコードを壊す。#1167)
        dropIntoEditor: { enabled: false },
        // 打ち終えた単語と同じ候補が出ているとき、Enter を改行にする (editor の typingAssist.ts と同じ。#1468)
        acceptSuggestionOnEnter: 'smart',
      });
      attachExternalTextDrop(slot.editor);
    }
    if (slot.editor && slot.editor.getModel() !== (model ?? null)) slot.editor.setModel(model ?? null);
    slot.editor?.updateOptions({ wordWrap: markdown ? 'on' : 'off' });
  }
}

/** 変わった所だけを 1 つの編集として当てる。`setValue` と違い、カーソルと「元に戻す」の履歴が残る (#1577) */
function applyText(model: monaco.editor.ITextModel, text: string): void {
  const before = model.getValue();
  const shorter = Math.min(before.length, text.length);
  let start = 0;
  while (start < shorter && before[start] === text[start]) start++;
  let end = 0;
  while (end < shorter - start && before[before.length - 1 - end] === text[text.length - 1 - end]) end++;
  const range = monaco.Range.fromPositions(model.getPositionAt(start), model.getPositionAt(before.length - end));
  model.pushStackElement();
  model.pushEditOperations([], [{ range, text: text.slice(start, text.length - end) }], () => null);
  model.pushStackElement();
  // 改行の種類が変わったときなど、編集では同じにならないもの
  if (model.getValue() !== text) model.setValue(text);
}
