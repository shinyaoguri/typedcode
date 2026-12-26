/**
 * Sidebar - File tree with verification status (VSCode-like)
 */
import type { HierarchicalFolder } from '../types.js';
import { t } from '../i18n/index.js';
import { groupSubmissions, type SubmissionGroup } from '../services/submissionGroups.js';

export type FileStatus = 'pending' | 'verifying' | 'success' | 'noted' | 'warning' | 'error' | 'cancelled';

export interface SidebarFile {
  id: string;
  filename: string;
  status: FileStatus;
  progress?: number;
  folderId?: string; // フォルダに属する場合のフォルダID
  relativePath?: string; // フォルダ内の相対パス
  isProof?: boolean; // 検証用ファイル（true）かプレーンテキスト（false）か
  isImage?: boolean; // 画像ファイルか
}

export interface SidebarFolder {
  id: string;
  name: string;
  expanded: boolean;
  parentId?: string; // 親フォルダID（階層対応）
  path?: string; // フォルダパス
  depth?: number; // ネストの深さ
  sourceType?: 'fsaccess' | 'zip' | 'file'; // フォルダのソースタイプ
  zipPath?: string; // フォルダ内の ZIP から開いた行の、ZIP 自体のパス (同名の実フォルダと並ぶときの表示名。#836)
}

/**
 * パスで引く表のキー (#836 / #968 / #974 / #975)。行・ファイルは「スコープ」(属する最も近い境界の行。境界は親の無い
 * 行か、フォルダ内の ZIP の行) ごとにパスを持ち、別のスコープのパスとは重ならない。フォルダ内の ZIP のタブのパス
 * (`sub.zip` なら `sub/…`) は同じ階層の実フォルダ `sub/` や別の ZIP (`sub/inner.zip` の `sub/inner/…`) のパスと、
 * フォルダの外から入れた ZIP の行のパス (ZIP 内のパス `src/…`) や前に開いたフォルダの行のパスは、監視中のフォルダの
 * パスと重なりうる。同じキーに入れると後から入った方が表を上書きし、監視の通知や読み直しが別のスコープの行・タブに
 * 当たるので、スコープの行 ID でキーを分ける。NUL はファイル名に現れないので、ID とパスの境目が曖昧にならない
 */
function pathKey(scopeId: string, path: string): string {
  return `${scopeId}\0${path}`;
}

function toSidebarFolder(folder: HierarchicalFolder): SidebarFolder {
  return {
    id: folder.id,
    name: folder.name,
    expanded: folder.expanded,
    parentId: folder.parentId ?? undefined,
    path: folder.path,
    depth: folder.depth,
    sourceType: folder.sourceType,
    zipPath: folder.zipPath,
  };
}

export class Sidebar {
  private sidebar: HTMLElement;
  private fileList: HTMLElement;
  private emptyState: HTMLElement;
  private resizeHandle: HTMLElement;
  private addFileBtn: HTMLElement;
  private addFolderBtn: HTMLElement | null;

  private files: Map<string, SidebarFile> = new Map();
  private folders: Map<string, SidebarFolder> = new Map();
  private foldersByPath: Map<string, string> = new Map(); // pathKey(scopeId, path) -> folderId
  private filesByPath: Map<string, string> = new Map(); // pathKey(scopeId, relativePath) -> fileId
  private folderKeys: Map<string, string> = new Map(); // folderId -> 入れたときのキー (外すときに使う)
  private fileKeys: Map<string, string> = new Map(); // fileId -> 入れたときのキー
  private activeFileId: string | null = null;
  private isResizing = false;
  private isDragOver = false;
  /** 開いている一括の読み込みの数 (#1079)。0 より大きい間は一覧の描き直しを溜める */
  private batchDepth = 0;
  /** 一括の読み込みの間に描き直しが要るようになったか (最後の一括が閉じたときに 1 回描く) */
  private renderDeferred = false;

  private onFileSelect: (id: string) => void;
  private onAddFile: () => void;
  private onAddFolder: () => void;
  private onFileRemove: (id: string) => void;
  private onFilesDropped: (files: FileList) => void;
  private onFolderRemove: (folderId: string) => void;
  private onEntriesChange: () => void;

  constructor(callbacks: {
    onFileSelect: (id: string) => void;
    onAddFile: () => void;
    onAddFolder?: () => void;
    onFileRemove?: (id: string) => void;
    onFilesDropped?: (files: FileList) => void;
    onFolderRemove?: (folderId: string) => void;
    /** 行・フォルダが増減したとき。一括の読み込みの間は知らせず、最後の一括が閉じたときに 1 回だけ知らせる (#1443) */
    onEntriesChange?: () => void;
  }) {
    this.onFileSelect = callbacks.onFileSelect;
    this.onAddFile = callbacks.onAddFile;
    this.onAddFolder = callbacks.onAddFolder || (() => {});
    this.onFileRemove = callbacks.onFileRemove || (() => {});
    this.onFilesDropped = callbacks.onFilesDropped || (() => {});
    this.onFolderRemove = callbacks.onFolderRemove || (() => {});
    this.onEntriesChange = callbacks.onEntriesChange || (() => {});

    this.sidebar = document.getElementById('sidebar')!;
    this.fileList = document.getElementById('file-list')!;
    // 行は button ではないので、長い一覧をキーボードで送れるように、送る枠がフォーカスを受ける
    this.fileList.tabIndex = 0;
    this.emptyState = document.getElementById('sidebar-empty')!;
    this.resizeHandle = document.getElementById('resize-handle')!;
    this.addFileBtn = document.getElementById('add-file-btn')!;
    this.addFolderBtn = document.getElementById('add-folder-btn');

    this.setupEventListeners();
  }

  private setupEventListeners(): void {
    // Add file button
    this.addFileBtn.addEventListener('click', () => {
      this.onAddFile();
    });

    // Add folder button
    if (this.addFolderBtn) {
      this.addFolderBtn.addEventListener('click', () => {
        this.onAddFolder();
      });
    }

    // Resize handle
    this.resizeHandle.addEventListener('mousedown', this.startResize.bind(this));
    document.addEventListener('mousemove', this.handleResize.bind(this));
    document.addEventListener('mouseup', this.stopResize.bind(this));

    // Drag & Drop for sidebar
    this.sidebar.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!this.isDragOver) {
        this.isDragOver = true;
        this.sidebar.classList.add('drag-over');
      }
    });

    this.sidebar.addEventListener('dragleave', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = this.sidebar.getBoundingClientRect();
      if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) {
        this.isDragOver = false;
        this.sidebar.classList.remove('drag-over');
      }
    });

    this.sidebar.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.isDragOver = false;
      this.sidebar.classList.remove('drag-over');

      const files = e.dataTransfer?.files;
      if (files && files.length > 0) {
        this.onFilesDropped(files);
      }
    });
  }

  private startResize(e: MouseEvent): void {
    e.preventDefault();
    this.isResizing = true;
    this.resizeHandle.classList.add('resizing');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  }

  private handleResize(e: MouseEvent): void {
    if (!this.isResizing) return;

    const newWidth = e.clientX - 48;
    const minWidth = 150;
    const maxWidth = 400;

    if (newWidth >= minWidth && newWidth <= maxWidth) {
      this.sidebar.style.width = `${newWidth}px`;
    }
  }

  private stopResize(): void {
    if (!this.isResizing) return;
    this.isResizing = false;
    this.resizeHandle.classList.remove('resizing');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  }

  /**
   * 一括の読み込み (ZIP・フォルダ・フォルダ内の ZIP) を始める (#1079)。返した関数で閉じるまで、行の追加・外し・状態の
   * 更新による一覧の描き直しを溜め、開いている一括が無くなったときに 1 回だけ描く (1 件ずつ描き直すと、N 件で
   * N(N+1)/2 行を作る)。行・パスの表・状態はその場で登録・更新するので、読み込みの途中でもパスで引け、途中に届いた
   * 検証の完了も最後の描画に出る (描く材料を終わりにまとめて渡す作りにすると、途中の更新を古い pending で上書きする)。
   * 利用者の操作 (行の選択・フォルダの開閉) は溜めずに描く。返した関数は 2 回目から何もしない。await をまたぐ
   * 一括は呼び出し側が finally で閉じる (閉じ忘れると以後の描き直しがすべて止まる)
   */
  beginBatch(): () => void {
    this.batchDepth++;
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      this.batchDepth--;
      if (this.batchDepth > 0) return;
      if (this.renderDeferred) this.draw();
      this.onEntriesChange();
    };
  }

  /** 一括の読み込みの途中か (`#file-list` も提出物の一覧も、登録した行より古い) */
  isBatching(): boolean {
    return this.batchDepth > 0;
  }

  /** 同期の一括処理 `fn` の間の描き直しを、終わりの 1 回にまとめる (#1079)。`fn` が投げても一括は閉じる */
  batch<T>(fn: () => T): T {
    const end = this.beginBatch();
    try {
      return fn();
    } finally {
      end();
    }
  }

  // フォルダを追加
  addFolder(folder: SidebarFolder): void {
    this.registerFolder(folder);
    this.render();
  }

  // 階層フォルダを追加（HierarchicalFolder型から変換）
  addHierarchicalFolder(folder: HierarchicalFolder): void {
    this.registerFolder(toSidebarFolder(folder));
    this.render();
  }

  private registerFolder(folder: SidebarFolder): void {
    this.folders.set(folder.id, folder);
    if (folder.path) {
      const key = pathKey(this.scopeOf(folder.id), folder.path);
      this.foldersByPath.set(key, folder.id);
      this.folderKeys.set(folder.id, key);
    }
  }

  /**
   * 行のスコープ (#975)。親を辿り、最初に当たる境界の行 (親の無い行か、フォルダ内の ZIP の行) の ID。監視中の
   * フォルダの行はそのルート、フォルダ内の ZIP の中の行はその ZIP の行、フォルダの外から入れた ZIP の行はその ZIP の
   * 行がスコープになる。行に属さないファイルは空のスコープ
   */
  private scopeOf(folderId: string | undefined): string {
    let id = folderId;
    for (let depth = 0; id && depth <= this.folders.size; depth++) {
      const folder = this.folders.get(id);
      if (!folder?.parentId || folder.zipPath) return id;
      id = folder.parentId;
    }
    return id ?? '';
  }

  /** ファイルが入っている提出物 (ZIP・フォルダ) の名前。単体で読んだファイルは null (結果のパンくずに出す。#1442) */
  getSubmissionName(fileId: string): string | null {
    return this.folders.get(this.scopeOf(this.files.get(fileId)?.folderId))?.name ?? null;
  }

  /** 一覧にある proof を、提出物 1 件ずつにまとめる (#1443) */
  getSubmissions(): SubmissionGroup[] {
    const proofs = [...this.files.values()].filter((file) => file.isProof !== false);
    return groupSubmissions(proofs, this.folders);
  }

  private indexFile(file: SidebarFile): void {
    if (!file.relativePath) return;
    const key = pathKey(this.scopeOf(file.folderId), file.relativePath);
    this.filesByPath.set(key, file.id);
    this.fileKeys.set(file.id, key);
  }

  /** 入れたときのキーを、表がその行を指しているときだけ外す (同じパスの別の行の項目を消さない) */
  private unindex(byPath: Map<string, string>, keys: Map<string, string>, id: string): void {
    const key = keys.get(id);
    if (key === undefined) return;
    keys.delete(id);
    if (byPath.get(key) === id) byPath.delete(key);
  }

  /**
   * スコープの中のパスからフォルダIDを取得。監視の通知 (ディスク上のパス) は監視中のフォルダのルートの行を、
   * フォルダ内の ZIP の行・タブ (`sub.zip` なら `sub`・`sub/src`) はその ZIP の行をスコープに渡す
   */
  getFolderIdByPath(scopeId: string | null | undefined, path: string): string | undefined {
    return scopeId ? this.foldersByPath.get(pathKey(scopeId, path)) : undefined;
  }

  // フォルダを削除（中のファイルも削除）
  removeFolder(folderId: string): void {
    this.unindex(this.foldersByPath, this.folderKeys, folderId);
    this.folders.delete(folderId);

    // 子フォルダも削除
    const childFolders: string[] = [];
    this.folders.forEach((f, id) => {
      if (f.parentId === folderId) {
        childFolders.push(id);
      }
    });
    for (const id of childFolders) this.removeFolder(id);

    // フォルダ内のファイルも削除
    const filesToRemove: string[] = [];
    this.files.forEach((file, id) => {
      if (file.folderId === folderId) {
        filesToRemove.push(id);
      }
    });
    filesToRemove.forEach((id) => {
      this.unindex(this.filesByPath, this.fileKeys, id);
      this.files.delete(id);
      if (this.activeFileId === id) {
        this.activeFileId = null;
      }
    });
    this.render();
  }

  // スコープの中のパスでフォルダを削除
  removeFolderByPath(scopeId: string | null | undefined, path: string): void {
    const folderId = this.getFolderIdByPath(scopeId, path);
    if (folderId) {
      this.removeFolder(folderId);
    }
  }

  // フォルダの展開状態を切り替え
  toggleFolder(folderId: string): void {
    const folder = this.folders.get(folderId);
    if (folder) {
      folder.expanded = !folder.expanded;
      // 利用者の操作なので、一括の読み込みの間でも溜めずに描く (#1079)
      this.draw();
    }
  }

  // ファイルを追加
  addFile(file: SidebarFile): void {
    this.files.set(file.id, file);
    this.indexFile(file);
    this.render();
  }

  removeFile(id: string): void {
    this.unindex(this.filesByPath, this.fileKeys, id);
    this.files.delete(id);
    if (this.activeFileId === id) {
      this.activeFileId = null;
    }
    this.render();
  }

  /**
   * スコープの中のパスからファイルIDを取得。監視中のフォルダのファイルは FSA パス、フォルダ内の ZIP のタブは
   * そのタブのパス (`sub.zip` の中の `a_proof.json` なら `sub/a_proof.json`) で引く
   */
  getFileIdByPath(scopeId: string | null | undefined, path: string): string | undefined {
    return scopeId ? this.filesByPath.get(pathKey(scopeId, path)) : undefined;
  }

  /**
   * 行の状態 (と進み) を変える。状態は `files` にその場で登録し、描かれている行の状態の部分だけを書き換える (#1090)。
   * 一覧全体は作り直さない (状態の変わるたびに作り直すと、proof が N 個の ZIP の検証で延べ約 2N² 行を作る)
   */
  updateFileStatus(id: string, status: FileStatus, progress?: number): void {
    const file = this.files.get(id);
    if (!file) return;
    const statusChanged = file.status !== status;
    file.status = status;
    if (progress !== undefined) {
      file.progress = progress;
    }

    if (statusChanged) {
      this.redrawFileStatus(file);
    } else if (progress !== undefined) {
      // 進捗バーのみ更新
      this.updateFileProgressBar(id, progress);
    }
  }

  /**
   * 状態が変わった行の、状態の部分だけを描き直す (#1090)。行の要素は作り直さないので、選択の印や他の行は触らない。
   * フォルダの行は子の状態を出さない (件数だけ) ので、祖先のフォルダ行は描き直さない (出すようにするなら、ここで
   * 祖先も追従させる)。一括の読み込みの間は `#file-list` が状態より古いので、描き直しを溜めて終わりの描画に任せる
   * (#1079)。行が描かれていない (閉じたフォルダの中) ときは何もしない (状態は登録済みなので、次に描くときに出る)
   */
  private redrawFileStatus(file: SidebarFile): void {
    if (this.batchDepth > 0) {
      this.render();
      return;
    }
    const item = this.findFileRow(file.id);
    if (item) this.paintFileStatus(item, file);
  }

  /** 描かれているファイル行。閉じたフォルダの中・一括の読み込みでまだ描いていない行は null */
  private findFileRow(id: string): HTMLElement | null {
    return this.fileList.querySelector<HTMLElement>(`.file-item[data-id="${id}"]`);
  }

  private updateFileProgressBar(id: string, progress: number): void {
    const progressEl = this.findFileRow(id)?.querySelector<HTMLElement>('.file-item-progress-bar');
    if (progressEl) {
      progressEl.style.width = `${progress}%`;
    }
  }

  updateFileProgress(id: string, progress: number): void {
    const file = this.files.get(id);
    if (file) {
      file.progress = progress;
      this.updateFileProgressBar(id, progress);
    }
  }

  /** active を切り替える。null で active を外す (開いているタブが無くなったとき)。 */
  setActiveFile(id: string | null): void {
    this.activeFileId = id;
    // 行の選択は利用者の操作 (と、それに続く active の寄せ) なので、一括の読み込みの間でも溜めずに描く (#1079)
    this.draw();
  }

  getActiveFileId(): string | null {
    return this.activeFileId;
  }

  getFileCount(): number {
    return this.files.size;
  }

  getFolderCount(): number {
    return this.folders.size;
  }

  // 全フォルダを取得（folderMap構築用）
  getAllFolders(): SidebarFolder[] {
    return Array.from(this.folders.values());
  }

  // フォルダ直下のファイルIDを取得 (子フォルダの中は含まない。件数表示用)
  getFilesInFolder(folderId: string): string[] {
    const fileIds: string[] = [];
    this.files.forEach((file, id) => {
      if (file.folderId === folderId) {
        fileIds.push(id);
      }
    });
    return fileIds;
  }

  /** フォルダ直下 (`undefined` なら、どのフォルダにも入っていない) のファイルの行の名前 */
  getFileNamesIn(folderId: string | undefined): Set<string> {
    const names = new Set<string>();
    for (const file of this.files.values()) if (file.folderId === folderId) names.add(file.filename);
    return names;
  }

  /** 親の無いフォルダの行 (開いたフォルダのルートと、フォルダの外から入れた ZIP) の名前 */
  getRootFolderNames(): Set<string> {
    const names = new Set<string>();
    for (const folder of this.folders.values()) if (!folder.parentId) names.add(folder.name);
    return names;
  }

  // フォルダ配下のファイルIDを子孫フォルダの中まで含めて取得 (removeFolder が消す範囲と同じ)
  getFileIdsInFolderTree(folderId: string): string[] {
    const folderIds = new Set<string>([folderId]);
    // parentId を辿って子孫フォルダを集める (追加順に依存しないよう、増えなくなるまで繰り返す)
    let grew = true;
    while (grew) {
      grew = false;
      this.folders.forEach((f, id) => {
        if (f.parentId && folderIds.has(f.parentId) && !folderIds.has(id)) {
          folderIds.add(id);
          grew = true;
        }
      });
    }
    const fileIds: string[] = [];
    this.files.forEach((file, id) => {
      if (file.folderId && folderIds.has(file.folderId)) {
        fileIds.push(id);
      }
    });
    return fileIds;
  }

  /** 一覧を描き直す。一括の読み込みの間は溜め、最後の一括が閉じたときに描く (#1079) */
  private render(): void {
    if (this.batchDepth > 0) {
      this.renderDeferred = true;
      return;
    }
    this.draw();
    this.onEntriesChange();
  }

  /** いまの状態で一覧全体を作り直す (溜めていた描き直しもこれで済む) */
  private draw(): void {
    this.renderDeferred = false;
    // Show/hide empty state
    if (this.files.size === 0 && this.folders.size === 0) {
      this.emptyState.style.display = 'flex';
      this.fileList.innerHTML = '';
      this.fileList.appendChild(this.emptyState);
      return;
    }

    this.emptyState.style.display = 'none';

    const fragment = document.createDocumentFragment();

    // ルートフォルダ（親なし）を名前順にレンダリング
    for (const folder of this.childFoldersByLabel(undefined)) {
      this.renderFolderRecursive(folder, fragment, 0);
    }

    // フォルダに属さないファイル（単体JSON）をレンダリング
    const rootFiles = Array.from(this.files.values()).filter((f) => !f.folderId);
    rootFiles.sort((a, b) => a.filename.localeCompare(b.filename));

    for (const file of rootFiles) {
      const fileEl = this.createFileItem(file, 0);
      fragment.appendChild(fileEl);
    }

    this.fileList.innerHTML = '';
    this.fileList.appendChild(fragment);
  }

  // フォルダを再帰的にレンダリング
  private renderFolderRecursive(folder: SidebarFolder, container: DocumentFragment | HTMLElement, depth: number): void {
    const folderEl = this.createFolderItem(folder, depth);
    container.appendChild(folderEl);

    // フォルダが展開されている場合
    if (folder.expanded) {
      // 子フォルダをレンダリング
      for (const childFolder of this.childFoldersByLabel(folder.id)) {
        this.renderFolderRecursive(childFolder, container, depth + 1);
      }

      // フォルダ内のファイルをレンダリング
      const filesInFolder = Array.from(this.files.values()).filter((f) => f.folderId === folder.id);
      filesInFolder.sort((a, b) => a.filename.localeCompare(b.filename));

      for (const file of filesInFolder) {
        const fileEl = this.createFileItem(file, depth + 1);
        container.appendChild(fileEl);
      }
    }
  }

  /** 親が `parentId` のフォルダ行を、一覧に描く名前の順に並べる */
  private childFoldersByLabel(parentId: string | undefined): SidebarFolder[] {
    return Array.from(this.folders.values())
      .filter((f) => (parentId === undefined ? !f.parentId : f.parentId === parentId))
      .map((folder) => ({ folder, label: this.folderLabel(folder).name }))
      .sort((a, b) => a.label.localeCompare(b.label))
      .map(({ folder }) => folder);
  }

  /**
   * 一覧に描くフォルダ名と、そのツールチップ (#836)。ZIP から開いた行は `.zip` を除いた名前 (`sub`) で描くが、
   * 同じ親に同名の実フォルダの行があるときだけ、ZIP 自体のファイル名 (`sub.zip`) で描いて見分けられるようにする。
   * 描くたびに判定するので、監視で実フォルダが足される・消えるのにも追従する
   */
  private folderLabel(folder: SidebarFolder): { name: string; title: string } {
    const zipPath = folder.zipPath;
    if (zipPath) {
      const shadowed = Array.from(this.folders.values()).some(
        (f) => f.parentId === folder.parentId && f.sourceType !== 'zip' && f.name === folder.name
      );
      if (shadowed) return { name: zipPath.split('/').pop() ?? zipPath, title: zipPath };
    }
    return { name: folder.name, title: folder.path || folder.name };
  }

  private createFolderItem(folder: SidebarFolder, depth: number = 0): HTMLElement {
    const item = document.createElement('div');
    item.className = 'folder-item';
    item.dataset.folderId = folder.id;
    item.style.paddingLeft = `${8 + depth * 16}px`;

    const chevron = document.createElement('div');
    chevron.className = `folder-chevron${folder.expanded ? ' expanded' : ''}`;
    chevron.innerHTML = '<i class="codicon codicon-chevron-right" aria-hidden="true"></i>';

    const icon = document.createElement('div');
    icon.className = 'folder-icon';
    icon.innerHTML = folder.expanded
      ? '<i class="codicon codicon-folder-opened" aria-hidden="true"></i>'
      : '<i class="codicon codicon-folder" aria-hidden="true"></i>';

    const name = document.createElement('div');
    name.className = 'folder-name';
    const label = this.folderLabel(folder);
    name.textContent = label.name;
    name.title = label.title;

    // フォルダ内のファイル数と子フォルダ数を計算
    const fileCount = this.getFilesInFolder(folder.id).length;
    const childFolderCount = Array.from(this.folders.values()).filter((f) => f.parentId === folder.id).length;
    const totalCount = fileCount + childFolderCount;

    const count = document.createElement('div');
    count.className = 'folder-count';
    count.textContent = `${totalCount}`;

    const removeBtn = document.createElement('button');
    removeBtn.className = 'folder-remove';
    removeBtn.innerHTML = '<i class="codicon codicon-close" aria-hidden="true"></i>';
    removeBtn.title = t('sidebar.removeFolder');

    item.appendChild(chevron);
    item.appendChild(icon);
    item.appendChild(name);
    item.appendChild(count);
    item.appendChild(removeBtn);

    // フォルダクリックで展開/折りたたみ
    item.addEventListener('click', (e) => {
      if (!(e.target as HTMLElement).closest('.folder-remove')) {
        this.toggleFolder(folder.id);
      }
    });

    // 削除ボタン
    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onFolderRemove(folder.id);
    });

    return item;
  }

  private createFileItem(file: SidebarFile, depth: number): HTMLElement {
    const item = document.createElement('div');
    const isProof = file.isProof !== false; // デフォルトはtrue（JSONファイル）
    const isActive = file.id === this.activeFileId;
    item.className = `file-item${isActive ? ' active' : ''}${isProof ? ' proof-file' : ' plaintext-file'}`;
    item.dataset.id = file.id;
    // 状態契約: アクティブなファイル行にだけ data-active="true" を付ける (それ以外は属性なし)。
    if (isActive) item.dataset.active = 'true';
    item.dataset.filename = file.filename;
    item.style.paddingLeft = `${12 + depth * 16}px`;

    const icon = document.createElement('div');
    icon.className = 'file-item-icon';
    // 検証用ファイルは盾アイコン、画像は画像アイコン、その他はファイルアイコン
    if (isProof) {
      icon.innerHTML = '<i class="codicon codicon-shield" aria-hidden="true"></i>';
    } else if (file.isImage) {
      icon.innerHTML = '<i class="codicon codicon-file-media" aria-hidden="true"></i>';
    } else {
      icon.innerHTML = '<i class="codicon codicon-file-code" aria-hidden="true"></i>';
    }

    const name = document.createElement('div');
    name.className = 'file-item-name';
    name.textContent = file.filename;
    name.title = file.filename;

    const status = document.createElement('div');
    status.className = 'file-item-status';

    const removeBtn = document.createElement('button');
    removeBtn.className = 'file-item-remove';
    removeBtn.innerHTML = '<i class="codicon codicon-close" aria-hidden="true"></i>';
    removeBtn.title = t('sidebar.removeFile');

    item.appendChild(icon);
    item.appendChild(name);
    item.appendChild(status);
    item.appendChild(removeBtn);
    this.paintFileStatus(item, file);

    item.addEventListener('click', (e) => {
      if (!(e.target as HTMLElement).closest('.file-item-remove')) {
        this.setActiveFile(file.id);
        this.onFileSelect(file.id);
      }
    });

    removeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.showRemoveConfirmation(file);
    });

    return item;
  }

  /**
   * 行の状態の部分 (#1090): `data-status`・状態のアイコン・検証中の間だけの進みのバー。行を作るとき (`createFileItem`)
   * と状態が変わったとき (`redrawFileStatus`) の両方がここを通るので、書き換えた行は同じ状態で作り直した行と同じになる。
   * 状態で変わる表示を足すときはここに書く (`createFileItem` に書くと、状態の更新で古いまま残る)
   */
  private paintFileStatus(item: HTMLElement, file: SidebarFile): void {
    // 状態契約 (verify/AGENTS.md): status は VerificationController が決めた値をそのまま出す。
    // ここで検証結果から導出し直さないこと (タブ・信頼バッジと食い違う)。
    item.dataset.status = file.status;

    const status = item.querySelector<HTMLElement>('.file-item-status');
    if (status) {
      // proof でない行 (README・同梱ソース・画像) の success は「読み込めた」だけで、何も確かめていない。緑の印を出さない (#1441)
      const unmarked = file.isProof === false && file.status === 'success';
      status.className = unmarked ? 'file-item-status' : `file-item-status ${file.status}`;
      status.innerHTML = unmarked ? '' : this.getStatusIcon(file.status);
    }

    // Progress bar for verifying status
    item.querySelector('.file-item-progress')?.remove();
    if (file.status === 'verifying') {
      const progressContainer = document.createElement('div');
      progressContainer.className = 'file-item-progress';
      const progressBar = document.createElement('div');
      progressBar.className = 'file-item-progress-bar';
      progressBar.style.width = `${file.progress || 0}%`;
      progressContainer.appendChild(progressBar);
      item.appendChild(progressContainer);
    }
  }

  /**
   * ファイル削除の確認ダイアログを表示
   */
  private showRemoveConfirmation(file: SidebarFile): void {
    // 既存のダイアログがあれば削除
    const existingDialog = document.querySelector('.remove-confirm-dialog');
    if (existingDialog) {
      existingDialog.remove();
    }

    const overlay = document.createElement('div');
    overlay.className = 'remove-confirm-dialog';

    const dialog = document.createElement('div');
    dialog.className = 'remove-confirm-content';

    const message = document.createElement('p');
    message.className = 'remove-confirm-message';
    message.textContent = t('sidebar.removeConfirm', { filename: file.filename });

    const buttons = document.createElement('div');
    buttons.className = 'remove-confirm-buttons';

    const cancelBtn = document.createElement('button');
    cancelBtn.className = 'remove-confirm-btn cancel';
    cancelBtn.textContent = t('common.cancel');

    const confirmBtn = document.createElement('button');
    confirmBtn.className = 'remove-confirm-btn confirm';
    confirmBtn.textContent = t('common.delete');

    buttons.appendChild(cancelBtn);
    buttons.appendChild(confirmBtn);
    dialog.appendChild(message);
    dialog.appendChild(buttons);
    overlay.appendChild(dialog);
    document.body.appendChild(overlay);

    // アニメーション用に少し遅延
    requestAnimationFrame(() => {
      overlay.classList.add('visible');
    });

    const closeDialog = (): void => {
      overlay.classList.remove('visible');
      setTimeout(() => overlay.remove(), 150);
    };

    cancelBtn.addEventListener('click', closeDialog);

    confirmBtn.addEventListener('click', () => {
      closeDialog();
      this.onFileRemove(file.id);
    });

    // オーバーレイクリックでキャンセル
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        closeDialog();
      }
    });

    // Escapeキーでキャンセル
    const handleKeydown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        closeDialog();
        document.removeEventListener('keydown', handleKeydown);
      }
    };
    document.addEventListener('keydown', handleKeydown);
  }

  private getStatusIcon(status: FileStatus): string {
    switch (status) {
      case 'pending':
        return '<i class="codicon codicon-circle-large-outline" aria-hidden="true"></i>';
      case 'verifying':
        return '<i class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></i>';
      case 'success':
        return '<i class="codicon codicon-pass" aria-hidden="true"></i>';
      case 'noted':
        return '<i class="codicon codicon-info" aria-hidden="true"></i>';
      case 'warning':
        return '<i class="codicon codicon-warning" aria-hidden="true"></i>';
      case 'error':
        return '<i class="codicon codicon-error" aria-hidden="true"></i>';
      case 'cancelled':
        // 未検証 (判定ではない)。error の × と見分けられる形にする (#331)
        return '<i class="codicon codicon-circle-slash" aria-hidden="true"></i>';
      default:
        return '';
    }
  }
}
