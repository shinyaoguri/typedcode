/**
 * エクスプローラーの行のメニューと、ファイル・フォルダの操作: 作る・名前の変更・移動・コピーと貼り付け・取り込み・削除・取り外しと、
 * その取り消し (#1508 / #1509)。
 *
 * メニューの並び・キー (F2・Delete)・確認の出し方は VS Code のエクスプローラーに合わせる。VS Code に無いのは、参照だけを消す
 * 「問題から外す」と、問題の行の F2 がファイル名でなくタイトルを変えること (一覧に出ているのがタイトルなので)。
 * フォルダへの書き込みと失敗したときの戻し方は `workspace/fileOperations.ts` が持つ。
 */

import { type MenuItem, showContextMenu } from '@typedcode/app-ui/context-menu';
import { t } from '../i18n/index.js';
import type { AuthorWorkspace, PartReference, WorkspaceOpResult } from '../workspace/authorWorkspace.js';
import { splitStem } from '../workspace/copyInto.js';
import { resolveWorkspaceReference, workspaceBasename } from '../workspace/paths.js';
import { usersOf } from '../workspace/references.js';
import type { TextReplacement } from '../workspace/textSearch.js';
import { chooseImportConflict, confirmDelete, type DeletableFile, pickFileDialog } from './authorDialogs.js';
import type { DroppedFile } from './droppedFiles.js';
import { type ExplorerTarget, folderOf } from './explorerTree.js';
import type { ExplorerView } from './ExplorerView.js';
import { causeMessage, describeOpError, opMessage } from './messages.js';
import { IS_MAC, modKey } from './shortcuts.js';

export interface FileCommandsHost {
  readonly explorer: () => ExplorerView;
  readonly workspace: () => AuthorWorkspace | null;
  openFile(path: string): Promise<void>;
  /** `undo` があれば「元に戻す」を付けて知らせる */
  notify(text: string, kind: 'info' | 'error', id: string, undo?: () => void): void;
  /** 前の操作の失敗の知らせを消す */
  clearFailure(): void;
  /** `folder` (根は空文字) に、名前を聞いて作る */
  newProblem(folder: string): void;
  newExam(folder: string): void;
  refresh(): void;
  addPart(problemPath: string): void;
  assignPart(problemPath: string): void;
  verify(problemPath: string): void;
  copyProblem(problemPath: string): void;
}

/** ファイル名のうち、改名で始めに選んでおく所の終わり (拡張子・定義の接尾辞の手前) */
export function stemEnd(name: string): number {
  return splitStem(name)[0].length;
}

const DELETE_KEY = IS_MAC ? '⌘⌫' : 'Delete';

export class FileCommands {
  /** コピー・切り取りした行。OS のクリップボードには入れない (ファイルを入れる手段がブラウザに無い) */
  private clipboard: { readonly target: ExplorerTarget; readonly cut: boolean } | null = null;

  constructor(private readonly host: FileCommandsHost) {}

  /** 行のメニュー (行の無い所なら、フォルダのメニュー) を出す */
  showMenu(target: ExplorerTarget | null, x: number, y: number): void {
    showContextMenu({
      name: 'explorer',
      label: t('author.fileMenu.menu'),
      groups: [...(target ? this.targetItems(target) : this.rootItems()), this.undoItems()],
      x,
      y,
    });
  }

  private newItems(folder: string): MenuItem[] {
    const { host } = this;
    return [
      { action: 'new-problem', label: t('author.fileMenu.newProblem'), run: () => host.newProblem(folder) },
      { action: 'new-exam', label: t('author.fileMenu.newExam'), run: () => host.newExam(folder) },
      { action: 'new-file', label: t('author.fileMenu.newFile'), run: () => this.create(folder, 'new-file') },
      { action: 'new-folder', label: t('author.fileMenu.newFolder'), run: () => this.create(folder, 'new-folder') },
    ];
  }

  private pasteItems(folder: string): MenuItem[] {
    if (!this.clipboard) return [];
    return [
      {
        action: 'paste',
        label: t('author.fileMenu.paste'),
        shortcut: modKey('V'),
        run: () => void this.paste(folder),
      },
    ];
  }

  private rootItems(): MenuItem[][] {
    const { host } = this;
    return [
      this.newItems(''),
      this.pasteItems(''),
      [{ action: 'refresh', label: t('author.explorer.refresh'), run: () => host.refresh() }],
    ];
  }

  private undoItems(): MenuItem[] {
    if (!this.host.workspace()?.canUndo) return [];
    return [{ action: 'undo', label: t('author.fileMenu.undo'), run: () => void this.undo() }];
  }

  private targetItems(target: ExplorerTarget): MenuItem[][] {
    const { host } = this;
    const { path, part, role } = target;
    const detachable = part !== undefined && role !== 'statement';
    const detach: MenuItem[] = detachable
      ? [{ action: 'detach-part', label: t('author.fileMenu.detach'), run: () => void this.detach(part) }]
      : [];
    if (target.missing && part) {
      const creatable = resolveWorkspaceReference(part.problem, part.reference).ok;
      return [
        [
          ...(creatable
            ? [
                {
                  action: 'create-missing',
                  label: t('author.fileMenu.create'),
                  run: () => void this.createMissing(part),
                },
              ]
            : []),
          { action: 'replace-part', label: t('author.fileMenu.replace'), run: () => void this.replace(part) },
        ],
        detach,
      ];
    }
    const open: MenuItem = { action: 'open', label: t('author.fileMenu.open'), run: () => void host.openFile(path) };
    const rename: MenuItem = {
      action: 'rename',
      label: t(role === 'folder' ? 'author.fileMenu.renameFolder' : 'author.fileMenu.rename'),
      ...(role === 'problem' ? {} : { shortcut: 'F2' }),
      run: () => this.renameFile(target),
    };
    const remove: MenuItem = {
      action: 'delete',
      label: t('author.fileMenu.delete'),
      shortcut: DELETE_KEY,
      run: () => void this.delete(target),
    };
    const clipboard: MenuItem[] = [
      { action: 'cut', label: t('author.fileMenu.cut'), shortcut: modKey('X'), run: () => this.copy(target, true) },
      { action: 'copy', label: t('author.fileMenu.copy'), shortcut: modKey('C'), run: () => this.copy(target, false) },
      ...this.pasteItems(folderOf(target)),
    ];
    if (role === 'folder') return [this.newItems(path), clipboard, [rename, remove]];
    if (role !== 'problem') return [[open], detach, clipboard, [rename, remove]];
    return [
      [open, { action: 'verify', label: t('author.verify.explorerAction'), run: () => host.verify(path) }],
      [
        { action: 'add-part', label: t('author.explorer.addPart'), run: () => host.addPart(path) },
        { action: 'assign-part', label: t('author.explorer.assignPart'), run: () => host.assignPart(path) },
      ],
      [
        ...clipboard,
        { action: 'copy-problem', label: t('author.explorer.copyProblem'), run: () => host.copyProblem(path) },
      ],
      [
        {
          action: 'edit-title',
          label: t('author.fileMenu.editTitle'),
          shortcut: 'F2',
          run: () => this.editTitle(target),
        },
        rename,
        remove,
      ],
    ];
  }

  /** フォルダの中に、名前をその場で決めてファイルかフォルダを作る */
  async create(folder: string, kind: 'new-file' | 'new-folder'): Promise<void> {
    const workspace = this.host.workspace();
    if (!workspace) return;
    let path = '';
    const created = await this.host.explorer().createName(folder, {
      kind,
      label: t(kind === 'new-file' ? 'author.fileMenu.nameLabel' : 'author.fileMenu.folderNameLabel'),
      validate: (value) => opMessage(workspace.newEntryPath(folder, value)),
      commit: async (value) => {
        const result = await (kind === 'new-file'
          ? workspace.createFileIn(folder, value)
          : workspace.createFolderIn(folder, value));
        if (result.ok) path = result.path;
        return opMessage(result);
      },
    });
    if (!created) return;
    this.host.clearFailure();
    this.host.explorer().focusPath(path);
    if (kind === 'new-file') await this.host.openFile(path);
  }

  /** 行を別のフォルダへ動かす */
  async move(target: ExplorerTarget, folder: string): Promise<void> {
    const result = await this.host.workspace()?.moveInto(target.path, folder);
    if (!result) return;
    if (!result.ok) {
      this.report(result);
      return;
    }
    this.host.explorer().focusPath(result.path);
    this.host.notify(t('author.notices.moved', { path: result.path }), 'info', 'moved', () => void this.undo());
  }

  copy(target: ExplorerTarget, cut: boolean): void {
    if (!target.missing) this.clipboard = { target, cut };
  }

  /** コピー・切り取りした行を、フォルダに貼り付ける。切り取ったものを貼り付けられるのは 1 度だけ */
  async paste(folder = this.host.explorer().currentFolder): Promise<void> {
    const workspace = this.host.workspace();
    if (!workspace || !this.clipboard) return;
    const { target, cut } = this.clipboard;
    if (cut) {
      this.clipboard = null;
      await this.move(target, folder);
      return;
    }
    const result = await workspace.copyInto(target.path, folder);
    this.report(result);
    if (result.ok) this.host.explorer().focusPath(result.path);
  }

  /** 画面の外から落としたファイルをフォルダにコピーする。同じ名前のファイルがあれば聞く */
  async importFiles(dropped: Promise<DroppedFile[]>, folder: string): Promise<void> {
    const workspace = this.host.workspace();
    if (!workspace) return;
    let files: DroppedFile[];
    try {
      files = await dropped;
    } catch (cause) {
      this.host.notify(t('author.notices.importFailed', { message: causeMessage(cause) }), 'error', 'op-failed');
      return;
    }
    const conflicts = new Set(
      workspace.importConflicts(
        folder,
        files.map(({ path }) => path)
      )
    );
    if (conflicts.size > 0) {
      const choice = await chooseImportConflict([...conflicts]);
      if (choice === 'cancel') return;
      if (choice === 'keep') {
        files = files.filter(({ path }) => workspace.importConflicts(folder, [path]).length === 0);
      }
    }
    if (files.length === 0) return;
    const result = await workspace.importFiles(folder, files);
    if (!result.ok) {
      this.report(result);
      return;
    }
    this.host.notify(t('author.notices.imported', { n: files.length }), 'info', 'imported');
    this.host.explorer().focusPath(result.path);
  }

  /** F2: 問題はタイトル、それ以外はファイル名。参照先の無い行には名前を変えるファイルが無い */
  rename(target: ExplorerTarget): void {
    if (target.missing) return;
    if (target.role === 'problem') this.editTitle(target);
    else this.renameFile(target);
  }

  private editTitle(target: ExplorerTarget): void {
    const workspace = this.host.workspace();
    const problem = workspace?.problem(target.path);
    if (!workspace || problem?.status !== 'ok') return;
    void this.host.explorer().editName(target, {
      kind: 'title',
      label: t('author.fileMenu.titleLabel'),
      initial: problem.definition.title ?? problem.definition.id,
      commit: async (value) => {
        const result = await workspace.setTitle(target.path, value);
        if (result.ok) this.host.clearFailure();
        return opMessage(result);
      },
    });
  }

  private async renameFile(target: ExplorerTarget): Promise<void> {
    const workspace = this.host.workspace();
    if (!workspace) return;
    const initial = workspaceBasename(target.path);
    let renamed = target.path;
    const committed = await this.host.explorer().editName(target, {
      kind: 'file',
      label: t('author.fileMenu.nameLabel'),
      initial,
      selectionEnd: target.role === 'folder' ? initial.length : stemEnd(initial),
      validate: (value) => opMessage(workspace.renamedPath(target.path, value)),
      commit: async (value) => {
        const result = await (target.role === 'folder'
          ? workspace.renameFolder(target.path, value)
          : workspace.renameFile(target.path, value));
        if (result.ok) {
          renamed = result.path;
          this.host.clearFailure();
          return null;
        }
        // 新しい名前にはなったので、入力欄に戻さずに知らせる
        if (result.error.kind !== 'old-remains' && result.error.kind !== 'folder-remains') {
          return describeOpError(result.error);
        }
        if (result.error.kind === 'old-remains') renamed = result.error.to;
        this.report(result);
        return null;
      },
    });
    if (committed) this.host.explorer().focusPath(renamed);
  }

  /** 確かめてから消す。参照先の無い要素は、消すファイルが無いので問題から外す */
  async delete(target: ExplorerTarget): Promise<void> {
    const workspace = this.host.workspace();
    if (!workspace) return;
    const { path, part } = target;
    if (target.missing) {
      if (part && part.role !== 'statement') await this.detach(part);
      return;
    }
    const chosen = await confirmDelete(this.deletableFiles(workspace, target));
    if (!chosen) return;
    if (target.role === 'folder') {
      const result = await workspace.deleteFolder(path);
      if (result.ok) this.notifyDeleted(path);
      else this.report(result);
      return;
    }
    // 本文は外せないので、参照を残して欠損として出す
    const result = await workspace.deleteFiles(chosen, part && part.role !== 'statement' ? part : undefined);
    if (!result.ok) {
      this.report(result);
      return;
    }
    this.notifyDeleted(path, chosen.length);
  }

  private notifyDeleted(path: string, count = 1): void {
    const text = count > 1 ? t('author.notices.deletedMany', { n: count }) : t('author.notices.deleted', { path });
    this.host.notify(text, 'info', 'deleted', () => void this.undo());
  }

  /** 消すファイル。問題なら、問題定義と、参照しているファイル (残すことも選べる) */
  private deletableFiles(workspace: AuthorWorkspace, target: ExplorerTarget): DeletableFile[] {
    if (target.role === 'folder') {
      const inside = (path: string): boolean => path.startsWith(`${target.path}/`);
      const files = workspace.index.files.filter(inside);
      // 空のフォルダでも、何を消すかを出す
      return (files.length > 0 ? files : [`${target.path}/`]).map((path) => ({
        path,
        dirty: workspace.document(path)?.dirty === true,
        users: usersOf(workspace.index, path).filter((user) => !inside(user.path)),
        optional: false,
      }));
    }
    const problem = target.role === 'problem' ? workspace.problem(target.path) : undefined;
    const parts = problem?.status === 'ok' ? problem.parts.filter(({ exists }) => exists) : [];
    const paths = new Set([target.path, ...parts.map(({ path }) => path as string)]);
    const owner = target.part?.problem ?? target.path;
    return [...paths].map((path) => ({
      path,
      dirty: workspace.document(path)?.dirty === true,
      users: usersOf(workspace.index, path).filter((user) => user.path !== owner),
      optional: path !== target.path,
    }));
  }

  private async detach(part: PartReference): Promise<void> {
    const result = await this.host.workspace()?.detachPart(part);
    if (!result) return;
    if (!result.ok) {
      this.report(result);
      return;
    }
    const text = t('author.notices.detached', { path: part.reference });
    this.host.notify(text, 'info', 'detached', () => void this.undo());
  }

  private async createMissing(part: PartReference): Promise<void> {
    const result = await this.host.workspace()?.createMissingPart(part);
    if (!result) return;
    this.report(result);
    if (result.ok) await this.host.openFile(result.path);
  }

  private async replace(part: PartReference): Promise<void> {
    const workspace = this.host.workspace();
    if (!workspace) return;
    const path = await pickFileDialog(workspace.index.files.filter((file) => file !== part.problem));
    if (path !== null) this.report(await workspace.replacePart(part, path));
  }

  /** 検索のビューからの、文字の置き換え (#1577) */
  async replaceText(paths: readonly string[], edit: (text: string) => TextReplacement): Promise<void> {
    const result = await this.host.workspace()?.replaceText(paths, edit);
    if (!result) return;
    const { files, count, unsaved, error } = result;
    if (files > 0) {
      const text = t(unsaved > 0 ? 'author.notices.replacedUnsaved' : 'author.notices.replaced', {
        n: count,
        files,
        unsaved,
      });
      this.host.notify(
        error ? `${describeOpError(error)} ${text}` : text,
        error ? 'error' : 'info',
        'replaced',
        () => void this.undo()
      );
      this.host.refresh();
    } else if (error) {
      this.report({ ok: false, error });
    } else {
      this.host.notify(t('author.notices.replaceNone'), 'info', 'replaced');
    }
  }

  async undo(): Promise<void> {
    const workspace = this.host.workspace();
    if (!workspace?.canUndo) return;
    const result = await workspace.undo();
    if (!result.ok) {
      this.report(result);
      if (result.error.kind === 'undo-changed') this.host.refresh();
      return;
    }
    if (result.edited !== undefined) {
      this.host.notify(t('author.notices.undoneReplace', { n: result.edited }), 'info', 'undone');
      this.host.refresh();
      return;
    }
    this.host.notify(t('author.notices.undone', { path: result.path }), 'info', 'undone');
    this.host.explorer().focusPath(result.path);
  }

  private report(result: WorkspaceOpResult): void {
    if (result.ok) this.host.clearFailure();
    else this.host.notify(describeOpError(result.error), 'error', 'op-failed');
  }
}
