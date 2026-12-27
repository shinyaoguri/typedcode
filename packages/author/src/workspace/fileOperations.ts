/**
 * 教材フォルダのファイル・フォルダの改名・移動・複製・削除と、その取り消し (#1508 / #1509)。参照している定義も一緒に直す。
 *
 * File System Access API には、どのフォルダでも使える改名と、ごみ箱が無い。そこで:
 * - **改名・移動**は「新しい名前で作る → 参照を直す → 古い方を消す」の順に進める。古い方を消す前に失敗したら、作ったファイルと
 *   直した参照を元に戻す。どこで止まっても、元の中身はどちらかの名前で残る
 * - **削除**は、消す前に中身を読んで、画面を開いている間だけ持っておく (`undo` で書き戻す)
 * - **フォルダ**は、中のファイルを 1 つずつ動かし・消した後に、空になったものを消す。一覧に出ない隠しファイルが残っていれば
 *   フォルダも残す (黙って消さない)
 *
 * 直す定義に未保存の編集があれば、何もせずに止める。動かすファイルに未保存の編集があれば、その編集ごと新しい名前へ移す。
 */

import type {
  WorkspaceDocument,
  WorkspaceFolder,
  WorkspaceIndex,
  WorkspaceOpError,
  WorkspaceOpResult,
} from './authorWorkspace.js';
import {
  parseExamDefinition,
  parseProblemDefinition,
  type SerializeResult,
  updateExamDefinitionText,
  updateProblemDefinitionText,
} from './definitions.js';
import type { FolderWriteResult } from './materialFolder.js';
import { type Relocate, relocateExamReferences, relocateProblemReferences } from './references.js';

/** 操作が使う、作業中のフォルダの状態 (`AuthorWorkspace` が渡す) */
export interface FileOperationHost {
  readonly folder: WorkspaceFolder;
  index(): WorkspaceIndex;
  refresh(): Promise<unknown>;
  /** 一覧の綴り。無ければ undefined */
  listedPath(path: string): string | undefined;
  /** 索引を作ったときに読んだ定義のテキスト */
  definitionText(path: string): string | undefined;
  document(path: string): WorkspaceDocument | undefined;
  /** 定義をフォルダに書いた。開いている文書があれば合わせる */
  definitionWritten(path: string, text: string): void;
  /** ファイルが動いた。`text` は、動かすときに中身を直した定義だけが持つ */
  documentMoved(from: string, to: string, text: string | undefined): void;
  documentRemoved(path: string): void;
}

export interface FileMove {
  readonly from: string;
  readonly to: string;
}

/** 定義 1 つの書き換え */
export interface DefinitionEdit {
  readonly path: string;
  readonly before: string;
  readonly after: string;
}

/** 複製で作るファイル 1 つ。`text` は、中身を直して書く定義だけが持つ */
export interface FileCopy extends FileMove {
  readonly text?: string;
}

/** 取り消せる操作 1 つ */
type UndoEntry =
  | {
      readonly kind: 'removed';
      readonly files: readonly { readonly path: string; readonly content: Uint8Array }[];
      readonly edits: readonly DefinitionEdit[];
      /** 一緒に消したフォルダ (空だったものも戻す) */
      readonly folders: readonly string[];
    }
  /** 逆向きの移動 */
  | { readonly kind: 'moved'; readonly moves: readonly FileMove[]; readonly folder: FileMove | undefined };

function fail(error: WorkspaceOpError): WorkspaceOpResult {
  return { ok: false, error };
}

export function writeFailure(result: FolderWriteResult): WorkspaceOpError | null {
  if (result.status === 'saved') return null;
  if (result.status === 'conflict' && result.reason === 'exists') return { kind: 'exists', path: result.path };
  return { kind: 'write-failed', result };
}

function nfc(path: string): string {
  return path.normalize('NFC');
}

export class WorkspaceFileOperations {
  private readonly undoStack: UndoEntry[] = [];

  constructor(private readonly host: FileOperationHost) {}

  /**
   * ファイルを動かし、参照している問題定義・試験定義を書き換える。`folder` は一緒に動かすフォルダ (中のファイルは `moves` に
   * 入れる。空のフォルダも作り直す)。返すパスは、フォルダか最初のファイルの新しいパス
   */
  async move(moves: readonly FileMove[], folder?: FileMove, undoing = false): Promise<WorkspaceOpResult> {
    const { host } = this;
    await host.refresh();
    if (folder && nfc(folder.from) === nfc(folder.to)) return { ok: true, path: folder.from };
    const plan: FileMove[] = [];
    for (const { from, to } of moves) {
      const source = host.listedPath(from);
      if (source === undefined) return fail({ kind: 'missing-file', path: from });
      if (nfc(source) === nfc(to)) continue;
      const found = host.listedPath(to);
      if (found !== undefined) return fail({ kind: 'exists', path: found });
      // 未保存の文書は、外での変更に気付かないまま新しい名前へ移すと、次の保存で消してしまう
      if (host.document(source)?.dirty && (await host.folder.changeSinceRead(source)).status !== 'same') {
        return fail({ kind: 'changed-outside', path: source });
      }
      plan.push({ from: source, to });
    }
    if (plan.length === 0 && !folder) return { ok: true, path: host.listedPath(moves[0]!.from)! };

    const planned = this.planDefinitions(plan);
    if (!planned.ok) return fail(planned.error);

    const created: string[] = [];
    const discardCreated = async (): Promise<void> => {
      for (const path of created) await host.folder.removeFile(path);
      if (folder) await host.folder.removeEmptyFolder(folder.to);
      await host.refresh();
    };
    if (folder) {
      const error = await this.createFolders(
        foldersUnder(host.index(), folder.from).map((path) => `${folder.to}${path.slice(folder.from.length)}`)
      );
      if (error) {
        await discardCreated();
        return fail(error);
      }
    }
    for (const { from, to } of plan) {
      let content: string | Uint8Array;
      try {
        content = planned.moved.get(from) ?? (await host.folder.readBytes(from));
      } catch (cause) {
        await discardCreated();
        return fail({ kind: 'read-failed', path: from, cause });
      }
      const result = await host.folder.createFile(to, content);
      // 書き込みの途中で止まると、空のファイルが残る
      if (result.status !== 'conflict') created.push(to);
      const error = writeFailure(result);
      if (error) {
        await discardCreated();
        return fail(error);
      }
    }
    const editError = await this.writeDefinitions(planned.edits);
    if (editError) {
      await discardCreated();
      return fail(editError);
    }

    let leftover: WorkspaceOpError | null = null;
    for (const { from, to } of plan) {
      host.documentMoved(from, to, planned.moved.get(from));
      const removed = await host.folder.removeFile(from);
      if (removed.status === 'failed') leftover ??= { kind: 'old-remains', path: from, to, cause: removed.cause };
    }
    if (folder && !leftover) {
      const removed = await host.folder.removeEmptyFolder(folder.from);
      if (removed.status === 'failed') {
        leftover = { kind: 'folder-remains', path: folder.from, cause: removed.cause };
      }
    }
    // 古い方が残ったときは、逆向きに動かすと名前が重なるので、取り消せない
    if (!undoing && !leftover) {
      const inverse = ({ from, to }: FileMove): FileMove => ({ from: to, to: from });
      this.undoStack.push({ kind: 'moved', moves: plan.map(inverse), folder: folder && inverse(folder) });
    }
    await host.refresh();
    return leftover ? fail(leftover) : { ok: true, path: folder?.to ?? plan[0]!.to };
  }

  /** ファイルを複製する (#1509)。途中で失敗したら、作った分を消す。定義は、参照先がそろってから最後に書く */
  async copy(files: readonly FileCopy[], folders: readonly string[], path: string): Promise<WorkspaceOpResult> {
    const { host } = this;
    const created: string[] = [];
    let error = await this.createFolders(folders);
    for (const { from, to, text } of [...files].sort((a, b) => Number(!!a.text) - Number(!!b.text))) {
      if (error) break;
      try {
        const result = await host.folder.createFile(to, text ?? (await host.folder.readBytes(from)));
        if (result.status !== 'conflict') created.push(to);
        error = writeFailure(result);
      } catch (cause) {
        error = { kind: 'read-failed', path: from, cause };
      }
    }
    if (error) {
      for (const file of created) await host.folder.removeFile(file);
      if (folders[0] !== undefined) await host.folder.removeEmptyFolder(folders[0]);
    }
    await host.refresh();
    return error ? fail(error) : { ok: true, path };
  }

  private async createFolders(paths: readonly string[]): Promise<WorkspaceOpError | null> {
    for (const path of paths) {
      const result = await this.host.folder.createFolder(path);
      if (result.status === 'failed') return { kind: 'create-folder-failed', path, cause: result.cause };
    }
    return null;
  }

  /**
   * ファイルを消す。`edits` は、消す前に書き換える定義 (要素の行からの削除で、その問題の参照を外す)。`folder` は、中の
   * ファイルを消した後に消すフォルダ。
   * 途中で消せなくなったら、そこで止めて `delete-failed` を返す (消した分は取り消せる)
   */
  async remove(
    paths: readonly string[],
    edits: readonly DefinitionEdit[] = [],
    folder?: string
  ): Promise<WorkspaceOpResult> {
    const { host } = this;
    await host.refresh();
    const folders = folder === undefined ? [] : foldersUnder(host.index(), folder);
    const files: { path: string; content: Uint8Array }[] = [];
    for (const path of paths) {
      const listed = host.listedPath(path);
      if (listed === undefined) return fail({ kind: 'missing-file', path });
      try {
        files.push({ path: listed, content: await host.folder.readBytes(listed) });
      } catch (cause) {
        return fail({ kind: 'read-failed', path: listed, cause });
      }
    }
    const editError = await this.writeDefinitions(edits);
    if (editError) return fail(editError);

    const removed: typeof files = [];
    let error: WorkspaceOpError | null = null;
    for (const file of files) {
      const result = await host.folder.removeFile(file.path);
      if (result.status === 'failed') {
        error = { kind: 'delete-failed', path: file.path, cause: result.cause };
        break;
      }
      removed.push(file);
      host.documentRemoved(file.path);
    }
    if (folder !== undefined && !error) {
      const result = await host.folder.removeEmptyFolder(folder);
      if (result.status === 'failed') error = { kind: 'folder-remains', path: folder, cause: result.cause };
    }
    if (removed.length > 0 || edits.length > 0 || folders.length > 0) {
      this.undoStack.push({ kind: 'removed', files: removed, edits, folders });
    }
    await host.refresh();
    return error ? fail(error) : { ok: true, path: folder ?? files[0]?.path ?? edits[0]?.path ?? '' };
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  /**
   * 最後の名前の変更・移動・削除・取り外しを取り消す。同じ名前のファイルができていれば何も書かない。参照を外した定義が後から変わっていれば、
   * ファイルだけを戻して `undo-reference` を返す
   */
  async undo(): Promise<WorkspaceOpResult> {
    const { host } = this;
    const entry = this.undoStack.pop();
    if (!entry) return fail({ kind: 'nothing-to-undo' });
    if (entry.kind === 'moved') {
      const result = await this.move(entry.moves, entry.folder, true);
      // 古い方が残っただけなら、もう戻っている
      const undone = result.ok || result.error.kind === 'old-remains' || result.error.kind === 'folder-remains';
      if (!undone) this.undoStack.push(entry);
      return result;
    }
    await host.refresh();
    const taken = entry.files.map(({ path }) => host.listedPath(path)).find((path) => path !== undefined);
    if (taken !== undefined) {
      this.undoStack.push(entry);
      return fail({ kind: 'exists', path: taken });
    }
    const folderError = await this.createFolders(entry.folders);
    if (folderError) {
      this.undoStack.push(entry);
      return fail(folderError);
    }
    for (const [i, { path, content }] of entry.files.entries()) {
      const error = writeFailure(await host.folder.createFile(path, content));
      if (!error) continue;
      // まだ戻していない中身を失わない
      if (error.kind === 'write-failed') await host.folder.removeFile(path);
      this.undoStack.push({ ...entry, files: entry.files.slice(i) });
      await host.refresh();
      return fail(error);
    }
    let changed: string | null = null;
    const edits: DefinitionEdit[] = [];
    for (const { path, before, after } of entry.edits) {
      if (host.definitionText(path) === after) edits.push({ path, before: after, after: before });
      else changed ??= path;
    }
    const editError = await this.writeDefinitions(edits);
    await host.refresh();
    if (editError) return fail(editError);
    if (changed !== null) return fail({ kind: 'undo-reference', path: changed });
    return { ok: true, path: entry.folders[0] ?? entry.files[0]?.path ?? entry.edits[0]?.path ?? '' };
  }

  /** 動かすファイルを参照する定義の、新しいテキストを作る (まだ書かない) */
  private planDefinitions(
    plan: readonly FileMove[]
  ): { ok: true; moved: Map<string, string>; edits: DefinitionEdit[] } | { ok: false; error: WorkspaceOpError } {
    const { host } = this;
    const targets = new Map(plan.map(({ from, to }) => [nfc(from), to] as const));
    const relocate: Relocate = (path) => targets.get(nfc(path));
    const moved = new Map<string, string>();
    const edits: DefinitionEdit[] = [];
    const { problems, examDefinitions } = host.index();
    for (const [entry, retarget] of [
      ...problems.map((problem) => [problem, retargetProblem] as const),
      ...examDefinitions.map((exam) => [exam, retargetExam] as const),
    ]) {
      const { path } = entry;
      const text = host.definitionText(path);
      if (text === undefined) continue;
      const to = relocate(path) ?? path;
      const doc = host.document(path);
      const updated = retarget(path, to, text, relocate);
      if (doc?.dirty) {
        // 未保存の編集の中にだけある参照も、直せないまま切らない
        const unsaved = retarget(path, to, doc.text, relocate);
        if (updated || unsaved) return { ok: false, error: { kind: 'definition-dirty', path } };
      }
      if (!updated) continue;
      if (!updated.ok) return { ok: false, error: { kind: 'definition-invalid', path, issues: updated.issues } };
      if (to === path) edits.push({ path, before: text, after: updated.text });
      else moved.set(path, updated.text);
    }
    return { ok: true, moved, edits };
  }

  /** 定義を順に書く。途中で書けなければ、書いた分を元に戻して理由を返す */
  private async writeDefinitions(edits: readonly DefinitionEdit[]): Promise<WorkspaceOpError | null> {
    const { host } = this;
    const done: DefinitionEdit[] = [];
    for (const edit of edits) {
      const error: WorkspaceOpError | null = host.document(edit.path)?.dirty
        ? { kind: 'definition-dirty', path: edit.path }
        : writeFailure(await host.folder.writeText(edit.path, edit.after));
      if (error) {
        for (const { path, before } of done) {
          const restored = await host.folder.writeText(path, before);
          if (restored.status === 'saved') host.definitionWritten(path, before);
        }
        return error;
      }
      host.definitionWritten(edit.path, edit.after);
      done.push(edit);
    }
    return null;
  }
}

/** フォルダ自身と、その中のフォルダ (親が先) */
function foldersUnder({ folders }: WorkspaceIndex, path: string): string[] {
  return folders.filter((folder) => folder === path || folder.startsWith(`${path}/`));
}

/** 書き換えの要らない・読めない定義は null */
function retargetProblem(from: string, to: string, text: string, relocate: Relocate): SerializeResult | null {
  const parsed = parseProblemDefinition(text);
  if (!parsed.ok) return null;
  const patch = relocateProblemReferences(from, to, parsed.value, relocate);
  return Object.keys(patch).length === 0 ? null : updateProblemDefinitionText(text, patch);
}

function retargetExam(from: string, to: string, text: string, relocate: Relocate): SerializeResult | null {
  const parsed = parseExamDefinition(text);
  if (!parsed.ok) return null;
  const patch = relocateExamReferences(from, to, parsed.value, relocate);
  return Object.keys(patch).length === 0 ? null : updateExamDefinitionText(text, patch);
}
