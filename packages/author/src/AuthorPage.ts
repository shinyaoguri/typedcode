/**
 * AuthorPage - 教員向けの作問画面 (`/author`。#80 / ADR-0012、教材フォルダは #796 / ADR-0051)。
 *
 * 手元の教材フォルダ (File System Access API) を開き、エクスプローラーとタブ・分割エディタで問題の本文・初期コード・
 * ヒント・解答例・ケースのファイルを編集して保存する。フォルダ無しのメモリ上の作問はしない (ADR-0051 D6)。
 *
 * このファイルは殻: 部品 (`ui/`) と状態 (`workspace/authorWorkspace.ts`) を組み立て、実行をつなぐ。
 *
 * - 起動: 前回のフォルダの権限が `granted` ならそのまま開く。`prompt` なら「前回のフォルダを開く」を出し、
 *   クリックのハンドラの中で権限を求める
 * - 保存: Ctrl/Cmd+S とボタンで今の文書、「すべて保存」。競合は「読み直す / 上書きする / やめる」を選ばせ、失敗は
 *   理由を出して未保存のまま残す。未保存のまま離れる・言語を切り替える・別のフォルダを開くときは確かめる
 * - 解答例の確認と指摘 (#799 / #1444): 記録・進行・表示の配線は `ui/CheckCenter.ts` が持ち、ここはフォルダの切り替えを
 *   伝え、実行・サイドバー・下のパネルの口を渡すだけ。結果は画面の状態だけで、proof にも教材フォルダにも記録しない
 * - 試験の設定と書き出し (ADR-1445): 試験定義のフォーム (`ui/ExamFormView.ts`) と配布のビュー (`ui/ExportCenter.ts`) が持ち、
 *   ここは両方を行き来する口を渡すだけ
 * - 問題のコピー (#800): エクスプローラーの「別のフォルダへコピー」で、ピッカーで選んだフォルダへ問題定義と参照ファイルを
 *   保存済みの内容で写す (`workspace/problemCopy.ts`)。結果は `copy-result` のダイアログ。コピー先は覚えない
 * - 状態契約: `#author-root` に `data-workspace-state` (`welcome` / `opening` / `open`)・`data-folder-name`・
 *   `data-dirty-count`。部品の契約は各部品の冒頭を参照 (packages/author/AGENTS.md「状態契約」)
 *
 * 署名鍵 (JWK)・監督コードは配布のビューの入力欄 (`ui/ExportSecrets.ts`) にだけ置き、教材フォルダにも IndexedDB にも
 * localStorage にも書かない (ADR-0051 D7)。Monaco は proof / tracking に依らず単体で使う (authoring は proof を記録しない)。
 */

import * as monaco from 'monaco-editor';
import { DropdownMenu } from '@typedcode/app-ui/dropdown-menu';
import { DARK_MONACO_THEME } from '@typedcode/app-ui/monaco-themes';
import { THIRD_PARTY_LICENSES_URL } from '@typedcode/app-ui/third-party-licenses-path';
import { escapeHtml } from '@typedcode/shared';
import { t, getI18n } from './i18n/index.js';
import {
  ADDABLE_ROLES,
  type AddableRole,
  AuthorWorkspace,
  type IndexedExam,
  NotTextError,
  PROBLEM_DEFINITION_SUFFIX,
  problemName,
} from './workspace/authorWorkspace.js';
import {
  createMaterialFolderIn,
  isFolderPickerSupported,
  openMaterialFolderHandle,
  pickDirectoryHandle,
  pickMaterialFolder,
  resumeMaterialFolder,
  type DirectoryPicker,
  type GrantResult,
  folderNameRejection,
} from './workspace/folderAccess.js';
import { FolderHandleStore } from './workspace/folderHandleStore.js';
import { MaterialFolder } from './workspace/materialFolder.js';
import { copyProblemToFolder, isSameFolder, problemCopyBlocker } from './workspace/problemCopy.js';
import type { FixTarget } from './workspace/exportReasons.js';
import { joinPath, workspaceBasename } from './workspace/paths.js';
import {
  addPartDialog,
  assignPartDialog,
  chooseConflict,
  confirmDiscard,
  promptName,
  showCopyResult,
} from './ui/authorDialogs.js';
import { renderBetaNotice } from './ui/betaNotice.js';
import { BottomPanel } from './ui/BottomPanel.js';
import { CheckCenter } from './ui/CheckCenter.js';
import { describeCopyResult } from './ui/copyResult.js';
import { EditorArea } from './ui/EditorArea.js';
import type { GroupIndex } from './ui/editorLayout.js';
import type { FileChoice } from './ui/fileFilter.js';
import { focusExamSection } from './ui/ExamFormView.js';
import { ExplorerView } from './ui/ExplorerView.js';
import { ExportCenter } from './ui/ExportCenter.js';
import { FileCommands } from './ui/FileCommands.js';
import { runLanguageFor } from './ui/fileKinds.js';
import {
  causeMessage,
  describeNameRejection,
  describeOpError,
  describeRunMaterialsBlock,
  opMessage,
} from './ui/messages.js';
import { defaultPartName } from './ui/partNames.js';
import { QuickOpen } from './ui/QuickOpen.js';
import { SearchView } from './ui/SearchView.js';
import { TabCommands } from './ui/TabCommands.js';
import { ariaShortcut, commandFor, type CommandId, withShortcut } from './ui/shortcuts.js';
import { SideBar, type SideView } from './ui/SideBar.js';
import { WelcomeView } from './ui/WelcomeView.js';
import { type ProblemMaterialsResult, readProblemMaterials } from './verification/collectTargets.js';
import type { NonInteractiveRunner } from '@typedcode/code-runtime/non-interactive';
// 実行系は重い (Wasmer/xterm) ので**初回実行時に動的 import** する (型のみ静的)。
import type { CodeExecutionController } from '@typedcode/code-runtime/execution';
import type { CTerminal } from '@typedcode/code-runtime/terminal';

/** ウィンドウに戻ってから、フォルダを読み直すまで待つ時間 */
const FOCUS_REFRESH_DELAY_MS = 200;

export type WorkspaceState = 'welcome' | 'opening' | 'open';

export class AuthorPage {
  private readonly root: HTMLElement;
  private readonly settings = new DropdownMenu('AuthorSettings');
  private readonly store = new FolderHandleStore();
  private workspace: AuthorWorkspace | null = null;
  private unsubscribeWorkspace: (() => void) | null = null;
  private welcome!: WelcomeView;
  private explorer!: ExplorerView;
  private area: EditorArea | null = null;
  /** 前回のフォルダの権限を求める関数 (`needs-permission` のとき)。クリックの中で呼ぶ */
  private pendingGrant: (() => Promise<GrantResult>) | null = null;
  /** 確かめた上で離れるとき (言語の切り替え) は beforeunload の確認を出さない */
  private skipUnloadConfirm = false;
  /** フォルダを開く操作の通し番号 (後から始めた操作が勝つ。起動時の再開と競合させない) */
  private openSeq = 0;
  private focusRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  /** 直前のアクティブな文書 (試験定義を開いたら書き出しの対象にする) */
  private lastActivePath: string | null = null;
  private exec: CodeExecutionController | null = null;
  private terminal: CTerminal | null = null;
  /** 解答例の確認と指摘 (#799 / #1444)。ターミナルの実行との排他は `checks.run` が持つ (executor を共有するため) */
  private checks!: CheckCenter;
  /** 試験定義の選択・書き出せない理由・書き出し (ADR-1445) */
  private exports!: ExportCenter;
  /** 下のパネル (指摘 / ターミナル / テスト結果) と、左のサイドバー (教材 / 検索 / 解答例の確認 / 書き出し) */
  private bottom!: BottomPanel;
  private sideBar!: SideBar;
  private search!: SearchView;
  private quickOpen!: QuickOpen;
  /** 開いたことのある文書 (最近の順。ファイル名で開くの並びに使う) */
  private recentPaths: string[] = [];
  /** 開いている教材フォルダのハンドル (コピー先が同じフォルダかを調べる。#800) */
  private folderHandle: FileSystemDirectoryHandle | null = null;
  /** 次にフォルダのピッカーを開いたときの結果の差し替え (dev フックだけが入れる。1 回使ったら戻る) */
  private nextPickedDirectory: FileSystemDirectoryHandle | null = null;

  constructor(root: HTMLElement) {
    this.root = root;
  }

  private get monacoTheme(): string {
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'vs' : DARK_MONACO_THEME;
  }

  mount(): void {
    this.root.innerHTML = this.render();
    renderBetaNotice(this.root);
    this.welcome = new WelcomeView({
      onOpen: () => void this.handleOpenFolder(),
      onCreate: () => void this.handleCreateFolder(),
      onResume: () => void this.handleResume(),
    });
    const files = new FileCommands({
      explorer: () => this.explorer,
      workspace: () => this.workspace,
      openFile: (path) => this.openFile(path),
      notify: (text, kind, id, undo) => this.showNotice(text, kind, id, undo),
      clearFailure: () => this.clearFailure(),
      newProblem: (folder) => void this.handleNewProblem(folder),
      newExam: (folder) => void this.handleNewExam(folder),
      refresh: () => void this.handleRefresh(),
      addPart: (path) => void this.handleAddPart(path),
      assignPart: (path) => void this.handleAssignPart(path),
      verify: (path) => void this.checks.run.verify(path),
      copyProblem: (path) => void this.handleCopyProblem(path),
    });
    this.explorer = new ExplorerView({
      onMenu: (targets, x, y) => files.showMenu(targets, x, y),
      onRename: (target) => files.rename(target),
      onDelete: (targets) => void files.delete(targets),
      onCopy: (targets) => files.copy(targets, false),
      onCut: (targets) => files.copy(targets, true),
      onPaste: () => void files.paste(),
      onMove: (targets, folder) => void files.move(targets, folder),
      onImport: (dropped, folder) => void files.importFiles(dropped, folder),
      onUndo: () => void files.undo(),
      onOpenFile: (path) => void this.openFile(path),
      onNewProblem: () => void this.handleNewProblem(this.explorer.currentFolder),
      onNewExam: () => void this.handleNewExam(this.explorer.currentFolder),
      onNewFile: () => void files.create(this.explorer.currentFolder, 'new-file'),
      onNewFolder: () => void files.create(this.explorer.currentFolder, 'new-folder'),
      onRefresh: () => void this.handleRefresh(),
      onOpenOther: () => void this.handleOpenFolder(),
      onAddPart: (path) => void this.handleAddPart(path),
      onAssignPart: (path) => void this.handleAssignPart(path),
      onCopyProblem: (path) => void this.handleCopyProblem(path),
      onVerify: (path) => void this.checks.run.verify(path),
    });
    this.checks = new CheckCenter({
      explorer: this.explorer,
      checksStatus: this.el('author-sb-checks') as HTMLButtonElement,
      findingsStatus: this.el('author-sb-findings') as HTMLButtonElement,
      revealPanel: (view) => this.bottom.show(view),
      revealChecks: () => this.sideBar.show('checks'),
      setFindingCount: (count) => this.bottom?.setIssueCount(count),
      onFindingsChange: () => this.exports.refresh(),
      openFile: (path) => void this.openFile(path),
      terminalRunning: () => this.exec?.running ?? false,
      setRunEnabled: (enabled) => {
        (this.el('author-run-btn') as HTMLButtonElement).disabled = !enabled;
      },
    });
    this.exports = new ExportCenter({
      root: this.el('author-shell'),
      examFindings: (path) => this.checks.examFindings(path),
      openTarget: (target) => void this.openFixTarget(target),
      saveAll: () => void this.saveAll(),
      newExam: () => void this.handleNewExam(),
      onTargetChange: (exam) => this.renderExamStatus(exam),
    });
    this.search = new SearchView({
      files: () => this.workspace?.index.files ?? [],
      read: async (path) => (await this.workspace?.searchableText(path)) ?? null,
      isDirty: (path) => this.workspace?.document(path)?.dirty === true,
      open: (path, match) => {
        void this.openFile(path).then(() => {
          if (this.area?.activePath === path) this.area.selectRange(match);
        });
      },
      replace: (paths, edit) => files.replaceText(paths, edit),
    });
    this.quickOpen = new QuickOpen({
      choices: () => this.fileChoices(),
      open: (path) => void this.openFile(path).then(() => this.area?.focusActive()),
    });
    const tabs = new TabCommands({
      area: () => this.area,
      workspace: () => this.workspace,
      revealInExplorer: (path) => {
        this.sideBar.show('explorer');
        this.explorer.reveal(path);
      },
      notify: (text, kind, id) => this.showNotice(text, kind, id),
    });
    this.area = new EditorArea(
      {
        onStateChange: () => this.onEditorStateChange(),
        onRequestClose: (path, group, keepFocus) => void tabs.close([path], group, keepFocus),
        onTabMenu: (path, group, x, y) => tabs.showMenu(path, group, x, y),
        onRequestCloseGroup: (group) => void this.handleCloseGroup(group),
        onOpenExport: (path) => {
          this.exports.select(path);
          this.sideBar.show('export');
          this.exports.view.focusSelected();
        },
        onImportFile: (file, folder) => files.importFile(file, folder),
      },
      () => this.monacoTheme
    );
    this.el('author-welcome-slot').replaceWith(this.welcome.element);
    this.el('author-explorer-slot').replaceWith(this.explorer.element);
    this.el('author-groups-slot').replaceWith(this.area.element);
    this.el('author-search-slot').replaceWith(this.search.element);
    this.el('author-shell').append(this.quickOpen.element);
    this.el('author-checks-slot').replaceWith(this.checks.view.element);
    this.el('author-export-slot').replaceWith(this.exports.view.element);
    const terminalWrap = document.createElement('div');
    terminalWrap.className = 'author-terminal-wrap';
    terminalWrap.id = 'author-terminal-wrap';
    terminalWrap.innerHTML = '<div class="author-terminal" id="author-terminal"></div>';
    this.bottom = new BottomPanel(
      { issues: this.checks.issues.element, terminal: terminalWrap, verify: this.checks.panel.element },
      (view) => this.onBottomShown(view)
    );
    this.el('author-bottom-slot').replaceWith(this.bottom.element);
    this.sideBar = new SideBar(
      this.el('author-workspace'),
      {
        explorer: { button: this.el('author-view-explorer') as HTMLButtonElement, element: this.explorer.element },
        search: { button: this.el('author-view-search') as HTMLButtonElement, element: this.search.element },
        checks: { button: this.el('author-view-checks') as HTMLButtonElement, element: this.checks.view.element },
        export: { button: this.el('author-view-export') as HTMLButtonElement, element: this.exports.view.element },
      },
      (view) => this.onSideShown(view)
    );
    // 停止はターミナルの実行中だけ押せる (#820)
    (this.el('author-stop-btn') as HTMLButtonElement).disabled = true;
    this.wire();
    this.welcome.setPickerSupported(isFolderPickerSupported());
    this.renderExamStatus(undefined);
    void this.start();
  }

  private el(id: string): HTMLElement {
    return this.root.querySelector<HTMLElement>(`#${id}`)!;
  }

  // ==========================================================================
  // フォルダを開く
  // ==========================================================================

  private setState(state: WorkspaceState): void {
    this.root.dataset.workspaceState = state;
    this.welcome.element.hidden = state === 'open';
    this.el('author-workspace').hidden = state !== 'open';
    this.welcome.setBusy(state === 'opening');
    this.sideBar.setEnabled(state === 'open');
    for (const id of ['author-quick-open-btn', 'author-toggle-sidebar', 'author-toggle-panel']) {
      this.el(id).hidden = state !== 'open';
    }
  }

  /** ページを開いたとき: 前回のフォルダで再開を試みる */
  private async start(): Promise<void> {
    this.setState('opening');
    const seq = this.openSeq;
    let result: Awaited<ReturnType<typeof resumeMaterialFolder>>;
    try {
      result = await resumeMaterialFolder(this.store);
    } catch {
      result = { status: 'none' };
    }
    // 再開を待つ間に別のフォルダを開き始めていたら何もしない
    if (seq !== this.openSeq) return;
    switch (result.status) {
      case 'opened':
        await this.openFolder(result.folder);
        return;
      case 'needs-permission':
        this.pendingGrant = result.grant;
        this.welcome.showResume(result.name);
        break;
      case 'unavailable':
        await this.forgetFolder();
        this.showUnavailable(result.name, result.reason);
        break;
      default:
        break;
    }
    this.setState('welcome');
  }

  private showUnavailable(name: string, reason: 'denied' | 'missing' | 'error'): void {
    const key =
      reason === 'denied'
        ? 'author.welcome.unavailableDenied'
        : reason === 'missing'
          ? 'author.welcome.unavailableMissing'
          : 'author.welcome.unavailableError';
    this.welcome.showMessage(t(key, { name }), reason);
  }

  private async forgetFolder(): Promise<void> {
    try {
      await this.store.clear();
    } catch {
      /* 覚えている場所を消せなくても、開き直せばよい */
    }
  }

  /** 別のフォルダに移る前に未保存の変更を確かめる。進めるなら true */
  private async confirmLeaveFolder(): Promise<boolean> {
    const dirty = this.workspace?.dirtyCount() ?? 0;
    if (dirty === 0) return true;
    return confirmDiscard(t('author.dialogs.unsavedBody', { n: dirty }));
  }

  private async handleOpenFolder(): Promise<void> {
    if (!(await this.confirmLeaveFolder())) return;
    const result = await pickMaterialFolder({ store: this.store, showDirectoryPicker: this.takePicker() });
    switch (result.status) {
      case 'opened':
        await this.openFolder(result.folder);
        return;
      case 'unsupported':
        this.welcome.setPickerSupported(false);
        return;
      case 'failed':
        this.reportOpenFailure(result.cause);
        return;
      default:
        return;
    }
  }

  private async handleCreateFolder(): Promise<void> {
    if (!(await this.confirmLeaveFolder())) return;
    const parent = await pickDirectoryHandle(this.takePicker());
    if (parent.status === 'unsupported') {
      this.welcome.setPickerSupported(false);
      return;
    }
    if (parent.status === 'failed') {
      this.reportOpenFailure(parent.cause);
      return;
    }
    if (parent.status !== 'picked') return;
    let folder: MaterialFolder | null = null;
    await promptName({
      dialogName: 'create-folder',
      title: t('author.welcome.createTitle'),
      label: t('author.welcome.createLabel'),
      validate: (value) => {
        const rejection = folderNameRejection(value);
        return rejection && describeNameRejection(rejection);
      },
      submit: async (name) => {
        const created = await createMaterialFolderIn(parent.handle, name, this.store);
        switch (created.status) {
          case 'opened':
            folder = created.folder;
            return null;
          case 'exists':
            return t('author.welcome.createExists', { name: created.name });
          case 'invalid-name':
            return describeNameRejection(created.rejection);
          case 'failed':
            return t('author.welcome.openFailed', { message: causeMessage(created.cause) });
        }
      },
    });
    if (folder) await this.openFolder(folder);
  }

  /** 「前回のフォルダを開く」(クリックのハンドラの中で権限を求める) */
  private async handleResume(): Promise<void> {
    const grant = this.pendingGrant;
    if (!grant) return;
    const result = await grant();
    if (result.status === 'opened') {
      this.pendingGrant = null;
      this.welcome.showResume(null);
      await this.openFolder(result.folder);
      return;
    }
    this.pendingGrant = null;
    this.welcome.showResume(null);
    await this.forgetFolder();
    this.showUnavailable(result.name, result.reason);
  }

  private reportOpenFailure(cause: unknown): void {
    const message = t('author.welcome.openFailed', { message: causeMessage(cause) });
    if (this.workspace) this.showNotice(message, 'error');
    else this.welcome.showMessage(message, 'open-failed');
  }

  /** ハンドルを教材フォルダとして開き、覚える (dev フックがピッカーの代わりに OPFS のハンドルを渡す) */
  async openFolderHandle(handle: FileSystemDirectoryHandle): Promise<void> {
    const result = await openMaterialFolderHandle(handle, this.store);
    if (result.status !== 'opened') throw new Error(`open failed: ${result.status}`);
    await this.openFolder(result.folder);
  }

  /**
   * 次にフォルダのピッカーを開いたとき、ピッカーを出さずにこのハンドルを選んだことにする (dev フックが OPFS のハンドルを
   * 渡す。1 回使ったら元に戻る。null で取り消す)
   */
  setNextPickedDirectory(handle: FileSystemDirectoryHandle | null): void {
    this.nextPickedDirectory = handle;
  }

  /** 差し替えがあればそれを返すピッカー (無ければ undefined = 本物のピッカー) */
  private takePicker(): DirectoryPicker | undefined {
    const handle = this.nextPickedDirectory;
    if (!handle) return undefined;
    this.nextPickedDirectory = null;
    return async () => handle;
  }

  /** 開いている文書の状態 (dev フックが E2E に返す) */
  documentState(path: string): { path: string; savedText: string; text: string; dirty: boolean } | null {
    const doc = this.workspace?.document(path);
    return doc ? { path: doc.path, savedText: doc.savedText, text: doc.text, dirty: doc.dirty } : null;
  }

  /** 検証の実行の入口を差し替える (dev フックが偽物を渡す。null で実物に戻す。#799) */
  setVerificationRunner(runner: NonInteractiveRunner | null): void {
    this.checks.setRunner(runner);
  }

  /** 開いた (権限のある) フォルダで作業画面にする */
  private async openFolder(folder: MaterialFolder): Promise<void> {
    const seq = ++this.openSeq;
    this.setState('opening');
    const workspace = new AuthorWorkspace(folder);
    try {
      await workspace.refresh();
    } catch (cause) {
      if (seq !== this.openSeq) return;
      this.setState(this.workspace ? 'open' : 'welcome');
      this.reportOpenFailure(cause);
      return;
    }
    // 読み込む間に別のフォルダを開き始めていたら、こちらは捨てる
    if (seq !== this.openSeq) return;
    this.unsubscribeWorkspace?.();
    this.workspace = workspace;
    this.folderHandle = folder.handle;
    this.unsubscribeWorkspace = workspace.onChange((change) => {
      if (change.kind === 'index') this.renderExplorer();
      if (change.kind === 'moved') {
        this.recentPaths = this.recentPaths.map((path) => (path === change.from ? change.to : path));
      }
      this.onEditorStateChange();
      this.search.refresh();
    });
    this.area?.setWorkspace(workspace);
    this.checks.setWorkspace(workspace);
    this.exports.setWorkspace(workspace);
    this.recentPaths = [];
    this.search.reset();
    this.root.dataset.folderName = workspace.folderName;
    this.welcome.showMessage(null);
    this.showNotice(null);
    this.renderExplorer();
    this.setState('open');
  }

  // ==========================================================================
  // エクスプローラーと文書
  // ==========================================================================

  /**
   * 「フォルダを読み直す」: 一覧・定義・開いている未編集の文書 (#1510) に加えて、確かめた内容・ケースの中身の、画面の外での
   * 変更も拾う (#1444)
   */
  private async handleRefresh(): Promise<void> {
    try {
      await this.workspace?.refresh();
      await this.checks.reload();
      this.search.refresh();
    } catch (cause) {
      this.reportOpenFailure(cause);
    }
  }

  /**
   * ほかのアプリから戻ってきた: 外での変更を拾う (#1510)。戻るためのクリックが押している最中に一覧を描き直すと、
   * 押した行が無くなって click が届かないので、少し待つ。フォルダが消えた・権限が無くなったことは、次の操作で知らせる
   */
  private scheduleFocusRefresh(): void {
    if (this.focusRefreshTimer !== null) clearTimeout(this.focusRefreshTimer);
    this.focusRefreshTimer = setTimeout(() => {
      this.focusRefreshTimer = null;
      if (this.root.dataset.workspaceState !== 'open') return;
      void (async () => {
        await this.workspace?.refresh();
        await this.checks.reload();
      })().catch(() => undefined);
    }, FOCUS_REFRESH_DELAY_MS);
  }

  private renderExplorer(): void {
    const workspace = this.workspace;
    if (!workspace) return;
    this.explorer.render(workspace.index, workspace.folderName, this.area?.activePath ?? null);
    this.el('author-sb-count').textContent = String(workspace.index.problems.length);
    this.el('author-sb-folder').textContent = workspace.folderName;
    this.el('author-quick-open-name').textContent = workspace.folderName;
  }

  /** 部品の状態が変わったとき (アクティブな文書・未保存の印) */
  private onEditorStateChange(): void {
    if (!this.area) return; // EditorArea の生成中
    const dirty = this.workspace?.dirtyCount() ?? 0;
    this.root.dataset.dirtyCount = String(dirty);
    const active = this.area.activePath;
    if (active !== this.lastActivePath) {
      this.lastActivePath = active;
      if (active) this.recentPaths = [active, ...this.recentPaths.filter((path) => path !== active)];
      // 開いている試験定義が書き出しの既定の対象
      if (active && this.workspace?.exam(active)) this.exports.select(active);
    }
    this.explorer.setActive(active);
    const hasActive = active !== null;
    (this.el('author-save-btn') as HTMLButtonElement).disabled = !hasActive;
    (this.el('author-save-all-btn') as HTMLButtonElement).disabled = dirty === 0;
    (this.el('author-split-btn') as HTMLButtonElement).disabled = !hasActive || this.area.layout.groupCount > 1;
  }

  private async openFile(path: string): Promise<void> {
    const opened = await this.area?.open(path);
    if (opened && !opened.ok) {
      const text =
        opened.cause instanceof NotTextError
          ? t('author.notices.notText', { path })
          : t('author.notices.openFailed', { path, message: causeMessage(opened.cause) });
      this.showNotice(text, 'error', 'open-failed');
    } else {
      this.clearFailure();
    }
  }

  /** ファイル名で開くの候補: 最近開いた順 (今のファイルは最近のうちの最後)、続けて残りのファイル */
  private fileChoices(): FileChoice[] {
    const { files = [], problems = [] } = this.workspace?.index ?? {};
    const active = this.area?.activePath;
    const recent = this.recentPaths.filter((path) => path !== active && files.includes(path));
    if (active && files.includes(active)) recent.push(active);
    const titles = new Map(
      problems.map((problem) => [problem.path, problem.status === 'ok' ? problemName(problem) : ''])
    );
    return [...new Set([...recent, ...files])].map((path) => {
      const title = titles.get(path);
      return title ? { path, title } : { path };
    });
  }

  /** 配布のビューから、直す場所を開く。`section` があれば試験の設定のその節 */
  private async openFixTarget({ path, section }: FixTarget): Promise<void> {
    await this.openFile(path);
    if (section && this.area?.activePath === path) focusExamSection(this.area.showActive('form'), section);
  }

  private async handleCloseGroup(group: GroupIndex): Promise<void> {
    const area = this.area;
    if (!area) return;
    const dirty = area.pathsOnlyIn(group).filter((path) => this.workspace?.document(path)?.dirty === true);
    if (dirty.length > 0) {
      const ok = await confirmDiscard(t('author.dialogs.unsavedBody', { n: dirty.length }));
      if (!ok) return;
    }
    area.closeGroup(group);
  }

  // ==========================================================================
  // 保存
  // ==========================================================================

  /** 文書を保存する。競合なら選ばせ、失敗なら理由を出して未保存のまま残す */
  private async saveDocument(path: string, overwrite = false): Promise<void> {
    const workspace = this.workspace;
    if (!workspace) return;
    const result = await workspace.save(path, { overwrite });
    if (result.status === 'saved') {
      this.showNotice(t('author.notices.saved', { path: result.path }), 'info', 'saved');
      return;
    }
    if (result.status === 'failed') {
      this.showNotice(
        t('author.notices.saveFailed', { path: result.path, message: causeMessage(result.cause) }),
        'error',
        'save-failed'
      );
      return;
    }
    const choice = await chooseConflict(result.path, result.reason);
    if (choice === 'overwrite') {
      await this.saveDocument(path, true);
    } else if (choice === 'reload') {
      const reloaded = await workspace.reload(path);
      if (!reloaded.ok) {
        this.showNotice(
          t('author.notices.reloadFailed', { path: reloaded.path, message: causeMessage(reloaded.cause) }),
          'error',
          'reload-failed'
        );
      }
    }
  }

  private async saveActive(): Promise<void> {
    const path = this.area?.activePath;
    if (path) await this.saveDocument(path);
  }

  private async saveAll(): Promise<void> {
    for (const path of this.workspace?.dirtyPaths() ?? []) await this.saveDocument(path);
  }

  // ==========================================================================
  // 問題の操作
  // ==========================================================================

  /** `folder` (根は空文字) を始めから名前に入れておく。消せば別の所にも作れる */
  private async handleNewProblem(folder: string): Promise<void> {
    const workspace = this.workspace;
    if (!workspace) return;
    let path = '';
    const created = await promptName({
      dialogName: 'new-problem',
      title: t('author.dialogs.newProblemTitle'),
      label: t('author.dialogs.newProblemLabel'),
      initial: joinPath(folder, ''),
      validate: (name) => opMessage(workspace.newProblemPath(name)),
      submit: async (name) => {
        const result = await workspace.createProblem(name);
        if (result.ok) path = result.path;
        return opMessage(result);
      },
    });
    if (!created) return;
    this.clearFailure();
    // 作った本文を開く
    await this.openFile(`${path.slice(0, -PROBLEM_DEFINITION_SUFFIX.length)}.md`);
  }

  private async handleNewExam(folder = ''): Promise<void> {
    const workspace = this.workspace;
    if (!workspace) return;
    let path = '';
    const created = await promptName({
      dialogName: 'new-exam',
      title: t('author.exam.newExamTitle'),
      label: t('author.exam.newExamLabel'),
      initial: joinPath(folder, ''),
      validate: (name) => opMessage(workspace.newExamPath(name)),
      submit: async (name) => {
        const result = await workspace.createExam(name);
        if (result.ok) path = result.path;
        return opMessage(result);
      },
    });
    if (!created) return;
    this.clearFailure();
    await this.openFile(path);
  }

  /** 問題に足せる役割 (初期コードとケースは 1 つまで) */
  private addableRoles(problemPath: string): AddableRole[] {
    const problem = this.workspace?.problem(problemPath);
    if (problem?.status !== 'ok') return [];
    return ADDABLE_ROLES.filter((role) => {
      if (role === 'starter') return problem.definition.starter === undefined;
      if (role === 'cases') return problem.definition.cases === undefined;
      return true;
    });
  }

  private async handleAddPart(problemPath: string): Promise<void> {
    const workspace = this.workspace;
    const problem = workspace?.problem(problemPath);
    if (!workspace || problem?.status !== 'ok') return;
    const words = {
      starter: t('author.partWords.starter'),
      hint: t('author.partWords.hint'),
      solution: t('author.partWords.solution'),
      material: t('author.partWords.material'),
    };
    let path = '';
    const added = await addPartDialog({
      roles: this.addableRoles(problemPath),
      defaultName: (role) =>
        defaultPartName({ problemPath: problem.path, role, words, parts: problem.parts, files: workspace.index.files }),
      validate: (name) => opMessage(workspace.newPartPath(problem.path, name)),
      submit: async (role, name) => {
        const result = await workspace.addPart(problem.path, role, name);
        if (result.ok) path = result.path;
        return opMessage(result);
      },
    });
    if (!added) return;
    this.clearFailure();
    await this.openFile(path);
  }

  private async handleAssignPart(problemPath: string): Promise<void> {
    const workspace = this.workspace;
    const problem = workspace?.problem(problemPath);
    if (!workspace || problem?.status !== 'ok') return;
    const files = workspace.index.files.filter((file) => file !== problem.path);
    const chosen = await assignPartDialog({ roles: this.addableRoles(problemPath), files });
    if (!chosen) return;
    const result = await workspace.assignPart(problem.path, chosen.role, chosen.path);
    if (result.ok) this.clearFailure();
    else this.showNotice(describeOpError(result.error), 'error', 'op-failed');
  }

  /**
   * 問題を参照ファイルごと別の教材フォルダへコピーする (#800 / ADR-0051 Decision 8)。未保存の編集があればピッカーを
   * 開かずに知らせる。コピー先は「前回のフォルダ」として覚えない (今開いている教材フォルダはそのまま)。
   */
  private async handleCopyProblem(problemPath: string): Promise<void> {
    const workspace = this.workspace;
    const current = this.folderHandle;
    if (!workspace || !current) return;
    // ピッカーはクリックの中で開く必要があるので、ここまで await を挟まない
    const blocker = problemCopyBlocker(workspace, problemPath);
    if (blocker?.status === 'unknown-problem') {
      this.showNotice(describeOpError({ kind: 'unknown-problem', path: blocker.path }), 'error', 'op-failed');
      return;
    }
    if (blocker) {
      await showCopyResult(describeCopyResult(blocker, ''));
      return;
    }
    const picked = await pickDirectoryHandle(this.takePicker());
    if (picked.status === 'unsupported') {
      this.showNotice(t('author.copyProblem.unsupported'), 'error', 'op-failed');
      return;
    }
    if (picked.status === 'failed') {
      this.reportOpenFailure(picked.cause);
      return;
    }
    if (picked.status !== 'picked') return;
    const destination = picked.handle;
    if ((await isSameFolder(current, destination)) === true) {
      await showCopyResult(describeCopyResult({ status: 'same-folder' }, destination.name));
      return;
    }
    const outcome = await copyProblemToFolder(workspace, problemPath, new MaterialFolder(destination));
    if (outcome.status === 'unknown-problem') {
      this.showNotice(describeOpError({ kind: 'unknown-problem', path: outcome.path }), 'error', 'op-failed');
      return;
    }
    await showCopyResult(describeCopyResult(outcome, destination.name));
  }

  /** 前の操作の失敗の知らせを消す (次の操作が済んだ後まで残さない。#1511) */
  private clearFailure(): void {
    if (['op-failed', 'open-failed'].includes(this.el('author-notice').dataset.notice ?? '')) this.showNotice(null);
  }

  /** ツールバーの知らせ。`id` は状態契約の `data-notice` (E2E 用)。`undo` があれば「元に戻す」を付ける (#1508) */
  private showNotice(text: string | null, kind: 'info' | 'error' = 'info', id = '', undo?: () => void): void {
    const notice = this.el('author-notice');
    notice.textContent = text ?? '';
    if (undo) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'author-notice-action';
      button.dataset.action = 'undo';
      button.textContent = t('author.fileMenu.undo');
      button.addEventListener('click', undo);
      notice.append(' ', button);
    }
    notice.hidden = text === null;
    notice.classList.toggle('author-notice-error', kind === 'error');
    notice.dataset.notice = text === null ? '' : id;
  }

  // ==========================================================================
  // 配線とクロム
  // ==========================================================================

  private wire(): void {
    // 保存・分割・実行・ターミナル。
    this.el('author-save-btn').addEventListener('click', () => void this.saveActive());
    this.el('author-save-all-btn').addEventListener('click', () => void this.saveAll());
    this.el('author-split-btn').addEventListener('click', () => this.area?.split());
    this.el('author-run-btn').addEventListener('click', () => void this.handleRun());
    this.el('author-stop-btn').addEventListener('click', () => this.handleStop());
    this.el('author-term-toggle').addEventListener('click', () => {
      this.bottom.show(this.bottom.view === 'terminal' ? null : 'terminal');
    });

    this.el('author-quick-open-btn').addEventListener('click', () => this.quickOpen.show());
    this.el('author-toggle-sidebar').addEventListener('click', () => this.toggleSideBar());
    this.el('author-toggle-panel').addEventListener('click', () => this.togglePanel());

    // キーの割り当て (Monaco の中でも外でも)。capture で Monaco より先に受ける
    document.addEventListener(
      'keydown',
      (e) => {
        const command = commandFor(e);
        if (!command || this.root.dataset.workspaceState !== 'open') return;
        e.preventDefault();
        // ダイアログが出ている間は、後ろの画面を動かさない
        const modal = document.querySelector('.modal-overlay:not(.hidden)') !== null;
        if (modal && command !== 'save' && command !== 'save-all') return;
        e.stopPropagation();
        this.runCommand(command);
      },
      true
    );

    // 未保存のまま離れるときは確かめる。
    window.addEventListener('beforeunload', (e) => {
      if (this.skipUnloadConfirm || (this.workspace?.dirtyCount() ?? 0) === 0) return;
      e.preventDefault();
      e.returnValue = '';
    });

    window.addEventListener('focus', () => this.scheduleFocusRefresh());

    // 取り込めない所にファイルを落としても、ブラウザがそのファイルを開いて画面を離れないようにする (#1509)
    for (const type of ['dragover', 'drop'] as const) {
      window.addEventListener(type, (e) => {
        if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'none';
      });
    }

    // アプリ設定: テーマ / 言語。
    this.settings.initialize({ buttonId: 'settings-btn', dropdownId: 'settings-dropdown' });
    this.el('author-theme-toggle').addEventListener('click', () => {
      this.settings.close();
      this.toggleTheme();
    });
    this.el('author-lang-toggle').addEventListener('click', () => {
      this.settings.close();
      void this.toggleLocale();
    });
  }

  private runCommand(command: CommandId): void {
    const commands: Record<CommandId, () => void> = {
      save: () => void this.saveActive(),
      'save-all': () => void this.saveAll(),
      split: () => this.area?.split(),
      'quick-open': () => this.quickOpen.show(),
      'view-explorer': () => {
        this.sideBar.show('explorer');
        this.explorer.focus();
      },
      'view-search': () => {
        const selected = this.area?.selectedText;
        this.sideBar.show('search');
        this.search.focus(selected);
      },
      'view-replace': () => {
        const selected = this.area?.selectedText;
        this.sideBar.show('search');
        this.search.showReplace(selected);
      },
      'toggle-sidebar': () => this.toggleSideBar(),
      'toggle-panel': () => this.togglePanel(),
    };
    commands[command]();
  }

  private toggleSideBar(): void {
    this.sideBar.toggle();
    this.keepFocus();
  }

  private togglePanel(): void {
    this.bottom.toggle();
    this.keepFocus();
  }

  /** フォーカスのあった所を閉じたら、エディタへ移す */
  private keepFocus(): void {
    if (document.activeElement === null || document.activeElement === document.body) this.area?.focusActive();
  }

  /** サイドバーのビューが切り替わった (null = 閉じた) */
  private onSideShown(view: SideView | null): void {
    this.setPressed('author-toggle-sidebar', view !== null);
    if (view === 'search') this.search.focus();
  }

  private setPressed(id: string, pressed: boolean): void {
    const button = this.el(id);
    button.classList.toggle('active', pressed);
    button.setAttribute('aria-pressed', String(pressed));
  }

  /** 下のパネルが切り替わった (null = 閉じた)。ターミナルを出したら fit して xterm を再計算する */
  private onBottomShown(view: 'issues' | 'terminal' | 'verify' | null): void {
    const terminalShown = view === 'terminal';
    this.setPressed('author-term-toggle', terminalShown);
    this.setPressed('author-toggle-panel', view !== null);
    if (terminalShown && this.terminal) setTimeout(() => this.terminal?.fit(), 0);
  }

  /** 実行系 (Wasmer C executor + xterm) を初回のみ動的 import で用意する。 */
  private async ensureRuntime(): Promise<{ exec: CodeExecutionController; terminal: CTerminal }> {
    if (this.exec && this.terminal) return { exec: this.exec, terminal: this.terminal };
    const [{ CodeExecutionController }, { CTerminal }] = await Promise.all([
      import('@typedcode/code-runtime/execution'),
      import('@typedcode/code-runtime/terminal'),
    ]);
    const terminal = new CTerminal(this.el('author-terminal'));
    const exec = new CodeExecutionController({ translate: (key, params) => t(`notifications.${key}`, params) });
    exec.setTerminal(terminal);
    const runBtn = this.el('author-run-btn') as HTMLButtonElement;
    const stopBtn = this.el('author-stop-btn') as HTMLButtonElement;
    exec.setCallbacks({
      onRunStart: () => {
        runBtn.disabled = true;
        runBtn.innerHTML = `<i class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></i> ${escapeHtml(t('author.run.running'))}`;
        stopBtn.disabled = false;
      },
      onRunEnd: () => {
        runBtn.disabled = false;
        runBtn.innerHTML = `<i class="codicon codicon-play" aria-hidden="true"></i> ${escapeHtml(t('author.run.label'))}`;
        stopBtn.disabled = true;
        // 停止 (abort) は run の promise の終わりを待たずに onRunEnd を呼ぶので、ここで排他を外す (#820)
        this.checks.run.endTerminal();
      },
      onNotification: (m) => terminal.writeLine(m),
      onShowClangLoading: () => terminal.writeInfo(t('author.run.compilerLoading')),
      onUpdateClangStatus: (m) => terminal.writeInfo(m),
    });
    this.exec = exec;
    this.terminal = terminal;
    return { exec, terminal };
  }

  /** アクティブなコードの文書の今のテキストを、拡張子の言語で editor と同じ実行系で動かす。 */
  private async handleRun(): Promise<void> {
    // 検証の実行中は executor を共有しているので走らせない (#799)
    const release = this.checks.run.beginTerminal();
    if (!release) {
      this.showNotice(t('author.verify.runBlocked'), 'error', 'run-blocked');
      return;
    }
    // 排他は「run が終わった (onRunEnd)」か「この呼び出しが戻った」の早い方で外す
    try {
      const path = this.area?.activePath ?? null;
      const doc = path ? this.workspace?.document(path) : undefined;
      this.bottom.show('terminal');
      let runtime: { exec: CodeExecutionController; terminal: CTerminal };
      try {
        runtime = await this.ensureRuntime();
      } catch (error) {
        console.error('[author] runtime load failed:', error);
        this.showNotice(t('author.run.loadFailed'), 'error', 'run-load-failed');
        return;
      }
      const { exec, terminal } = runtime;
      terminal.clear();
      terminal.fit();
      if (!path || !doc) {
        terminal.writeLine(t('author.editor.runNoFile'));
        return;
      }
      const filename = workspaceBasename(path);
      // 教材のある問題の初期コード・解答例は、教材を入力ファイルにして走らせる (#1256。検証と同じ読み方)
      const materials = await this.materialsForCode(path);
      if (materials && !materials.ok) {
        terminal.writeLine(describeRunMaterialsBlock(materials.reason));
        return;
      }
      const inputFiles = materials?.ok && materials.files.length > 0 ? materials.files : undefined;
      await exec.run({
        language: runLanguageFor(path),
        filename,
        code: doc.text,
        ...(inputFiles ? { inputFiles } : {}),
      });
    } finally {
      release();
    }
  }

  /**
   * 実行するファイルを初期コードか解答例に持つ問題の教材 (#1256)。教材の無い・問題に属さないファイルは undefined。
   * 複数の問題が同じファイルを使うときは、教材を持つ最初の問題 (パス順)
   */
  private async materialsForCode(path: string): Promise<ProblemMaterialsResult | undefined> {
    const workspace = this.workspace;
    if (!workspace) return undefined;
    const target = path.normalize('NFC');
    const problem = workspace.index.problems.find(
      (entry) =>
        entry.status === 'ok' &&
        entry.parts.some((part) => part.role === 'material') &&
        entry.parts.some(
          (part) => (part.role === 'starter' || part.role === 'solution') && part.path?.normalize('NFC') === target
        )
    );
    if (problem?.status !== 'ok') return undefined;
    return readProblemMaterials(problem, { readBytes: (file) => workspace.readCurrentBytes(file) });
  }

  /** ターミナルの実行を止める (学生側の停止と同じ `CodeExecutionController.abort`。#820) */
  private handleStop(): void {
    this.exec?.abort();
  }

  private toggleTheme(): void {
    const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('typedcode-theme', next);
    } catch {
      /* ignore */
    }
    monaco.editor.setTheme(this.monacoTheme);
  }

  /**
   * 言語を切り替えてページを読み直す (クロムを作り直す手間を避ける)。教材は保存済みならフォルダから再開できるので、
   * 未保存の文書があるときだけ確かめる。
   */
  private async toggleLocale(): Promise<void> {
    const dirty = this.workspace?.dirtyCount() ?? 0;
    if (dirty > 0 && !(await confirmDiscard(t('author.dialogs.unsavedBody', { n: dirty })))) return;
    const i18n = getI18n();
    i18n.setLocale(i18n.getLocale() === 'ja' ? 'en' : 'ja');
    this.skipUnloadConfirm = true;
    location.reload();
  }

  /** ステータスバーに、書き出しに選んでいる試験の試験 ID を出す */
  private renderExamStatus(exam: IndexedExam | undefined): void {
    this.el('author-sb-exam').textContent =
      (exam?.status === 'ok' && exam.definition.examId) || t('author.statusbar.noExamId');
  }

  private render(): string {
    // 説明 (title) に、割り当てたキーを添える
    const tip = (label: string, shortcut?: CommandId): string =>
      shortcut
        ? `title="${escapeHtml(withShortcut(label, shortcut))}" aria-keyshortcuts="${escapeHtml(ariaShortcut(shortcut))}"`
        : `title="${escapeHtml(label)}"`;
    const button = (
      id: string,
      action: string,
      icon: string,
      label: string,
      iconOnly = false,
      key?: CommandId
    ): string => {
      const text = escapeHtml(label);
      return `<button type="button" class="icon-btn${iconOnly ? '' : ' icon-btn-text'}" id="${id}" data-action="${action}" ${tip(label, key)}${iconOnly ? ` aria-label="${text}"` : ''}><i class="${icon}" aria-hidden="true"></i>${iconOnly ? '' : ` ${text}`}</button>`;
    };
    const sideButton = (id: string, action: string, icon: string, label: string, key?: CommandId): string => {
      const text = escapeHtml(label);
      return `<button type="button" class="activitybar-item" id="${id}" data-action="${action}" aria-pressed="false" ${tip(label, key)} aria-label="${text}"><i class="${icon}" aria-hidden="true"></i></button>`;
    };
    const menuLink = (href: string, icon: string, label: string): string =>
      `<a class="dropdown-item" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"><i class="${icon}" aria-hidden="true"></i> <span>${escapeHtml(label)}</span><i class="codicon codicon-link-external dropdown-external-icon" aria-hidden="true"></i></a>`;
    const layoutButton = (id: string, action: CommandId, closed: string, open: string, label: string): string =>
      `<button type="button" class="icon-btn layout-toggle" id="${id}" data-action="${action}" aria-pressed="false" ${tip(label, action)} aria-label="${escapeHtml(label)}"><i class="${closed}" aria-hidden="true"></i><i class="${open}" aria-hidden="true"></i></button>`;
    return `
      <div class="author-shell" id="author-shell">
        <header class="titlebar">
          <div class="titlebar-left">
            <h1 class="titlebar-title"><i class="codicon codicon-edit" aria-hidden="true"></i> ${escapeHtml(t('author.title'))}</h1>
          </div>
          <button type="button" class="author-command-center" id="author-quick-open-btn" data-action="quick-open" ${tip(t('author.quickOpen.label'), 'quick-open')}><i class="codicon codicon-search" aria-hidden="true"></i> <span class="visually-hidden">${escapeHtml(t('author.quickOpen.label'))}: </span><span id="author-quick-open-name"></span></button>
          <div class="titlebar-actions">
            ${layoutButton('author-toggle-sidebar', 'toggle-sidebar', 'codicon codicon-layout-sidebar-left-off', 'codicon codicon-layout-sidebar-left', t('author.layout.sidebar'))}
            ${layoutButton('author-toggle-panel', 'toggle-panel', 'codicon codicon-layout-panel-off', 'codicon codicon-layout-panel', t('author.layout.panel'))}
          </div>
        </header>

        <div class="main-layout">
          <nav class="activitybar">
            <div class="activitybar-top">
              ${sideButton('author-view-explorer', 'view-explorer', 'codicon codicon-files', t('author.checks.viewExplorer'), 'view-explorer')}
              ${sideButton('author-view-search', 'view-search', 'codicon codicon-search', t('author.search.heading'), 'view-search')}
              ${sideButton('author-view-checks', 'view-checks', 'codicon codicon-beaker', t('author.checks.heading'))}
              ${sideButton('author-view-export', 'view-export', 'codicon codicon-package', t('author.export.heading'))}
            </div>
            <div class="activitybar-bottom">
              <div class="activitybar-menu-container">
                <button type="button" class="activitybar-item" id="settings-btn" aria-controls="settings-dropdown" title="${escapeHtml(t('settings.title'))}" aria-label="${escapeHtml(t('settings.title'))}"><i class="codicon codicon-settings-gear" aria-hidden="true"></i></button>
                <!-- 並びは 3 つのアプリで同じ: 設定 / アプリだけの操作 / 外へのリンク / バージョン情報 (#1551) -->
                <div class="activitybar-dropdown" id="settings-dropdown">
                  <button type="button" class="dropdown-item" id="author-lang-toggle"><i class="codicon codicon-globe" aria-hidden="true"></i> <span>${escapeHtml(t('settings.language'))}</span> <span class="dropdown-item-value">${escapeHtml(getI18n().getLocaleDisplayName(getI18n().getLocale()))}</span></button>
                  <button type="button" class="dropdown-item" id="author-theme-toggle"><i class="codicon codicon-color-mode" aria-hidden="true"></i> <span>${escapeHtml(t('settings.toggleTheme'))}</span></button>
                  <div class="dropdown-divider"></div>
                  ${menuLink(`${import.meta.env.VITE_VERIFY_URL}/`, 'codicon codicon-shield', t('settings.verifyProof'))}
                  <div class="dropdown-divider"></div>
                  ${menuLink(THIRD_PARTY_LICENSES_URL, 'codicon codicon-law', t('settings.licenses'))}
                </div>
              </div>
            </div>
          </nav>

          <div class="author-main">
            <div id="author-welcome-slot"></div>
            <div class="author-workspace" id="author-workspace" hidden>
              <div id="author-explorer-slot"></div>
              <div id="author-search-slot"></div>
              <div id="author-checks-slot"></div>
              <div id="author-export-slot"></div>
              <main class="author-workbench">
                <div class="author-toolbar">
                  ${button('author-save-btn', 'save', 'codicon codicon-save', t('author.editor.save'), false, 'save')}
                  ${button('author-save-all-btn', 'save-all', 'codicon codicon-save-all', t('author.editor.saveAll'), false, 'save-all')}
                  ${button('author-split-btn', 'split', 'codicon codicon-split-horizontal', t('author.editor.split'), true, 'split')}
                  <span class="author-toolbar-sep" aria-hidden="true"></span>
                  ${button('author-run-btn', 'run', 'codicon codicon-play', t('author.run.label'))}
                  ${button('author-stop-btn', 'stop', 'codicon codicon-debug-stop', t('author.run.stop'))}
                  ${button('author-term-toggle', 'toggle-terminal', 'codicon codicon-terminal', t('author.run.terminal'), true)}
                  <span class="author-notice" id="author-notice" role="status" hidden></span>
                </div>
                <div id="author-groups-slot"></div>
                <div id="author-bottom-slot"></div>
              </main>
            </div>
          </div>
        </div>

        <footer class="statusbar">
          <div class="statusbar-left">
            <div class="status-remote"><i class="codicon codicon-edit" aria-hidden="true"></i> <span>${escapeHtml(t('author.statusbar.app'))}</span></div>
            <div class="status-item"><i class="codicon codicon-folder" aria-hidden="true"></i> <span id="author-sb-folder"></span></div>
            <div class="status-item"><i class="codicon codicon-mortar-board" aria-hidden="true"></i> <span id="author-sb-exam"></span></div>
            <div class="status-item"><i class="codicon codicon-notebook" aria-hidden="true"></i> <span id="author-sb-count">0</span> ${escapeHtml(t('author.statusbar.problems'))}</div>
            <button type="button" class="status-item author-status-button" id="author-sb-checks" data-action="show-checks" hidden><i class="codicon codicon-beaker" aria-hidden="true"></i> <span data-label></span></button>
            <button type="button" class="status-item author-status-button" id="author-sb-findings" data-action="show-findings" hidden><i class="codicon codicon-warning" aria-hidden="true"></i> <span data-label></span></button>
          </div>
        </footer>
      </div>
    `;
  }
}
