/**
 * 教材フォルダの読み書き (#795 / ADR-0051 Decision 9・10、docs/system-spec.md §4.10)。
 *
 * `/author` が開いた教材フォルダ (File System Access API のディレクトリハンドル) を包み、ファイルの列挙・
 * 読み込み・書き込み・作成をする。画面 (段階 4) と定義ファイルの読み書き (#794) はこれの上に載る。
 *
 * - **パス**は開いたフォルダの根からの相対 POSIX パス (区切り `/`、先頭に `/` を付けない。例
 *   `過去問/探索.problem.yaml`)。空の区間・`.`・`..`・`\` を含むパスは受け付けない (フォルダの外に出さない)
 * - 列挙は `.` で始まる隠しファイル・フォルダを飛ばす (`.git` や同期ソフトの管理ファイルを教材に混ぜない)
 * - **外部での変更を上書きしない** (Decision 10): 読み込んだときの `lastModified` を覚え、保存の前に今の値と
 *   比べる。違えば書かずに `conflict` を返す。このオブジェクトが読んでいないファイルが既に在る場合も、黙って
 *   上書きせずに `conflict` を返す (新規作成は「無ければ作る」)。読み込んだ後に消えていた場合も `conflict`
 *   (消えたことも外部の変更なので、勝手に作り直さない)。競合を承知で書くときは `{ overwrite: true }` を渡す
 * - **書き込みの失敗は例外にせず結果で返す** (`failed`。権限の取り消し・`createWritable` / `write` の例外など)。
 *   書きかけのストリームは `abort()` で捨てるので、元のファイルは書き換わらない。呼び出し側は自分の持つ
 *   未保存の内容をそのまま残して、後で保存し直せる
 * - **削除はごみ箱に入らず、元に戻せない** (`removeFile`)。中身を取っておくのは呼び出し側 (`fileOperations.ts`)
 * - 保存に成功したら覚えている `lastModified` を書いた後の値に更新する (続けて保存しても自分自身と競合しない)
 *
 * 秘密 (署名鍵・監督コード) をここ経由で教材フォルダに書かないことは呼び出し側の約束 (Decision 10)。
 */

/** 競合の理由。`modified` = 読んだ後に変わった、`deleted` = 読んだ後に消えた、`exists` = 読んでいないファイルが在る */
export type FolderConflictReason = 'modified' | 'deleted' | 'exists';

/** テキストの書き込みの結果。例外にせず、この 3 通りで返す */
export type FolderWriteResult =
  | { readonly status: 'saved'; readonly path: string; readonly lastModified: number }
  | {
      readonly status: 'conflict';
      readonly path: string;
      readonly reason: FolderConflictReason;
      /** 読み込んだときの値 (読んでいなければ undefined) */
      readonly knownLastModified: number | undefined;
      /** 今の値 (消えていれば undefined) */
      readonly currentLastModified: number | undefined;
    }
  | { readonly status: 'failed'; readonly path: string; readonly cause: unknown };

/** 読んだ後のファイルの変化 (`changeSinceRead`)。`modified` は今の中身を持つ */
export type FolderFileChange =
  | { readonly status: 'same' }
  | { readonly status: 'deleted' }
  | {
      readonly status: 'modified';
      readonly text: string;
      /** この中身を読んだことにする (以後の保存は、この版と比べて競合を決める) */
      accept(): void;
    };

/** 教材フォルダの中身 (空のフォルダも `folders` に入る) */
export interface FolderListing {
  readonly files: string[];
  readonly folders: string[];
}

/** フォルダの作成の結果 */
export type FolderCreateResult =
  | { readonly status: 'created'; readonly path: string }
  | { readonly status: 'failed'; readonly path: string; readonly cause: unknown };

/** ファイル・フォルダの削除の結果 */
export type FolderRemoveResult =
  | { readonly status: 'removed'; readonly path: string }
  | { readonly status: 'failed'; readonly path: string; readonly cause: unknown };

export interface WriteTextOptions {
  /** 競合 (外部の変更・読んでいないファイル) を承知で上書きする */
  readonly overwrite?: boolean;
}

/** 教材フォルダの中のパスとして受け付けない形 */
export class InvalidFolderPathError extends Error {
  constructor(readonly path: string) {
    super(`Invalid material folder path: ${JSON.stringify(path)}`);
    this.name = 'InvalidFolderPathError';
  }
}

/**
 * 相対 POSIX パスを区間に分ける。空・先頭の `/`・空の区間 (`a//b`・末尾の `/`)・`.`・`..`・`\` は拒否する。
 */
export function splitFolderPath(path: string): string[] {
  if (path === '' || path.includes('\\')) throw new InvalidFolderPathError(path);
  const segments = path.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') throw new InvalidFolderPathError(path);
  }
  return segments;
}

function isNotFound(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  // TypeMismatchError: 同じ名前のフォルダ / ファイルが在る (ファイルとしては無い)
  return name === 'NotFoundError' || name === 'TypeMismatchError';
}

interface FileStat {
  readonly handle: FileSystemFileHandle;
  readonly lastModified: number;
}

export class MaterialFolder {
  /** パス → このオブジェクトが最後に読んだ / 書いたときの `lastModified` */
  private readonly known = new Map<string, number>();

  constructor(readonly handle: FileSystemDirectoryHandle) {}

  /** フォルダ名 (ハンドルの `name`) */
  get name(): string {
    return this.handle.name;
  }

  /** サブフォルダを含むファイルとフォルダの一覧 (根からの相対パス、辞書順)。`.` で始まるものは飛ばす */
  async list(): Promise<FolderListing> {
    const files: string[] = [];
    const folders: string[] = [];
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
      for await (const entry of dir.values()) {
        if (entry.name.startsWith('.')) continue;
        const path = `${prefix}${entry.name}`;
        if (entry.kind === 'directory') {
          folders.push(path);
          await walk(entry as FileSystemDirectoryHandle, `${path}/`);
        } else {
          files.push(path);
        }
      }
    };
    await walk(this.handle, '');
    return { files: files.sort(), folders: folders.sort() };
  }

  async listFiles(): Promise<string[]> {
    return (await this.list()).files;
  }

  /** テキストファイルを読む (UTF-8)。読んだときの `lastModified` を覚える。無ければ `NotFoundError` で reject */
  async readText(path: string): Promise<string> {
    const segments = splitFolderPath(path);
    const fileHandle = await this.fileHandle(segments);
    const file = await fileHandle.getFile();
    const text = await file.text();
    this.known.set(path, file.lastModified);
    return text;
  }

  /**
   * ファイルの中身をバイト列のまま読む (教材ファイル。#1256)。文書として開くファイルではないので `lastModified` は
   * 覚えない (覚えると、読んだだけで保存の競合の判定が変わる)。無ければ `NotFoundError` で reject
   */
  async readBytes(path: string): Promise<Uint8Array> {
    const fileHandle = await this.fileHandle(splitFolderPath(path));
    const file = await fileHandle.getFile();
    return new Uint8Array(await file.arrayBuffer());
  }

  /**
   * 読んだ (書いた) 後に、外で変わったか・消えたか (#1510)。変わっていれば今の中身も読むが、**`accept()` を呼ぶまでは
   * 読んだことにしない** (受け入れない呼び出し側の次の保存が、競合を見逃さないように)。読んだことの無いファイルは `same`
   */
  async changeSinceRead(path: string): Promise<FolderFileChange> {
    const known = this.known.get(path);
    if (known === undefined) return { status: 'same' };
    const current = await this.stat(splitFolderPath(path));
    if (!current) return { status: 'deleted' };
    if (current.lastModified === known) return { status: 'same' };
    const file = await current.handle.getFile();
    const text = await file.text();
    return { status: 'modified', text, accept: () => void this.known.set(path, file.lastModified) };
  }

  /** ファイルが在るか (フォルダは false)。パスの形が不正なら `InvalidFolderPathError` で reject */
  async exists(path: string): Promise<boolean> {
    return (await this.stat(splitFolderPath(path))) !== null;
  }

  /**
   * テキストを書く。無ければ中間のフォルダごと作る。外部の変更・読んでいないファイルは `overwrite` が無ければ
   * 書かずに `conflict` を返す。失敗は `failed` で返し、例外にしない。
   */
  async writeText(path: string, text: string, options: WriteTextOptions = {}): Promise<FolderWriteResult> {
    return this.write(path, text, options.overwrite === true ? 'overwrite' : 'checked');
  }

  /**
   * 新しいファイルを作る。同じパスにファイルが在れば (読んだことがあっても) 書かずに `conflict` (`exists`)。
   * 中身はテキスト (UTF-8 で書く) か、バイト列 (教材ファイルのコピー。#1256) のまま
   */
  async createFile(path: string, content: string | Uint8Array = ''): Promise<FolderWriteResult> {
    return this.write(path, content, 'create-only');
  }

  /** フォルダを作る (中間のフォルダも作る。既に在れば何もせず created)。失敗は `failed` で返す */
  async createFolder(path: string): Promise<FolderCreateResult> {
    try {
      await this.directory(splitFolderPath(path), true);
      return { status: 'created', path };
    } catch (cause) {
      return { status: 'failed', path, cause };
    }
  }

  /** ファイルを消す (フォルダは消さない)。既に無ければ消えたものとして返す。失敗は `failed` で返す */
  async removeFile(path: string): Promise<FolderRemoveResult> {
    try {
      const segments = splitFolderPath(path);
      if (await this.stat(segments)) {
        const dir = await this.directory(segments.slice(0, -1), false);
        await dir.removeEntry(segments[segments.length - 1] as string);
      }
      this.known.delete(path);
      return { status: 'removed', path };
    } catch (cause) {
      return { status: 'failed', path, cause };
    }
  }

  /**
   * 中身の無いフォルダを、中の空のフォルダごと消す。ファイルが 1 つでも残っていれば (一覧に出ない隠しファイルも) 消さずに
   * `failed` を返す。macOS が勝手に作る `.DS_Store` だけは一緒に消す
   */
  async removeEmptyFolder(path: string): Promise<FolderRemoveResult> {
    const clear = async (dir: FileSystemDirectoryHandle): Promise<void> => {
      const entries: FileSystemHandle[] = [];
      for await (const entry of dir.values()) entries.push(entry);
      for (const entry of entries) {
        if (entry.kind === 'directory') {
          if (entry.name.startsWith('.')) continue;
          await clear(entry as FileSystemDirectoryHandle);
          await dir.removeEntry(entry.name);
        } else if (entry.name === '.DS_Store') {
          await dir.removeEntry(entry.name);
        }
      }
    };
    try {
      const segments = splitFolderPath(path);
      await clear(await this.directory(segments, false));
      const parent = await this.directory(segments.slice(0, -1), false);
      await parent.removeEntry(segments[segments.length - 1] as string);
      return { status: 'removed', path };
    } catch (cause) {
      return isNotFound(cause) ? { status: 'removed', path } : { status: 'failed', path, cause };
    }
  }

  /**
   * 中身を差し替える (取り込んだファイルで置き換える。#1509)。開いている文書から見れば外での変更なので、読んだことにしない
   * (未編集の文書は次の読み直しで新しくなり、未保存の編集は保存のときに競合になる)
   */
  async replaceFile(path: string, content: Uint8Array): Promise<FolderWriteResult> {
    const known = this.known.get(path);
    const result = await this.write(path, content, 'overwrite');
    if (known === undefined) this.known.delete(path);
    else this.known.set(path, known);
    return result;
  }

  private async write(
    path: string,
    content: string | Uint8Array,
    mode: 'checked' | 'overwrite' | 'create-only'
  ): Promise<FolderWriteResult> {
    try {
      const segments = splitFolderPath(path);
      const current = await this.stat(segments);
      const known = this.known.get(path);
      const conflict = (reason: FolderConflictReason): FolderWriteResult => ({
        status: 'conflict',
        path,
        reason,
        knownLastModified: known,
        currentLastModified: current?.lastModified,
      });
      if (mode === 'create-only' && current) return conflict('exists');
      if (mode === 'checked') {
        if (current && known === undefined) return conflict('exists');
        if (current && known !== current.lastModified) return conflict('modified');
        if (!current && known !== undefined) return conflict('deleted');
      }

      let fileHandle = current?.handle;
      if (!fileHandle) {
        const dir = await this.directory(segments.slice(0, -1), true);
        fileHandle = await dir.getFileHandle(segments[segments.length - 1] as string, { create: true });
        // 自分で作った空のファイル。この後の書き込みが失敗しても、保存し直しが「読んでいないファイル」と
        // 競合しないよう覚えておく
        this.known.set(path, (await fileHandle.getFile()).lastModified);
      }

      const writable = await fileHandle.createWritable();
      try {
        // バイト列は ArrayBuffer に載せ直して渡す (SharedArrayBuffer の上の Uint8Array は書けない)
        await writable.write(typeof content === 'string' ? content : new Uint8Array(content));
        await writable.close();
      } catch (error) {
        // 書きかけを捨てる (createWritable は一時ファイルに書くので、元のファイルは close まで変わらない)
        await writable.abort().catch(() => undefined);
        throw error;
      }
      const lastModified = (await fileHandle.getFile()).lastModified;
      this.known.set(path, lastModified);
      return { status: 'saved', path, lastModified };
    } catch (cause) {
      return { status: 'failed', path, cause };
    }
  }

  /** ファイルのハンドルと今の `lastModified`。無ければ null (途中のフォルダが無い場合も) */
  private async stat(segments: readonly string[]): Promise<FileStat | null> {
    let handle: FileSystemFileHandle;
    try {
      handle = await this.fileHandle(segments);
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
    const file = await handle.getFile();
    return { handle, lastModified: file.lastModified };
  }

  private async fileHandle(segments: readonly string[]): Promise<FileSystemFileHandle> {
    const dir = await this.directory(segments.slice(0, -1), false);
    return dir.getFileHandle(segments[segments.length - 1] as string);
  }

  private async directory(segments: readonly string[], create: boolean): Promise<FileSystemDirectoryHandle> {
    let dir = this.handle;
    for (const segment of segments) {
      dir = await dir.getDirectoryHandle(segment, { create });
    }
    return dir;
  }
}
