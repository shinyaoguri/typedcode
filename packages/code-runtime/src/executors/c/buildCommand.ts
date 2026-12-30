/**
 * ターミナルで打った `gcc` の引数 (#1619) を、sandbox の中の clang のドライバに渡せる形にする純粋関数。
 *
 * wasip1 の clang はホストの作業ディレクトリを使わず、相対パスを `/` から解決する。利用者には `/workspace` にいるように
 * 見せるので、入力のパスを `/workspace/…` に読み替え、ジョブの出力先 (`-o main.o`) も同じ場所へ移し、出力の文からは消す。
 *
 * `@wasmer/sdk` も executor も import しない (#617。シェルがメイン側で出力先を見るのにも使う)
 */

import { CLANG_TEMP_DIR, WORKSPACE_DIR } from './workspaceLayout.js';

/** 値を次の引数で受け取るオプションのうち、値がファイルかフォルダのもの */
const PATH_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '-o',
  '-I',
  '-L',
  '-include',
  '-imacros',
  '-isystem',
  '-iquote',
  '-idirafter',
  '-MF',
]);

/** 値を次の引数で受け取るオプションのうち、値がファイルではないもの */
const PLAIN_VALUE_OPTIONS: ReadonlySet<string> = new Set([
  '-D',
  '-U',
  '-l',
  '-x',
  '-u',
  '-z',
  '-MT',
  '-MQ',
  '-target',
  '-Xlinker',
  '-Xclang',
  '-Xpreprocessor',
  '-Xassembler',
]);

/** 値をくっつけて書けるオプション (`-Iinclude`・`-omain`) のうち、値がファイルかフォルダのもの */
const JOINED_PATH_OPTION = /^-([oIL])(.+)$/;

/** リンクまで進まないオプション */
const STOPS_BEFORE_LINK: ReadonlySet<string> = new Set(['-c', '-S', '-E', '-M', '-MM', '-fsyntax-only']);

/** コンパイルせずに情報だけを出すオプション */
const INFORMATION_ONLY = /^(--version|--help|-dumpversion|-dumpmachine|-print-.+|--print-.+)$/;

/** 読み取った `gcc` の引数 */
export interface GccArguments {
  /** パスを `/workspace/…` に読み替えた引数 */
  driverArgs: string[];
  /** 入力 (ソース・オブジェクトファイル) の名前。打った順で、`./` は外す */
  inputs: string[];
  /** `-o` の名前 (打っていなければ null)。`./` は外す */
  output: string | null;
  /** 実行ファイルを作るところまで進むか */
  links: boolean;
  /** ジョブを起こさず、ドライバに答えさせるだけか (`gcc --version`) */
  informationOnly: boolean;
}

/** `./main.c` と `main.c` を同じ名前にする */
export function withoutDotSlash(path: string): string {
  return path.replace(/^(?:\.\/+)+(?=.)/, '');
}

function toWorkspace(path: string): string {
  if (path.startsWith('/') || path === '-') return path;
  return path === '.' ? WORKSPACE_DIR : `${WORKSPACE_DIR}/${withoutDotSlash(path)}`;
}

/** 打った引数を読み取る。知らないオプションはそのまま clang に渡し、clang に断らせる */
export function readGccArguments(args: readonly string[]): GccArguments {
  const driverArgs: string[] = [];
  const inputs: string[] = [];
  let output: string | null = null;
  let links = true;
  let informationOnly = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    const joined = JOINED_PATH_OPTION.exec(arg);
    if (PATH_VALUE_OPTIONS.has(arg) || PLAIN_VALUE_OPTIONS.has(arg)) {
      driverArgs.push(arg);
      const value = args[++i];
      // 値が無ければ、足りないことを clang に言わせる
      if (value === undefined) break;
      driverArgs.push(PATH_VALUE_OPTIONS.has(arg) ? toWorkspace(value) : value);
      if (arg === '-o') output = withoutDotSlash(value);
    } else if (joined) {
      const [, option, value] = joined as unknown as [string, string, string];
      driverArgs.push(`-${option}${toWorkspace(value)}`);
      if (option === 'o') output = withoutDotSlash(value);
    } else if (arg.startsWith('-') && arg !== '-') {
      driverArgs.push(arg);
      if (STOPS_BEFORE_LINK.has(arg)) links = false;
      if (INFORMATION_ONLY.test(arg)) informationOnly = true;
    } else {
      driverArgs.push(toWorkspace(arg));
      inputs.push(withoutDotSlash(arg));
    }
  }
  return { driverArgs, inputs, output, links, informationOnly };
}

const TEMP_PREFIX = `${WORKSPACE_DIR}/${CLANG_TEMP_DIR}/`;
const WORKSPACE_PREFIX = `${WORKSPACE_DIR}/`;

/** ジョブの出力先が相対パス (`-o` を打たないときの `main.o`・`a.out`) なら、`/workspace/` に移す */
export function placeJobOutput(job: readonly string[]): string[] {
  return job.map((arg, i) => (job[i - 1] === '-o' ? toWorkspace(arg) : arg));
}

/** ジョブが作るファイルの、`/workspace/` からの相対パス。中間ファイルと標準出力は null */
export function jobOutputPath(job: readonly string[]): string | null {
  const flag = job.indexOf('-o');
  const path = flag >= 0 ? job[flag + 1] : undefined;
  if (!path?.startsWith(WORKSPACE_PREFIX) || path.startsWith(TEMP_PREFIX)) return null;
  return path.slice(WORKSPACE_PREFIX.length);
}

/**
 * `main` の無いプログラムか。WASI の起動コードは `main` を弱い参照で呼ぶので、`main` が無くてもリンクは通り、動かして
 * 初めて `unreachable` で落ちる。手元の gcc と同じくリンクのエラーにするため、リンカが足した穴埋めの関数の名前で見分ける
 */
export function lacksMain(wasm: Uint8Array): boolean {
  return new TextDecoder('latin1').decode(wasm).includes('undefined_weak:main');
}

/** 出力の文から sandbox の中の場所を消し、手元で打ったときと同じ見え方にする (`main.c:3:5: error: …`) */
export function tidyBuildOutput(text: string): string {
  return text.replaceAll(TEMP_PREFIX, '/tmp/').replaceAll(WORKSPACE_PREFIX, '');
}
