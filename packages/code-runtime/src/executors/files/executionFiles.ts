/**
 * 実行に渡す入力ファイルと、実行が作った生成物 (#992) の型・上限・検査。
 *
 * 入力ファイルの規則 (使えるパス・予約名・上限・断る理由) の正本は shared の `exam/inputFiles.ts` (教材ファイル入りの
 * 配布物も同じ規則を通るため。#1256)。ここは再 export し、生成物の側だけを持つ。検査は純粋関数で、`@wasmer/sdk` も
 * executor も import しない (#617)。shared からは `./input-files` だけを読む (入口を読むと jszip などが clang の
 * worker に入る)
 */

import { type ExecutionFileIssue, hasInvalidCharacter } from '@typedcode/shared/input-files';

export {
  checkInputFiles,
  foldPath,
  hasInvalidCharacter,
  INPUT_FILE_ISSUE_CODES,
  MAX_EXECUTION_FILE_BYTES,
  MAX_EXECUTION_TOTAL_BYTES,
  MAX_INPUT_FILES,
  normalizeInputPath,
} from '@typedcode/shared/input-files';
export type {
  ExecutionFileIssue,
  InputFileEntry,
  InputFileIssue,
  InputFileIssueCode,
} from '@typedcode/shared/input-files';

/** 実行に渡す・実行が作ったファイル 1 つ。`path` は作業ディレクトリからの相対パス (区切りは `/`) */
export interface ExecutionFile {
  path: string;
  bytes: Uint8Array;
}

/**
 * 入力ファイル (#992) を渡せる言語。ターミナルの実行も非対話の実行 (#1256) もこの言語に絞る。C / C++ は作業ディレクトリの
 * ファイルとして読み、生成物も返す。p5.js (#1296。自由利用だけ) は `loadImage` / `loadJSON` で読むだけで、生成物は無い
 */
export const INPUT_FILES_LANGUAGES: readonly string[] = ['c', 'cpp', 'p5js'];

/** 言語が入力ファイルを受け取れるか (#992) */
export function supportsInputFiles(language: string): boolean {
  return INPUT_FILES_LANGUAGES.includes(language);
}

/** 回収する生成物の件数の上限 */
export const MAX_OUTPUT_FILES = 64;
/** 生成物を探す深さの上限 (`output/` の下のフォルダの段数)。`output/a/b/x.txt` は 2 段 */
export const MAX_OUTPUT_DEPTH = 8;
/** 生成物を探すときに見る項目 (ファイルとフォルダ) の数の上限。空のフォルダばかりを無数に作られても終わるようにする */
export const MAX_OUTPUT_ENTRIES = 1024;

/** 生成物を回収できなかった理由 */
export const OUTPUT_FILE_ISSUE_CODES = [
  /** `OUTPUT_DIR` が無い・フォルダでない (プログラムが消した・置き換えた) */
  'output-dir-unavailable',
  /** 読めない。通常のファイルでないもの (symlink) も、SDK が種類を区別しないのでここに入る */
  'unreadable',
  /** 名前に `\`・制御文字を含む */
  'unsafe-name',
  /** 大きさが `MAX_EXECUTION_FILE_BYTES` を超えた */
  'file-too-large',
  /** 読むと合計が `MAX_EXECUTION_TOTAL_BYTES` を超える */
  'total-too-large',
  /** 件数が `MAX_OUTPUT_FILES` を超えた (以降は探していない) */
  'too-many-files',
  /** 項目の数が `MAX_OUTPUT_ENTRIES` を超えた (以降は探していない) */
  'too-many-entries',
  /** フォルダが `MAX_OUTPUT_DEPTH` より深い (その中は探していない) */
  'too-deep',
] as const;
export type OutputFileIssueCode = (typeof OUTPUT_FILE_ISSUE_CODES)[number];
export type OutputFileIssue = ExecutionFileIssue<OutputFileIssueCode>;

/** 生成物のファイル名・フォルダ名として渡してよいか */
export function isSafeOutputName(name: string): boolean {
  return (
    name !== '' &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !hasInvalidCharacter(name)
  );
}
