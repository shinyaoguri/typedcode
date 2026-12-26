/**
 * プログラムに渡す入力ファイルの規則 (#992): 使えるパス・予約名・件数と大きさの上限と、断る理由。
 *
 * 実行系 (code-runtime の `CExecutor`)・ファイルを選ぶ画面・教材ファイル入りの配布物 (`classPackage.ts`。ADR-0715) が
 * 同じ規則を通る。配布物を読む shared は code-runtime に依存できないので、正本をここに置く (#1256)。code-runtime の
 * `./files` はここから再 export する。
 *
 * 純粋関数だけで、何も import しない: code-runtime は `@typedcode/shared/input-files` から読み、shared の入口
 * (jszip など) を clang の worker に連れ込まない。理由はコードで返し、文言は持たない (翻訳は画面が持つ)
 */

/** 入力ファイルの件数の上限 */
export const MAX_INPUT_FILES = 32;
/** ファイル 1 つの大きさの上限 (入力・生成物とも)。バイト */
export const MAX_EXECUTION_FILE_BYTES = 16 * 1024 * 1024;
/** 合計の大きさの上限 (入力・生成物それぞれ)。バイト */
export const MAX_EXECUTION_TOTAL_BYTES = 32 * 1024 * 1024;

/**
 * 入力ファイルに使えない名前。実行系が作業ディレクトリの直下に置く・作るファイルで、配布物の形式の規則でもある
 * (docs/system-spec.md §4.8.1)。code-runtime の `INTERNAL_WORKSPACE_FILES` と同じであることは code-runtime の
 * テスト (`executionFiles.test.ts`) が見張る。増やすと、これまで開けた配布物を断ることになる
 */
export const RESERVED_INPUT_NAMES: readonly string[] = [
  'main.c',
  'main.cpp',
  '__typedcode_stdout.c',
  '__typedcode_stdout.cpp',
  'main.wasm',
  '.typedcode-clang',
];

/** 生成物のフォルダ。入力ファイルはこの名前と、その中を使えない (code-runtime の `OUTPUT_DIR` と同じ) */
export const RESERVED_OUTPUT_DIR = 'output';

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
  /** 実行系が使うファイルの名前 (`RESERVED_INPUT_NAMES`) */
  'reserved-name',
  /** 生成物のフォルダ (`RESERVED_OUTPUT_DIR`) か、その中 */
  'output-conflict',
  /** 件数が `MAX_INPUT_FILES` を超えた */
  'too-many-files',
  /** 大きさが `MAX_EXECUTION_FILE_BYTES` を超えた */
  'file-too-large',
  /** 合計が `MAX_EXECUTION_TOTAL_BYTES` を超えた */
  'total-too-large',
] as const;
export type InputFileIssueCode = (typeof INPUT_FILE_ISSUE_CODES)[number];

/**
 * ファイルを断った・回収できなかった理由 1 つ。`path` は対象のパスで、件数や合計など全体の話なら無い。
 * 断った名前をそのまま持つので制御文字を含みうる (画面には文字として出し、ターミナルには逃がさずに出さない)
 */
export interface ExecutionFileIssue<Code extends string> {
  code: Code;
  path?: string;
}
export type InputFileIssue = ExecutionFileIssue<InputFileIssueCode>;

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
 * 複数のソースの名前の検査 (code-runtime の `programSources.ts`。#713) も同じ判定を使う
 */
export function hasInvalidCharacter(text: string): boolean {
  return CONTROL_CHARACTERS.test(text) || LONE_SURROGATE.test(text);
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
 * 複数のソースの名前 (code-runtime の `programSources.ts`。#713) も同じ形で比べる
 */
export function foldPath(path: string): string {
  return normalizeInputPath(path).toLowerCase();
}

const RESERVED_NAMES: ReadonlySet<string> = new Set(RESERVED_INPUT_NAMES.map(foldPath));
const FOLDED_OUTPUT_DIR = foldPath(RESERVED_OUTPUT_DIR);

export interface InputFileCheckOptions {
  /**
   * `output/` の中のパスを使ってよいか (フォルダと同じ名前のファイルは、許しても断る)。前の実行が書いたファイルを次の
   * 実行に渡すとき (#1306) と、実行系の内側の検査だけが許す。利用者が足すファイルと配布物は、許さない
   */
  allowOutputDir?: boolean;
}

/** パス 1 つの書き方の問題 (ほかの入力とは比べない)。無ければ null */
function pathIssue(path: string, allowOutputDir: boolean): InputFileIssueCode | null {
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
  // 大文字と小文字だけが違う `Output/x` は、フォルダが 2 つになるので許さない
  const inOutputDir = segments[0] === RESERVED_OUTPUT_DIR && segments.length > 1;
  if (top === FOLDED_OUTPUT_DIR && !(allowOutputDir && inOutputDir)) return 'output-conflict';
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
export function checkInputFiles(
  files: readonly InputFileEntry[],
  { allowOutputDir = false }: InputFileCheckOptions = {}
): InputFileIssue[] {
  if (files.length > MAX_INPUT_FILES) return [{ code: 'too-many-files' }];

  const issues: InputFileIssue[] = [];
  const seenFiles = new Set<string>();
  const seenFolders = new Set<string>();
  let total = 0;
  for (const { path, size } of files) {
    const code = pathIssue(path, allowOutputDir) ?? (size > MAX_EXECUTION_FILE_BYTES ? 'file-too-large' : null);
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
