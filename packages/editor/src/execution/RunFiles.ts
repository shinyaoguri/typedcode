/**
 * RunFiles - C / C++ と p5.js (#1296) の実行に渡す入力ファイルと、実行が書いたファイル (#705 / #1306)
 *
 * どちらもページの中のメモリにだけ持つ。IndexedDB・localStorage・sessionStorage・proof・export の ZIP・救出ファイルの
 * どれにも入れず、リロードで消える。1 組だけで、どのタブの実行にも同じものを渡す。自由利用
 * (`ModeCapabilities.runFiles`) でだけ作る (授業・課題は毎回、配布時の教材から始める = `ClassRunFiles`)。
 *
 * **実行が書いたファイルは、次の実行に渡す (#1306)**。ローカルの作業フォルダと同じく、上書きは上書きした中身に、消した
 * ファイルは無い状態になる。停止した実行・古い実行の分は `CodeExecutionController` が渡さない (`onOutputFiles`) ので、
 * その前の状態のまま残る。入力の上限と名前の規則に収まらないファイルは、一覧には残すが次の実行に渡さず、理由を
 * `notCarried` に出す (そのまま渡すと、実行系が実行ごと断る)。
 *
 * 名前と大きさの検査は code-runtime の `checkInputFiles` が正本で、規則をここに写さない。
 */

import { type ExecutionOutput, supportsInputFiles } from '@typedcode/code-runtime/execution';
import {
  checkInputFiles,
  type ExecutionFile,
  type InputFileIssue,
  normalizeInputPath,
} from '@typedcode/code-runtime/files';
import { t } from '../i18n/index.js';

/** 追加するファイル (`File` のうち使う面だけ) */
export type InputFileSource = Pick<File, 'name' | 'size' | 'arrayBuffer'>;

/** 追加しなかった理由。実行側の検査の理由のほかに、ブラウザがファイルを読めなかった `read-failed` を持つ */
export type AddInputIssue = InputFileIssue | { code: 'read-failed'; path: string };

/** 実行を始めたタブ */
export interface RunOwner {
  ownerTabId: string | undefined;
  /** 受け取った時点のタブの名前 (実行中に削除されていれば null) */
  ownerTabName: string | null;
}

/** 実行が書いたファイル 1 つと、書いた実行を始めたタブ */
export interface WrittenFile extends ExecutionFile, RunOwner {}

/** ある実行の生成物と、その実行を始めたタブ */
export interface RunOutput extends ExecutionOutput, RunOwner {}

export class RunFiles {
  /** エクスプローラーに出す入力は、利用者が足して外せるもの (授業の教材は `ClassRunFiles`) */
  readonly inputKind = 'editable' as const;
  private currentInputs: readonly ExecutionFile[] = [];
  private currentWritten: readonly WrittenFile[] = [];
  private currentIssues: ExecutionOutput['issues'] = [];
  private readonly listeners = new Set<() => void>();

  /** 入力ファイル (追加した順) */
  get inputs(): readonly ExecutionFile[] {
    return this.currentInputs;
  }

  /** 実行が書いて、いまも残っているファイル (書かれた順) */
  get written(): readonly WrittenFile[] {
    return this.currentWritten;
  }

  /** 最後の実行で取り出せなかったものと、その理由 */
  get outputIssues(): ExecutionOutput['issues'] {
    return this.currentIssues;
  }

  /** 実行が書いたファイルのうち、次の実行に渡せないものと、その理由 */
  get notCarried(): readonly InputFileIssue[] {
    return this.carry().refused;
  }

  /** ファイルか理由が変わるたびに呼ぶ。戻り値で外す */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * 入力ファイルを足す。1 つでも断る理由があれば何も足さずに理由を返す (空の配列なら全部足した)。
   * 大きさと名前は中身を読む前に見る。読む間に一覧が変わりうるので、読んだ後にもう一度見る
   */
  async addInputs(files: readonly InputFileSource[]): Promise<AddInputIssue[]> {
    const paths = files.map(({ name }) => normalizeInputPath(name));
    const refused = this.check(files.map(({ size }, i) => ({ path: paths[i]!, size })));
    if (refused.length > 0) return refused;

    const read = await Promise.allSettled(files.map((file) => file.arrayBuffer()));
    const unreadable = paths.filter((_, i) => read[i]!.status === 'rejected');
    if (unreadable.length > 0) return unreadable.map((path) => ({ code: 'read-failed', path }));

    const added = read.flatMap((result, i) =>
      result.status === 'fulfilled' ? [{ path: paths[i]!, bytes: new Uint8Array(result.value) }] : []
    );
    const refusedAfterRead = this.check(added.map(({ path, bytes }) => ({ path, size: bytes.length })));
    if (refusedAfterRead.length > 0) return refusedAfterRead;

    this.currentInputs = [...this.currentInputs, ...added];
    this.notify();
    return [];
  }

  /** 入力ファイルか、実行が書いたファイルを、一覧から外す (次の実行には無い) */
  remove(path: string): void {
    this.drop(new Set([path]));
    this.notify();
  }

  /**
   * この言語の実行に渡すファイル。0 件でも空の配列を渡す (`output/` を用意して回収させるため)。C / C++ と p5.js
   * 以外では undefined (渡さない = 従来の実行)
   */
  inputFilesFor(language: string): readonly ExecutionFile[] | undefined {
    return supportsInputFiles(language) ? [...this.currentInputs, ...this.carry().carried] : undefined;
  }

  /** 新しい実行が始まった。前の実行の理由を消す (ファイルは残す) */
  beginRun(): void {
    this.currentIssues = [];
    this.notify();
  }

  receiveOutput(output: ExecutionOutput, owner: { tabId: string | undefined; tabName: string | null }): void {
    const written = output.files.map(({ path, bytes }) => ({
      path: normalizeInputPath(path),
      bytes,
      ownerTabId: owner.tabId,
      ownerTabName: owner.tabName,
    }));
    this.drop(new Set([...output.removedInputs, ...written.map(({ path }) => path)]));
    this.currentWritten = [...this.currentWritten, ...written];
    this.currentIssues = output.issues;
    this.notify();
  }

  private drop(paths: ReadonlySet<string>): void {
    this.currentInputs = this.currentInputs.filter(({ path }) => !paths.has(path));
    this.currentWritten = this.currentWritten.filter(({ path }) => !paths.has(path));
  }

  /** 書かれたファイルを、入力の規則に収まる範囲で前から選ぶ。収まらないものは理由を付けて分ける */
  private carry(): { carried: ExecutionFile[]; refused: InputFileIssue[] } {
    const entries = this.currentInputs.map(({ path, bytes }) => ({ path, size: bytes.length }));
    const carried: ExecutionFile[] = [];
    const refused: InputFileIssue[] = [];
    for (const { path, bytes } of this.currentWritten) {
      const entry = { path, size: bytes.length };
      const [issue] = checkInputFiles([...entries, entry], { allowOutputDir: true });
      if (issue) {
        refused.push({ code: issue.code, path });
        continue;
      }
      entries.push(entry);
      carried.push({ path, bytes });
    }
    return { carried, refused };
  }

  private check(added: readonly { path: string; size: number }[]): InputFileIssue[] {
    const written = this.carry().carried;
    const existing = [...this.currentInputs, ...written].map(({ path, bytes }) => ({ path, size: bytes.length }));
    // `output/` の中にあるのは、実行が書いたファイルだけ (利用者が足すファイルは File の名前で、`/` を含まない)
    return checkInputFiles([...existing, ...added], { allowOutputDir: true });
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/**
 * 生成物があったことをターミナルに知らせる行 (無ければ null)。名前は出さない (制御文字で端末の表示を操作されないよう、
 * 一覧はエクスプローラーに任せる)
 */
export function runOutputMessage({ files, issues }: ExecutionOutput): string | null {
  const parts = [
    ...(files.length > 0 ? [t('runFiles.terminalFiles', { count: files.length })] : []),
    ...(issues.length > 0 ? [t('runFiles.terminalIssues', { count: issues.length })] : []),
  ];
  return parts.length > 0 ? `$ ${parts.join(' ')}` : null;
}
