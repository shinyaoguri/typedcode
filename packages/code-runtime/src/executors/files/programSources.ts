/**
 * 複数のソースからなる C のプログラム (#713) の型・上限・名前の検査。
 *
 * 入口のタブ (`.c`) と、利用者が選んだほかの C のタブ (`.c` / `.h`) を、それぞれの名前で `/workspace/` に置いて
 * 1 回の clang でコンパイル・リンクする。検査は純粋関数で、`@wasmer/sdk` も executor も import しない (#617)。
 * 画面が実行の前に同じ関数で断り (記録しない)、実行系も Worker の内側 (`CExecutor`) でもう一度断る。
 * 理由はコードで返し、文言は持たない (翻訳は画面が持つ)。
 *
 * 置く名前は正規化しない (渡された文字列のまま置く)。診断に出るファイル名と、controller がマーカーを付けるタブを
 * 決める表のキーを同じ文字列にするため。重複と衝突だけは、入力ファイル (#992) と同じく NFC + 小文字で畳んで比べる
 */

import { C_SOURCE_FILE, INTERNAL_WORKSPACE_FILES, OUTPUT_DIR } from '../c/workspaceLayout.js';
import { type ExecutionFileIssue, foldPath, hasInvalidCharacter } from './executionFiles.js';

/** 入口以外のファイル 1 つ。`path` は `/workspace/` の直下に置く名前 (区切りを含まない) */
export interface ProgramSourceFile {
  path: string;
  code: string;
}

export interface ProgramSources {
  /** 入口のファイル名 (`.c`)。run の `code` を `/workspace/<entryPath>` に置く */
  entryPath: string;
  /** 入口以外のファイル。`.c` は翻訳単位としてコンパイル・リンクし、`.h` は置くだけ */
  files: readonly ProgramSourceFile[];
}

/** 入口を含むファイルの件数の上限 */
export const MAX_PROGRAM_SOURCES = 32;

/** 複数のソースの名前を断る理由 */
export const PROGRAM_SOURCE_ISSUE_CODES = [
  /** 空・`/` か `\` を含む・制御文字や対になっていないサロゲートを含む・`.` / `..`・拡張子の前が空 (`.c`) */
  'invalid-name',
  /** 入口が `.c` で終わらない */
  'entry-not-source',
  /** 入口以外が `.c` / `.h` のどちらでもない */
  'bad-extension',
  /** 実行系が `/workspace/` の直下に置く・作る名前 (`main.c` は除く) */
  'reserved-name',
  /** 入口かほかのファイルと同じ (NFC に正規化し、大文字と小文字を区別せずに比べる) */
  'duplicate-path',
  /** 入力ファイル (#992) のパスの先頭の区切りと同じ */
  'input-conflict',
  /** 入口を含めて `MAX_PROGRAM_SOURCES` を超えた */
  'too-many-files',
] as const;
export type ProgramSourceIssueCode = (typeof PROGRAM_SOURCE_ISSUE_CODES)[number];
export type ProgramSourceIssue = ExecutionFileIssue<ProgramSourceIssueCode>;

const C_SOURCE_SUFFIX = '.c';
const C_HEADER_SUFFIX = '.h';

/** C のソースの名前か (`.c` で終わり、その前に 1 文字以上ある。小文字の `.c` だけ: clang は `.C` を C++ として扱う) */
export function isCSourcePath(path: string): boolean {
  return path.length > C_SOURCE_SUFFIX.length && path.endsWith(C_SOURCE_SUFFIX);
}

/** C のヘッダの名前か (`.h` で終わり、その前に 1 文字以上ある。小文字の `.h` だけ) */
export function isCHeaderPath(path: string): boolean {
  return path.length > C_HEADER_SUFFIX.length && path.endsWith(C_HEADER_SUFFIX);
}

/**
 * 利用者のファイルに使わせない名前。複数のソースの run は `C_SOURCE_FILE` (`main.c`) を使わない (入口を自分の名前で置く)
 * ので、`main.c` だけは許す
 */
const RESERVED_NAMES: ReadonlySet<string> = new Set(
  [...INTERNAL_WORKSPACE_FILES.filter((name) => name !== C_SOURCE_FILE), OUTPUT_DIR].map(foldPath)
);

/** 名前 1 つの書き方の問題 (ほかの名前とは比べない) */
function isInvalidName(name: string): boolean {
  return (
    name === '' ||
    name.includes('/') ||
    name.includes('\\') ||
    hasInvalidCharacter(name) ||
    name === '.' ||
    name === '..' ||
    // 拡張子の前が空 (`.c`・`.h`)
    name.lastIndexOf('.') === 0
  );
}

/**
 * 入口とほかのファイルの名前を検査し、見つけた問題を返す (空の配列なら渡してよい)。
 *
 * `inputPaths` は同じ run の入力ファイル (#992) のパス (`normalizeInputPath` 済み)。順番は件数 → 1 つずつ (入口、
 * 続けて `paths` の順。1 つにつき理由は 1 つ)。件数が上限を超えていたら、中は見ずに返す
 */
export function checkProgramSources(
  entryPath: string,
  paths: readonly string[],
  inputPaths: readonly string[] = []
): ProgramSourceIssue[] {
  if (paths.length + 1 > MAX_PROGRAM_SOURCES) return [{ code: 'too-many-files' }];

  const inputTops = new Set(inputPaths.map((path) => foldPath(path.split('/')[0] as string)));
  const issues: ProgramSourceIssue[] = [];
  const seen = new Set<string>();
  const check = (path: string, isEntry: boolean): void => {
    let code: ProgramSourceIssueCode | null = null;
    if (isInvalidName(path)) code = 'invalid-name';
    else if (isEntry && !isCSourcePath(path)) code = 'entry-not-source';
    else if (!isEntry && !isCSourcePath(path) && !isCHeaderPath(path)) code = 'bad-extension';
    else if (RESERVED_NAMES.has(foldPath(path))) code = 'reserved-name';
    if (code) {
      issues.push({ code, path });
      return;
    }
    const folded = foldPath(path);
    if (seen.has(folded)) issues.push({ code: 'duplicate-path', path });
    else if (inputTops.has(folded)) issues.push({ code: 'input-conflict', path });
    seen.add(folded);
  };

  check(entryPath, true);
  for (const path of paths) check(path, false);
  return issues;
}
