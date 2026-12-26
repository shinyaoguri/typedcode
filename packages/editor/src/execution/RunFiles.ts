/**
 * RunFiles - C / C++ と p5.js (#1296) の実行に渡す入力ファイルと、最後の実行が作った生成物 (#705)
 *
 * どちらもページの中のメモリにだけ持つ。IndexedDB・localStorage・sessionStorage・proof・export の ZIP・救出ファイルの
 * どれにも入れず、リロードで消える。入力は 1 組だけで、どのタブの実行にも同じものを渡す。生成物は最後の実行の
 * ものだけで、新しい実行が始まると空になる。停止した実行・古い実行の分は `CodeExecutionController` が渡さない
 * (`onOutputFiles`)。自由利用 (`ModeCapabilities.runFiles`) でだけ作る。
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

/** 最後の実行の生成物と、その実行を始めたタブ */
export interface RunOutput extends ExecutionOutput {
  ownerTabId: string | undefined;
  /** 受け取った時点のタブの名前 (実行中に閉じられていれば null) */
  ownerTabName: string | null;
}

export class RunFiles {
  /** エクスプローラーに出す入力は、利用者が足して外せるもの (授業の教材は `ClassRunFiles`) */
  readonly inputKind = 'editable' as const;
  private currentInputs: readonly ExecutionFile[] = [];
  private currentOutput: RunOutput | null = null;
  private readonly listeners = new Set<() => void>();

  /** 入力ファイル (追加した順) */
  get inputs(): readonly ExecutionFile[] {
    return this.currentInputs;
  }

  /** 最後の実行の生成物。まだ無い・実行中・停止した実行の後では null */
  get output(): RunOutput | null {
    return this.currentOutput;
  }

  /** 入力か生成物が変わるたびに呼ぶ。戻り値で外す */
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

  removeInput(path: string): void {
    this.currentInputs = this.currentInputs.filter((file) => file.path !== path);
    this.notify();
  }

  /**
   * この言語の実行に渡す入力。0 件でも空の配列を渡す (`output/` を用意して回収させるため)。C / C++ と p5.js
   * 以外では undefined (渡さない = 従来の実行)
   */
  inputFilesFor(language: string): readonly ExecutionFile[] | undefined {
    return supportsInputFiles(language) ? this.currentInputs : undefined;
  }

  /** 新しい実行が始まった。前の実行の生成物を捨てる */
  beginRun(): void {
    this.currentOutput = null;
    this.notify();
  }

  receiveOutput(output: ExecutionOutput, owner: { tabId: string | undefined; tabName: string | null }): void {
    this.currentOutput = { ...output, ownerTabId: owner.tabId, ownerTabName: owner.tabName };
    this.notify();
  }

  private check(added: readonly { path: string; size: number }[]): InputFileIssue[] {
    const existing = this.currentInputs.map(({ path, bytes }) => ({ path, size: bytes.length }));
    return checkInputFiles([...existing, ...added]);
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
