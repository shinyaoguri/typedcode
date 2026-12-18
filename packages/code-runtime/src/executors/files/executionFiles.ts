/**
 * 実行に渡す入力ファイルと、実行が作った生成物 (#992) の型・上限・検査。
 *
 * 検査は純粋関数で、`@wasmer/sdk` も executor も import しない (#617)。executor (`CExecutor`) が sandbox を作る前に
 * 通すほか、ファイルを選ぶ画面も、中身を読み込む前に同じ関数で断れるようにする (大きさだけを渡す)。
 * 理由はコードで返し、文言は持たない (翻訳は画面が持つ)
 */

import { INTERNAL_WORKSPACE_FILES, OUTPUT_DIR } from '../c/workspaceLayout.js';

/** 実行に渡す・実行が作ったファイル 1 つ。`path` は作業ディレクトリからの相対パス (区切りは `/`) */
export interface ExecutionFile {
  path: string;
  bytes: Uint8Array;
}

/** 入力ファイルの件数の上限 */
export const MAX_INPUT_FILES = 32;
/** 回収する生成物の件数の上限 */
export const MAX_OUTPUT_FILES = 64;
/** ファイル 1 つの大きさの上限 (入力・生成物とも)。バイト */
export const MAX_EXECUTION_FILE_BYTES = 16 * 1024 * 1024;
/** 合計の大きさの上限 (入力・生成物それぞれ)。バイト */
export const MAX_EXECUTION_TOTAL_BYTES = 32 * 1024 * 1024;
/** 生成物を探す深さの上限 (`output/` の下のフォルダの段数)。`output/a/b/x.txt` は 2 段 */
export const MAX_OUTPUT_DEPTH = 8;
/** 生成物を探すときに見る項目 (ファイルとフォルダ) の数の上限。空のフォルダばかりを無数に作られても終わるようにする */
export const MAX_OUTPUT_ENTRIES = 1024;

/** 入力ファイルを断る理由 */
export const INPUT_FILE_ISSUE_CODES = [
  /** パスが空 */
  'empty-path',
  /** `/` で始まる */
  'absolute-path',
  /** 空の区切り (`a//b`・末尾の `/`) */
  'empty-segment',
  /** `.` か `..` の区切り */
  'dot-segment',
  /** `\` を含む */
  'backslash',
  /** NUL・制御文字・対になっていないサロゲートを含む */
  'invalid-character',
  /** ほかの入力と同じ (NFC に正規化し、大文字と小文字を区別せずに比べる) */
  'duplicate-path',
  /** ほかの入力のフォルダと同じ名前 (`a` と `a/b`) */
  'path-conflict',
  /** 実行系が使うファイルの名前 (`INTERNAL_WORKSPACE_FILES`) */
  'reserved-name',
  /** 生成物のフォルダ (`OUTPUT_DIR`) か、その中 */
  'output-conflict',
  /** 件数が `MAX_INPUT_FILES` を超えた */
  'too-many-files',
  /** 大きさが `MAX_EXECUTION_FILE_BYTES` を超えた */
  'file-too-large',
  /** 合計が `MAX_EXECUTION_TOTAL_BYTES` を超えた */
  'total-too-large',
] as const;
export type InputFileIssueCode = (typeof INPUT_FILE_ISSUE_CODES)[number];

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

/**
 * ファイルを断った・回収できなかった理由 1 つ。`path` は対象のパスで、件数や合計など全体の話なら無い。
 * 断った名前をそのまま持つので制御文字を含みうる (画面には文字として出し、ターミナルには逃がさずに出さない)
 */
export interface ExecutionFileIssue<Code extends string> {
  code: Code;
  path?: string;
}
export type InputFileIssue = ExecutionFileIssue<InputFileIssueCode>;
export type OutputFileIssue = ExecutionFileIssue<OutputFileIssueCode>;

/** 検査に渡す入力ファイルの形 (中身は要らない。画面は `File.size` を渡して、読み込む前に断れる) */
export interface InputFileEntry {
  path: string;
  /** 大きさ (バイト) */
  size: number;
}

// C0・DEL・C1 の制御文字。表示やファイル名の扱いを乱すので、入力でも生成物でも名前に使わせない
// biome-ignore lint/suspicious/noControlCharactersInRegex: 制御文字を見つけるための検査
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f]/;
/** 対になっていないサロゲート (UTF-8 にできず、sandbox では別の名前に化ける) */
const LONE_SURROGATE = /\p{Surrogate}/u;

/**
 * 名前に使わせない文字 (NUL・制御文字・対になっていないサロゲート) を含むか。`\` は別の理由として返すので含めない。
 * 複数のソースの名前の検査 (`programSources.ts`。#713) も同じ判定を使う
 */
export function hasInvalidCharacter(text: string): boolean {
  return CONTROL_CHARACTERS.test(text) || LONE_SURROGATE.test(text);
}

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

/**
 * 入力ファイルを sandbox に置くときのパス。NFC に揃える: macOS のファイル名は濁点などが分かれた形 (NFD) で渡りうるが、
 * 打ったコードの `fopen("データ.txt")` は NFC なので、そのままでは開けない
 */
export function normalizeInputPath(path: string): string {
  return path.normalize('NFC');
}

/**
 * 重複と衝突を比べるときの形。大文字と小文字だけが違う名前も同じとみなす (区別しない PC へ持ち出すと潰し合うため)。
 * 複数のソースの名前 (`programSources.ts`。#713) も同じ形で比べる
 */
export function foldPath(path: string): string {
  return normalizeInputPath(path).toLowerCase();
}

const RESERVED_NAMES: ReadonlySet<string> = new Set(INTERNAL_WORKSPACE_FILES.map(foldPath));
const FOLDED_OUTPUT_DIR = foldPath(OUTPUT_DIR);

/** パス 1 つの書き方の問題 (ほかの入力とは比べない)。無ければ null */
function pathIssue(path: string): InputFileIssueCode | null {
  if (path === '') return 'empty-path';
  if (hasInvalidCharacter(path)) return 'invalid-character';
  if (path.includes('\\')) return 'backslash';
  if (path.startsWith('/')) return 'absolute-path';
  const segments = path.split('/');
  if (segments.includes('')) return 'empty-segment';
  if (segments.some((segment) => segment === '.' || segment === '..')) return 'dot-segment';
  // 実行系のファイルと生成物のフォルダは直下にある。`main.c/x` のように、その名前をフォルダに使うのも衝突する
  const top = foldPath(segments[0] as string);
  if (RESERVED_NAMES.has(top)) return 'reserved-name';
  if (top === FOLDED_OUTPUT_DIR) return 'output-conflict';
  return null;
}

/** パスの途中のフォルダ (`a/b/c` なら `a` と `a/b`) */
function parentsOf(path: string): string[] {
  const segments = path.split('/');
  return segments.slice(1).map((_, index) => segments.slice(0, index + 1).join('/'));
}

/**
 * 入力ファイルの一覧を検査し、見つけた問題を返す (空の配列なら渡してよい)。
 *
 * 順番は件数 → 1 つずつ (渡された順。1 つにつき理由は 1 つ) → 合計。件数が上限を超えていたら、中は見ずに返す
 */
export function checkInputFiles(files: readonly InputFileEntry[]): InputFileIssue[] {
  if (files.length > MAX_INPUT_FILES) return [{ code: 'too-many-files' }];

  const issues: InputFileIssue[] = [];
  const seenFiles = new Set<string>();
  const seenFolders = new Set<string>();
  let total = 0;
  for (const { path, size } of files) {
    const code = pathIssue(path) ?? (size > MAX_EXECUTION_FILE_BYTES ? 'file-too-large' : null);
    if (code) {
      issues.push({ code, path });
      continue;
    }
    total += size;
    const folded = foldPath(path);
    const parents = parentsOf(folded);
    if (seenFiles.has(folded)) issues.push({ code: 'duplicate-path', path });
    else if (seenFolders.has(folded) || parents.some((parent) => seenFiles.has(parent))) {
      issues.push({ code: 'path-conflict', path });
    }
    seenFiles.add(folded);
    for (const parent of parents) seenFolders.add(parent);
  }
  if (total > MAX_EXECUTION_TOTAL_BYTES) issues.push({ code: 'total-too-large' });
  return issues;
}
