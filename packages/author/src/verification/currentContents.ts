/**
 * 教材フォルダのファイルの「今の内容」の控え (#1444)。確かめたときの内容との比較と、足りないものの判定が読む。DOM に触れない。
 *
 * - 開いている文書は今のテキスト (未保存を含む)、問題定義・試験定義は索引が読んだテキスト、それ以外はフォルダのファイル
 * - フォルダのファイルは 1 度だけ読み、以後は控えを返す。保存・読み直しは文書の変更 (`noteDocument`) で控えに入り、画面の外での
 *   変更は、利用者がフォルダを読み直したとき (`reload`) に入る
 * - フォルダからは `readBytes` で読む。`readText` は `lastModified` を覚え直すので、裏で読むと、開いている文書の保存で外部の
 *   変更を競合として検出できなくなる (packages/author/docs/pitfalls/authoring.md)
 */

import type { AuthorWorkspace } from '../workspace/authorWorkspace.js';
import type { WorkspaceReader } from '../workspace/reader.js';

/** 控えが読む口 (`AuthorWorkspace` が満たす) */
export type ContentsWorkspace = Pick<
  AuthorWorkspace,
  'document' | 'definitionText' | 'listedPath' | 'readCurrentBytes'
>;

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

/** フォルダのファイル 1 つの控え。テキストは要るときに 1 度だけ作る (`File.text()` と同じく BOM を除く) */
class StoredFile {
  private decoded: string | null = null;

  constructor(readonly bytes: Uint8Array) {}

  get text(): string {
    this.decoded ??= new TextDecoder().decode(this.bytes);
    return this.decoded;
  }
}

export class CurrentContents {
  private readonly files = new Map<string, StoredFile>();
  private readonly failures = new Map<string, unknown>();
  /** 開いている文書の、最後に見た保存済みのテキスト */
  private readonly savedTexts = new Map<string, string>();
  private readonly loading = new Map<string, Promise<void>>();

  constructor(private readonly workspace: ContentsWorkspace) {}

  /** 今のテキスト。フォルダに無ければ null、まだ読んでいなければ undefined */
  text(path: string): string | null | undefined {
    const doc = this.workspace.document(path);
    if (doc) return doc.text;
    if (this.workspace.listedPath(path) === undefined) return null;
    return this.workspace.definitionText(path) ?? this.files.get(path)?.text;
  }

  /** 今の中身。フォルダに無ければ null、まだ読んでいなければ undefined */
  bytes(path: string): Uint8Array | null | undefined {
    const doc = this.workspace.document(path);
    if (doc?.dirty) return encode(doc.text);
    if (!doc && this.workspace.listedPath(path) === undefined) return null;
    return this.files.get(path)?.bytes;
  }

  /** 実行のために読んだ内容を控えに入れる */
  remember(path: string, content: string | Uint8Array): void {
    // 未保存の内容は文書が持つ。控えるのは、文書を閉じたときに残る保存済みの内容
    const doc = this.workspace.document(path);
    if (doc?.dirty) {
      this.store(path, encode(doc.savedText));
      return;
    }
    if (typeof content === 'string' && this.files.get(path)?.text === content) return;
    this.store(path, typeof content === 'string' ? encode(content) : content);
  }

  /** 文書を開いた・打った・保存した・閉じたとき。保存済みの内容が変わっていれば控えを合わせる */
  noteDocument(path: string): void {
    const doc = this.workspace.document(path);
    if (!doc) {
      this.savedTexts.delete(path);
      return;
    }
    if (this.savedTexts.get(path) === doc.savedText) return;
    this.savedTexts.set(path, doc.savedText);
    const known = this.files.get(path);
    if ((known || this.failures.has(path)) && known?.text !== doc.savedText) this.store(path, encode(doc.savedText));
  }

  /** 控えを捨てる (ファイルが動いた・消えた) */
  forget(path: string): void {
    this.files.delete(path);
    this.failures.delete(path);
    this.savedTexts.delete(path);
  }

  /** まだ読んでいないファイルを読む (読めなければ、控えずに理由だけ覚える) */
  load(path: string): Promise<void> {
    if (this.files.has(path) || this.failures.has(path)) return Promise.resolve();
    const running = this.loading.get(path);
    if (running) return running;
    const started = this.read(path).finally(() => this.loading.delete(path));
    this.loading.set(path, started);
    return started;
  }

  /** フォルダを読み直した: 控えたファイルを読み直す (開いている文書のファイルは読み直さない) */
  async reload(): Promise<void> {
    for (const path of [...this.files.keys(), ...this.failures.keys()]) {
      if (this.workspace.document(path)) continue;
      if (this.workspace.listedPath(path) === undefined) {
        this.files.delete(path);
        this.failures.delete(path);
      } else {
        await this.read(path);
      }
    }
  }

  /** 配布物の問題列への変換 (`buildExamBundleProblems`) に渡す口。同じファイルを何度読んでも、フォルダからは 1 度だけ読む */
  reader(): WorkspaceReader {
    const loaded = async (path: string): Promise<void> => {
      await this.load(path);
      if (this.failures.has(path)) throw this.failures.get(path);
    };
    const actual = (path: string): string => this.workspace.listedPath(path) ?? path;
    return {
      readText: async (given) => {
        const path = actual(given);
        // 定義は保存済みの内容で見る (索引・ツリーと同じ版)
        const definition = this.workspace.definitionText(path);
        if (definition !== undefined) return definition;
        if (typeof this.text(path) !== 'string') await loaded(path);
        const text = this.text(path);
        if (typeof text !== 'string') throw new Error(`not found: ${path}`);
        return text;
      },
      readBytes: async (given) => {
        const path = actual(given);
        if (!this.bytes(path)) await loaded(path);
        const bytes = this.bytes(path);
        if (!bytes) throw new Error(`not found: ${path}`);
        return bytes;
      },
      exists: async (path) => this.workspace.listedPath(path) !== undefined,
    };
  }

  private async read(path: string): Promise<void> {
    const doc = this.workspace.document(path);
    if (doc?.dirty) {
      this.store(path, encode(doc.savedText));
      return;
    }
    try {
      this.store(path, await this.workspace.readCurrentBytes(path));
    } catch (cause) {
      this.files.delete(path);
      this.failures.set(path, cause);
    }
  }

  private store(path: string, bytes: Uint8Array): void {
    this.files.set(path, new StoredFile(bytes));
    this.failures.delete(path);
  }
}
