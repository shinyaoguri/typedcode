/**
 * エクスプローラーの行のメニューと、名前の変更・削除・取り外しの操作 (#1508)。
 *
 * メニューの並び・キー (F2・Delete)・確認の出し方は VS Code のエクスプローラーに合わせる。VS Code に無いのは、参照だけを消す
 * 「問題から外す」と、問題の行の F2 がファイル名でなくタイトルを変えること (一覧に出ているのがタイトルなので)。
 * フォルダへの書き込みと失敗したときの戻し方は `workspace/fileOperations.ts` が持つ。
 */

import { type MenuItem, showContextMenu } from '@typedcode/app-ui/context-menu';
import { t } from '../i18n/index.js';
import {
  type AuthorWorkspace,
  EXAM_DEFINITION_SUFFIX,
  PROBLEM_DEFINITION_SUFFIX,
  type PartReference,
  type WorkspaceOpResult,
} from '../workspace/authorWorkspace.js';
import { resolveWorkspaceReference, workspaceBasename } from '../workspace/paths.js';
import { usersOf } from '../workspace/references.js';
import { confirmDelete, type DeletableFile, pickFileDialog } from './authorDialogs.js';
import type { ExplorerTarget, ExplorerView } from './ExplorerView.js';
import { describeOpError, opMessage } from './messages.js';

export interface FileCommandsHost {
  readonly explorer: () => ExplorerView;
  readonly workspace: () => AuthorWorkspace | null;
  openFile(path: string): Promise<void>;
  /** `undo` があれば「元に戻す」を付けて知らせる */
  notify(text: string, kind: 'info' | 'error', id: string, undo?: () => void): void;
  /** 前の操作の失敗の知らせを消す */
  clearFailure(): void;
  newProblem(): void;
  newExam(): void;
  refresh(): void;
  addPart(problemPath: string): void;
  assignPart(problemPath: string): void;
  verify(problemPath: string): void;
  copyProblem(problemPath: string): void;
}

/** ファイル名のうち、改名で始めに選んでおく所の終わり (拡張子・定義の接尾辞の手前) */
export function stemEnd(name: string): number {
  const suffix = [PROBLEM_DEFINITION_SUFFIX, EXAM_DEFINITION_SUFFIX, '.cases.yaml'].find((end) => name.endsWith(end));
  if (suffix) return name.length - suffix.length;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? dot : name.length;
}

const DELETE_KEY = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform ?? '') ? '⌘⌫' : 'Delete';

export class FileCommands {
  constructor(private readonly host: FileCommandsHost) {}

  /** 行のメニュー (行の無い所なら、フォルダのメニュー) を出す */
  showMenu(target: ExplorerTarget | null, x: number, y: number): void {
    showContextMenu({
      name: 'explorer',
      label: t('author.fileMenu.menu'),
      groups: [...(target ? this.targetItems(target) : this.folderItems()), this.undoItems()],
      x,
      y,
    });
  }

  private folderItems(): MenuItem[][] {
    const { host } = this;
    return [
      [
        { action: 'new-problem', label: t('author.explorer.newProblem'), run: () => host.newProblem() },
        { action: 'new-exam', label: t('author.explorer.newExam'), run: () => host.newExam() },
      ],
      [{ action: 'refresh', label: t('author.explorer.refresh'), run: () => host.refresh() }],
    ];
  }

  private undoItems(): MenuItem[] {
    if (!this.host.workspace()?.canUndoDelete) return [];
    return [{ action: 'undo-delete', label: t('author.fileMenu.undoDelete'), run: () => void this.undoDelete() }];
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
            ? [{ action: 'create-missing', label: t('author.fileMenu.create'), run: () => void this.create(part) }]
            : []),
          { action: 'replace-part', label: t('author.fileMenu.replace'), run: () => void this.replace(part) },
        ],
        detach,
      ];
    }
    const open: MenuItem = { action: 'open', label: t('author.fileMenu.open'), run: () => void host.openFile(path) };
    const rename: MenuItem = {
      action: 'rename',
      label: t('author.fileMenu.rename'),
      ...(role === 'problem' ? {} : { shortcut: 'F2' }),
      run: () => this.renameFile(target),
    };
    const remove: MenuItem = {
      action: 'delete',
      label: t('author.fileMenu.delete'),
      shortcut: DELETE_KEY,
      run: () => void this.delete(target),
    };
    if (role !== 'problem') return [[open], detach, [rename, remove]];
    return [
      [open, { action: 'verify', label: t('author.verify.explorerAction'), run: () => host.verify(path) }],
      [
        { action: 'add-part', label: t('author.explorer.addPart'), run: () => host.addPart(path) },
        { action: 'assign-part', label: t('author.explorer.assignPart'), run: () => host.assignPart(path) },
      ],
      [{ action: 'copy-problem', label: t('author.explorer.copyProblem'), run: () => host.copyProblem(path) }],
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
      selectionEnd: stemEnd(initial),
      validate: (value) => opMessage(workspace.renamedPath(target.path, value)),
      commit: async (value) => {
        const result = await workspace.renameFile(target.path, value);
        if (result.ok) {
          renamed = result.path;
          this.host.clearFailure();
          return null;
        }
        // 新しい名前にはなったので、入力欄に戻さずに知らせる
        if (result.error.kind !== 'old-remains') return describeOpError(result.error);
        renamed = result.error.to;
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
    // 本文は外せないので、参照を残して欠損として出す
    const result = await workspace.deleteFiles(chosen, part && part.role !== 'statement' ? part : undefined);
    if (!result.ok) {
      this.report(result);
      return;
    }
    const text =
      chosen.length > 1 ? t('author.notices.deletedMany', { n: chosen.length }) : t('author.notices.deleted', { path });
    this.host.notify(text, 'info', 'deleted', () => void this.undoDelete());
  }

  /** 消すファイル。問題なら、問題定義と、参照しているファイル (残すことも選べる) */
  private deletableFiles(workspace: AuthorWorkspace, target: ExplorerTarget): DeletableFile[] {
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
    this.host.notify(text, 'info', 'detached', () => void this.undoDelete());
  }

  private async create(part: PartReference): Promise<void> {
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

  async undoDelete(): Promise<void> {
    const workspace = this.host.workspace();
    if (!workspace?.canUndoDelete) return;
    const result = await workspace.undoDelete();
    if (!result.ok) {
      this.report(result);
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
