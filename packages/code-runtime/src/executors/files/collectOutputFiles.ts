/**
 * 実行が `OUTPUT_DIR` の下に書いた通常のファイルを、sandbox を閉じる前に読み出す (#992)。
 *
 * Wasmer の SDK のファイルの口 (`Sandbox.fs`) のうち使う面だけを型で受け、SDK は import しない。失敗は投げずに理由の
 * コードで返す (プログラムの終了コードや成否に混ぜないため)。`docs/pitfalls/code-execution.md` の #992 の項
 */

import { OUTPUT_DIR, WORKSPACE_DIR } from '../c/workspaceLayout.js';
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
}

/**
 * `OUTPUT_DIR` の下の通常のファイルを読む。浅いフォルダから順に、フォルダの中は名前の順に見る (上限で切るときに、
 * 何が残るかを毎回同じにするため)。空のフォルダは何も残さない。
 *
 * @param isAborted run が停止されたか。待つたびに見て、停止されていたら null を返す (読んだ分も渡さない)
 */
export async function collectOutputFiles(
  fs: OutputFileSystem,
  isAborted: () => boolean
): Promise<CollectedOutput | null> {
  const outputFiles: ExecutionFile[] = [];
  const outputIssues: OutputFileIssue[] = [];
  const issue = (code: OutputFileIssueCode, path?: string): void => {
    outputIssues.push(path === undefined ? { code } : { code, path });
  };
  const collected: CollectedOutput = { outputFiles, outputIssues };
  const guest = (path: string): string => `${WORKSPACE_DIR}/${path}`;

  // symlink に置き換えられていれば、SDK の stat は directory 以外を返す (リンク先を見ない)
  const root = await fs.stat(guest(OUTPUT_DIR)).catch(() => null);
  if (isAborted()) return null;
  if (root?.kind !== 'directory') {
    issue('output-dir-unavailable');
    return collected;
  }

  let entries = 0;
  let total = 0;
  const folders = [{ path: OUTPUT_DIR, depth: 0 }];
  for (let next = folders.shift(); next; next = folders.shift()) {
    const { path: folder, depth } = next;
    const children = await fs.readDir(guest(folder)).catch(() => null);
    if (isAborted()) return null;
    if (!children) {
      issue('unreadable', folder);
      continue;
    }

    for (const { name, kind } of [...children].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (++entries > MAX_OUTPUT_ENTRIES) {
        issue('too-many-entries');
        return collected;
      }
      const path = `${folder}/${name}`;
      if (!isSafeOutputName(name)) {
        issue('unsafe-name', path);
        continue;
      }
      if (kind === 'directory') {
        if (depth >= MAX_OUTPUT_DEPTH) issue('too-deep', path);
        else folders.push({ path, depth: depth + 1 });
        continue;
      }
      if (outputFiles.length >= MAX_OUTPUT_FILES) {
        issue('too-many-files');
        return collected;
      }

      const stat = await fs.stat(guest(path)).catch(() => null);
      if (isAborted()) return null;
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
      // たどるようになっても `output/` の外の中身を渡さないよう、確かめた大きさと違う中身は捨てる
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
