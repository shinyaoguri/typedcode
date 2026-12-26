/**
 * 実行が作業フォルダ (`WORKSPACE_DIR`) に書いた通常のファイルを、sandbox を閉じる前に読み出す (#992 / #1306)。
 *
 * 実行系が置いたファイル (`INTERNAL_WORKSPACE_FILES` と、呼び出し側が渡す複数のソース) と、渡したときのままの入力は、
 * 生成物に数えない。渡した入力がプログラムに消されていれば、その名前を返す (次の実行に残すかを決める側が使う)
 *
 * Wasmer の SDK のファイルの口 (`Sandbox.fs`) のうち使う面だけを型で受け、SDK は import しない。失敗は投げずに理由の
 * コードで返す (プログラムの終了コードや成否に混ぜないため)。`docs/pitfalls/code-execution.md` の #992 の項
 */

import { INTERNAL_WORKSPACE_FILES, OUTPUT_DIR, WORKSPACE_DIR } from '../c/workspaceLayout.js';
import {
  type ExecutionFile,
  isSafeOutputName,
  MAX_EXECUTION_FILE_BYTES,
  MAX_EXECUTION_TOTAL_BYTES,
  MAX_OUTPUT_DEPTH,
  MAX_OUTPUT_ENTRIES,
  MAX_OUTPUT_FILES,
  type OutputFileIssue,
  type OutputFileIssueCode,
} from './executionFiles.js';

/** 回収が使うファイルの口 (`Sandbox.fs` がこの形を満たす。パスはゲストの絶対パス) */
export interface OutputFileSystem {
  stat(path: string): Promise<{ kind: 'file' | 'directory'; size: number }>;
  readDir(path: string): Promise<readonly { name: string; kind: 'file' | 'directory' }[]>;
  readFile(path: string): Promise<Uint8Array>;
}

export interface CollectedOutput {
  outputFiles: ExecutionFile[];
  outputIssues: OutputFileIssue[];
  /** 渡した入力のうち、プログラムが消した (名前を変えた) もの */
  removedInputs: string[];
}

/** この実行に渡したもの */
export interface CollectInputs {
  /** 入力ファイル。`path` は sandbox に置いた名前 (`normalizeInputPath` を通したもの) */
  inputFiles: readonly ExecutionFile[];
  /** 実行系が直下に置いたソースの名前 (複数のソースの実行 = #713) */
  sourcePaths?: readonly string[];
}

/**
 * 作業フォルダの下の通常のファイルを読む。浅いフォルダから順に、フォルダの中は名前の順に見る (上限で切るときに、
 * 何が残るかを毎回同じにするため)。空のフォルダは何も残さない。
 *
 * @param isAborted run が停止されたか。待つたびに見て、停止されていたら null を返す (読んだ分も渡さない)
 */
export async function collectOutputFiles(
  fs: OutputFileSystem,
  { inputFiles, sourcePaths = [] }: CollectInputs,
  isAborted: () => boolean
): Promise<CollectedOutput | null> {
  const outputFiles: ExecutionFile[] = [];
  const outputIssues: OutputFileIssue[] = [];
  const issue = (code: OutputFileIssueCode, path?: string): void => {
    outputIssues.push(path === undefined ? { code } : { code, path });
  };
  const removedInputs: string[] = [];
  const collected: CollectedOutput = { outputFiles, outputIssues, removedInputs };
  const guest = (path: string): string => `${WORKSPACE_DIR}/${path}`;

  // symlink に置き換えられていれば、SDK の stat は directory 以外を返す (リンク先を見ない)
  const root = await fs.stat(guest(OUTPUT_DIR)).catch(() => null);
  if (isAborted()) return null;
  if (root?.kind !== 'directory') issue('output-dir-unavailable');

  const inputs = new Map(inputFiles.map(({ path, bytes }) => [path, bytes]));
  for (const path of inputs.keys()) {
    const kept = await fs.stat(guest(path)).catch(() => null);
    if (isAborted()) return null;
    if (!kept) removedInputs.push(path);
  }
  // 直下だけの名前。`output` がフォルダでなければ、上で知らせたので中身としては拾わない
  const skipped = new Set([...INTERNAL_WORKSPACE_FILES, ...sourcePaths]);
  if (root?.kind !== 'directory') skipped.add(OUTPUT_DIR);

  let entries = 0;
  let total = 0;
  // 深さは直下のフォルダ (`output/` など) を 0 段と数える
  const folders = [{ path: '', depth: -1 }];
  for (let next = folders.shift(); next; next = folders.shift()) {
    const { path: folder, depth } = next;
    const children = await fs.readDir(folder === '' ? WORKSPACE_DIR : guest(folder)).catch(() => null);
    if (isAborted()) return null;
    if (!children) {
      if (folder === '') issue('unreadable');
      else issue('unreadable', folder);
      continue;
    }

    for (const { name, kind } of [...children].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (folder === '' && skipped.has(name)) continue;
      if (++entries > MAX_OUTPUT_ENTRIES) {
        issue('too-many-entries');
        return collected;
      }
      const path = folder === '' ? name : `${folder}/${name}`;
      if (!isSafeOutputName(name)) {
        issue('unsafe-name', path);
        continue;
      }
      if (kind === 'directory') {
        if (depth >= MAX_OUTPUT_DEPTH) issue('too-deep', path);
        else folders.push({ path, depth: depth + 1 });
        continue;
      }
      const stat = await fs.stat(guest(path)).catch(() => null);
      if (isAborted()) return null;
      const input = inputs.get(path);
      if (input && stat?.kind === 'file' && stat.size === input.length) {
        const bytes = await fs.readFile(guest(path)).catch(() => null);
        if (isAborted()) return null;
        if (bytes && sameBytes(bytes, input)) continue;
      }
      if (outputFiles.length >= MAX_OUTPUT_FILES) {
        issue('too-many-files');
        return collected;
      }
      if (stat?.kind !== 'file') {
        issue('unreadable', path);
        continue;
      }
      const { size } = stat;
      if (size > MAX_EXECUTION_FILE_BYTES) {
        issue('file-too-large', path);
        continue;
      }
      if (total + size > MAX_EXECUTION_TOTAL_BYTES) {
        issue('total-too-large', path);
        continue;
      }
      const bytes = await fs.readFile(guest(path)).catch(() => null);
      if (isAborted()) return null;
      // SDK は symlink も `file` として返し、大きさはリンク先のパスの長さになる。今の SDK はその読み出しを断るが、
      // たどるようになっても作業フォルダの外の中身を渡さないよう、確かめた大きさと違う中身は捨てる
      if (bytes?.length !== size) {
        issue('unreadable', path);
        continue;
      }
      total += size;
      outputFiles.push({ path, bytes });
    }
  }
  return collected;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
