/**
 * run に渡す入力 (引数・入力ファイル・複数のソース) の複製と、言語が受け取れるものの選別 (#1349)。
 *
 * どれも状態と副作用を持たない。選別の結果は、executor に渡す値・記録に載せる値・ターミナルに出す行の 3 つで、
 * `CodeExecutionController.run` がそれぞれを決まった順に使う。
 */

import type { CodeExecutionSource } from '@typedcode/shared';
import { type ExecutionFile, supportsInputFiles } from '../executors/files/executionFiles.js';
import type { ExecutionOptions } from '../executors/interfaces/ILanguageExecutor.js';

/** コンパイル型言語 */
const COMPILED_LANGUAGES = ['c', 'cpp'];

/** コンパイル型の言語か */
export function isCompiledLanguage(language: string): boolean {
  return COMPILED_LANGUAGES.includes(language);
}

/** プログラムの引数 (#712) を渡せる言語。ほかの言語では引数を渡さず、その旨をターミナルに出す */
export const ARGS_LANGUAGES: readonly string[] = ['c', 'cpp'];

/** 言語がプログラムの引数 (#712) を受け取れるか */
export function supportsProgramArgs(language: string): boolean {
  return ARGS_LANGUAGES.includes(language);
}

/** 複数のソースをまとめてコンパイルできる言語 (#713。C だけ。C++ は対象外)。ほかの言語では渡さず、その旨をターミナルに出す */
export const PROGRAM_SOURCES_LANGUAGES: readonly string[] = ['c'];

/** 言語が複数のソースからなるプログラム (#713) を受け取れるか */
export function supportsProgramSources(language: string): boolean {
  return PROGRAM_SOURCES_LANGUAGES.includes(language);
}

/** 複数のソースからなる C のプログラム (#713) の、ほかのファイル 1 つ */
export interface ExecutionProgramFile {
  /** `/workspace/` の直下に置く名前 (拡張子込み。`.c` / `.h`) */
  path: string;
  code: string;
  /** そのファイルのタブ (診断のマーカーを付ける先)。無ければ、そのファイルの診断はマーカーにしない */
  tabId?: string;
  /**
   * そのファイルのタブの proof のチェーンの根 (export した proof の `typingProofData.initialEventChainHash`)。
   * start の `sources` に名前と組にして記録するだけの不透明な文字列で、実行系には渡さない。無ければ記録でも省く
   */
  chainRoot?: string;
}

/** 複数のソースからなる C のプログラム (#713) */
export interface ExecutionProgram {
  /** 入口のファイル名 (`.c`)。`ExecutionTarget.code` をこの名前で置く。診断は所有タブに付ける */
  entryPath: string;
  /** 入口のタブ (所有タブ) の proof のチェーンの根。`ExecutionProgramFile.chainRoot` と同じ扱い */
  entryChainRoot?: string;
  /** 入口以外のファイル */
  files: readonly ExecutionProgramFile[];
}

/**
 * ターミナルに出す引数 (#712) や入力ファイルのパス (#992) の 1 つを JSON の文字列にする。`JSON.stringify` は C1 制御文字
 * (U+0080〜U+009F) をそのまま残し、xterm は U+009B を CSI として解釈するので、値で端末の表示を
 * 操作できてしまう。C1 も JSON と同じ形 (`\u` と小文字 16 進 4 桁) に逃がす
 */
function quoteForTerminal(value: string): string {
  return JSON.stringify(value).replace(
    /[\u0080-\u009f]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

/**
 * チェーンの根 (#713) があるときだけ `{ chainRoot }`。省略・null はキーを置かない (記録の正準化 C は `undefined` の
 * 値を拒否する)
 */
function withChainRoot(chainRoot: string | null | undefined): { chainRoot?: string } {
  return typeof chainRoot === 'string' ? { chainRoot } : {};
}

/**
 * 複数のソース (#713) を要素ごとに写す (呼び出し側の配列・要素を後から変えても、写しは変わらない)。
 * タブとチェーンの根は、あるときだけキーを置く
 */
function copyProgram(program: ExecutionProgram): ExecutionProgram {
  return {
    entryPath: program.entryPath,
    ...(typeof program.entryChainRoot === 'string' ? { entryChainRoot: program.entryChainRoot } : {}),
    files: program.files.map(({ path, code, tabId, chainRoot }) => ({
      path,
      code,
      ...(tabId === undefined ? {} : { tabId }),
      ...withChainRoot(chainRoot),
    })),
  };
}

/** start の記録に載せる、使ったファイルの全部 (#713。入口が先頭)。名前と、そのタブの proof のチェーンの根 */
function programSources(program: ExecutionProgram): CodeExecutionSource[] {
  return [
    { path: program.entryPath, ...withChainRoot(program.entryChainRoot) },
    ...program.files.map(({ path, chainRoot }) => ({ path, ...withChainRoot(chainRoot) })),
  ];
}

/** run に渡された入力。どれも `copyRunInputs` の写しで、run の間は変わらない */
export interface RunInputs {
  args: readonly string[];
  inputFiles: readonly ExecutionFile[] | undefined;
  program: ExecutionProgram | undefined;
}

/**
 * 入力を複製して固定する。最初の await より前に呼ぶこと (実行中の編集・改名・タブの削除・別タブの引数が混ざらない)。
 * バイト列の `slice` は、呼び出し側が大きなバッファの一部を渡していても、その範囲だけを写す
 */
export function copyRunInputs(target: Partial<RunInputs>): RunInputs {
  return {
    args: target.args ? [...target.args] : [],
    inputFiles: target.inputFiles?.map(({ path, bytes }) => ({ path, bytes: bytes.slice() })),
    program: target.program && copyProgram(target.program),
  };
}

/** 選別の結果 */
export interface SelectedInputs {
  /** executor に渡す options。渡すものが無ければ undefined (従来と同じ呼び出しにする。argc = 1 の挙動を変えない) */
  options: ExecutionOptions | undefined;
  /** この run で使う複数のソース。受け取れない言語では undefined で、ほかはすべて単一ファイルの run と同じになる */
  program: ExecutionProgram | undefined;
  /** start の記録に載せるソースの一覧 (`program` があるときだけ) */
  sources: CodeExecutionSource[] | undefined;
  /** 実行の始まりにターミナルへ順に出す行 */
  terminalLines: string[];
}

/**
 * 入力のうち、言語が受け取れるものを選ぶ。受け取れないものも黙って捨てない: 使うならその一覧を、渡せない言語なら
 * その旨を 1 行出す
 */
export function selectRunInputs(
  run: { language: string; langName: string; filename: string },
  { args, inputFiles, program }: RunInputs
): SelectedInputs {
  const { language, langName, filename } = run;
  const argsSupported = supportsProgramArgs(language);
  const filesSupported = supportsInputFiles(language);
  const passedProgram = program && supportsProgramSources(language) ? program : undefined;
  const sources = passedProgram && programSources(passedProgram);

  const terminalLines = [
    isCompiledLanguage(language)
      ? `$ Compiling ${langName} program (${filename})...\n`
      : `$ Running ${langName} (${filename})...\n`,
  ];
  if (sources) {
    terminalLines.push(`$ Sources (${sources.length}): ${quoteList(sources.map(({ path }) => path))}\n`);
  } else if (program) {
    terminalLines.push(`$ Program sources are not supported for ${langName}; running ${filename} alone\n`);
  }
  if (args.length > 0) {
    terminalLines.push(
      argsSupported
        ? `$ Arguments (${args.length}): ${quoteList(args)}\n`
        : `$ Program arguments are not supported for ${langName}; running without them\n`
    );
  }
  if (inputFiles && inputFiles.length > 0) {
    terminalLines.push(
      filesSupported
        ? `$ Input files (${inputFiles.length}): ${quoteList(inputFiles.map(({ path }) => path))}\n`
        : `$ Input files are not supported for ${langName}; running without them\n`
    );
  }

  const options: ExecutionOptions = {
    ...(argsSupported && args.length > 0 ? { args } : {}),
    ...(filesSupported && inputFiles ? { inputFiles } : {}),
    // タブとチェーンの根は実行系に渡さない
    ...(passedProgram
      ? {
          program: {
            entryPath: passedProgram.entryPath,
            files: passedProgram.files.map(({ path, code }) => ({ path, code })),
          },
        }
      : {}),
  };
  return {
    options: Object.keys(options).length > 0 ? options : undefined,
    program: passedProgram,
    sources,
    terminalLines,
  };
}

function quoteList(values: readonly string[]): string {
  return `[${values.map(quoteForTerminal).join(',')}]`;
}
