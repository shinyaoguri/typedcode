/**
 * Language Executor Interface
 *
 * Defines the contract for language-specific code execution implementations.
 * All language executors (C, Python, JavaScript, etc.) must implement this interface.
 */

import type { CodeExecutionOutcome } from '@typedcode/shared';
import type { ExecutionFile, InputFileIssue, OutputFileIssue } from '../files/executionFiles.js';
import type { ProgramSourceIssue, ProgramSources } from '../files/programSources.js';

/**
 * Configuration for a language executor
 */
export interface ExecutorConfig {
  /** Unique identifier for the language (e.g., 'c', 'python', 'javascript') */
  id: string;
  /** Display name for the language */
  name: string;
  /** File extension including the dot (e.g., '.c', '.py', '.js') */
  fileExtension: string;
  /** Monaco editor language identifier */
  monacoLanguage: string;
  /** Icon path or CSS class for the language */
  icon?: string;
}

/**
 * Progress information during executor initialization
 */
export interface InitializationProgress {
  /** Current stage of initialization */
  stage: 'sdk' | 'compiler' | 'runtime' | 'check' | 'ready';
  /** Human-readable message describing the current progress */
  message: string;
  /** Optional percentage (0-100) of completion */
  percentage?: number;
  /**
   * 取得の進み具合 (#1069)。C / C++ のコンパイラを取得している間 (`stage: 'compiler'`) だけ付く。
   * 取得済みのコンパイラを使う初期化には付かない
   */
  download?: DownloadProgress;
}

/** 取得の進み具合 (#1069)。量はどちらもブラウザが展開した後のバイト数 (Brotli の圧縮後の量ではない) */
export interface DownloadProgress {
  /** 受け取った量 */
  receivedBytes: number;
  /** 総量。分からない (配信物の総量を知らない・受け取った量が見込みを超えた) ときは null で、割合を出さない */
  totalBytes: number | null;
}

/**
 * 対話の実行の stdin (#707)。行の編集 (エコー・バックスペース・Enter での確定・Ctrl+D) はターミナル
 * (`CTerminal` + `terminal/stdinLineDiscipline.ts`) が受け持ち、プログラムには確定した行と EOF だけを渡す。
 * プログラムが受け取るバイト列と `terminalInput` の記録は、どちらも同じ確定した行から作る
 */
export interface InteractiveStdin {
  /** 確定した 1 行 (末尾の `"\n"` を含む) を渡す。渡した順にプログラムへ届く。`close` の後は捨てる */
  writeLine(line: string): void;
  /**
   * 入力の終わり (EOF) を送る。先に渡した行を届けてから閉じ、以後の `writeLine` は捨てる。何度呼んでもよい。
   * プログラムは止めない (止めるのは `ILanguageExecutor.abort`)
   */
  close(): void;
}

/**
 * Callbacks for handling program execution I/O
 */
export interface ExecutionCallbacks {
  /** Called when program writes to stdout */
  onStdout: (text: string) => void;
  /** Called when program writes to stderr */
  onStderr: (text: string) => void;
  /** 対話の実行で、プログラムの stdin が入力を受け取れるようになったときに 1 回呼ぶ (#707) */
  onStdinReady?: (stdin: InteractiveStdin) => void;
  /** Called to report execution progress */
  onProgress?: (message: string) => void;
  /**
   * 利用者のプログラムが動き始めたときに 1 回呼ぶ (#802)。初期化・コンパイル・パッケージの導入は
   * 済んでいる。非対話の実行は、ここから実行時間の上限を数える
   */
  onProgramStart?: () => void;
}

/**
 * 実行 1 回分の指定 (#802)。省略すると対話の実行 (ターミナルからの実行) と同じ
 */
export interface ExecutionOptions {
  /**
   * 非対話の実行の stdin。指定すると、その全体をプログラムに渡してから EOF を送り、
   * `onStdinReady` は呼ばない (ターミナルにつながない)。対応するのは C / C++ / Python
   */
  stdin?: string;
  /**
   * 最後の式の値を `=> 値` として stdout に足すか (Python だけ。既定は true = 対話の実行と同じ)。
   * 非対話の実行は false にする (期待の出力との比較に混ぜない)
   */
  showLastValue?: boolean;
  /**
   * プログラムの引数 (#712)。`argv[1]` 以降にそのまま渡す (`argv[0]` は従来どおり `main`)。
   * シェルの解釈はしない (空白・引用符を含む文字列も 1 つの引数のまま、空文字列も 1 つの引数)。
   * 対応するのは C / C++ だけで、ほかの executor は無視する。省略・空配列は引数なし (argc = 1)
   */
  args?: readonly string[];
  /**
   * 入力ファイル (#992)。`path` (作業ディレクトリからの相対パス) に置いてから走らせ、終わったら
   * 作業ディレクトリに書かれたファイルを `ExecutionResult.outputFiles` で返す (#1306)。空の配列は「入力は無いが、生成物は回収する」。
   * 省略すると、フォルダを作らず回収もしない従来の実行になる。パスと容量の決まりは `checkInputFiles`
   * (`executors/files/executionFiles.ts`) で、前の実行が書いた `output/` の中のファイルも渡せる。対応するのは C / C++ と、読むだけの p5.js (#1296。生成物は返さない) で、
   * ほかの executor は無視する
   */
  inputFiles?: readonly ExecutionFile[];
  /**
   * 複数のソースからなる C のプログラム (#713)。入口 (run の `code`) を `entryPath` の名前で、ほかのファイルを
   * それぞれの名前で `/workspace/` に置き、`.c` の全部を 1 つのプログラムとしてコンパイル・リンクする (`.h` は置くだけ)。
   * 名前の決まりは `checkProgramSources` (`executors/files/programSources.ts`)。対応するのは C だけで、ほかの executor
   * (C++ を含む) は無視する。省略すると従来の単一ファイルの実行 (`main.c`)
   */
  program?: ProgramSources;
  /**
   * コンパイルだけをする (#1619)。run の `code` は使わず、打った引数のまま clang を動かして、できたファイルを
   * `ExecutionResult.builtFiles` で返す。プログラムは動かさない。対応するのは C だけ
   */
  build?: BuildRequest;
  /** 前の `build` が作った実行ファイルを動かす (#1619)。コンパイルしない。対応するのは C だけ */
  binary?: BuiltProgram;
}

/** ターミナルで打った `gcc` 1 回分 (#1619) */
export interface BuildRequest {
  /** 打った引数 (コマンド名を除く) */
  args: readonly string[];
  /** 作業フォルダに置くファイル (ソース・ヘッダ・オブジェクトファイル) */
  files: readonly ExecutionFile[];
}

/** 動かす実行ファイル (#1619) */
export interface BuiltProgram {
  /** `argv[0]` にする名前 */
  name: string;
  bytes: Uint8Array;
  /** 作業フォルダに見せるソース。プログラムが書き換えても、生成物として返さない */
  sources: readonly ExecutionFile[];
}

/** `build` が作ったファイル (#1619) */
export interface BuiltFile extends ExecutionFile {
  /** リンクまで終わった実行ファイルか */
  executable: boolean;
}

/**
 * Result of program execution
 */
export interface ExecutionResult {
  /** Whether the program completed successfully (exit code 0) */
  success: boolean;
  /** Program exit code */
  exitCode: number;
  /** Accumulated stdout output (may be empty if streamed via callbacks) */
  stdout: string;
  /** Accumulated stderr output (may be empty if streamed via callbacks) */
  stderr: string;
  /** Error message if execution failed before program could run */
  error?: string;
  /**
   * codeExecution の result に記録する outcome (ADR-0021)。executor が決められるとき
   * (sandbox の timeout / aborted / error 等) だけ載せる。無ければ Controller が success から決める
   */
  outcome?: CodeExecutionOutcome;
  /**
   * outcome が timeout のときの、その executor の実行時間の上限 (ミリ秒)。ターミナルの
   * 「timed out after Ns」に使う。無ければ JS / TS の sandbox の上限で出す
   */
  timeoutMs?: number;
  /** 入力ファイル (#992) を断った理由。断った run はコンパイルもせず `outcome: 'error'` で終わる。断らなければ無い */
  inputIssues?: readonly InputFileIssue[];
  /**
   * プログラムが作業ディレクトリに書いたファイル (#992 / #1306)。`path` は作業ディレクトリからの相対パス。渡したとき
   * から変わっていない入力と、実行系が置いたファイルは入らない。プログラムが終わった run
   * (終了コードは問わない。実行時エラーで落ちたものも含む) で、`inputFiles` を渡したときだけ付く
   */
  outputFiles?: readonly ExecutionFile[];
  /** 回収できなかった生成物とその理由 (無ければ空)。`outputFiles` と一緒に付く。`success` と `exitCode` には響かない */
  outputIssues?: readonly OutputFileIssue[];
  /** 渡した入力のうち、プログラムが消したもの (#1306。無ければ空)。`outputFiles` と一緒に付く */
  removedInputs?: readonly string[];
  /**
   * 複数のソース (#713) の名前を断った理由。断った run はコンパイルもせず `outcome: 'error'` で終わる。
   * 断らなければ (program を渡さない run も) 無い
   */
  programIssues?: readonly ProgramSourceIssue[];
  /** `build` が作ったファイル (#1619)。途中で失敗しても、それまでにできた分は入る */
  builtFiles?: readonly BuiltFile[];
}

/**
 * Parsed compiler/runtime error with location information
 */
export interface ParsedError {
  /** Line number (1-indexed) */
  line: number;
  /** Column number (1-indexed) */
  column: number;
  /** Error severity */
  severity: 'error' | 'warning' | 'note';
  /** Error message */
  message: string;
  /**
   * 診断が指すファイル (#713)。`/workspace/` の下のファイルなら、その下の名前 (`add.h`)。
   * 言語によっては無い (JavaScript / TypeScript / Python・C の `<stdin>`)
   */
  file?: string;
}

/**
 * Interface for language-specific code executors
 *
 * Implementations should:
 * 1. Initialize their runtime environment lazily (on first run or explicit init)
 * 2. Support streaming I/O for interactive programs
 * 3. Parse and report compiler/runtime errors with line numbers
 * 4. Clean up resources properly when disposed
 */
export interface ILanguageExecutor {
  /** Configuration for this executor */
  readonly config: ExecutorConfig;

  /** Whether the executor has been initialized */
  readonly isInitialized: boolean;

  /** Whether initialization is currently in progress */
  readonly isInitializing: boolean;

  /**
   * Initialize the executor's runtime environment
   * This may involve downloading WASM modules, compilers, etc.
   *
   * @param onProgress - Optional callback for progress updates
   */
  initialize(onProgress?: (progress: InitializationProgress) => void): Promise<void>;

  /**
   * Compile and run the provided code
   *
   * @param code - Source code to execute
   * @param callbacks - Callbacks for handling I/O
   * @param options - 非対話の実行の指定 (#802)。対応しない executor は無視する
   * @returns Execution result
   */
  run(code: string, callbacks: ExecutionCallbacks, options?: ExecutionOptions): Promise<ExecutionResult>;

  /**
   * Abort the currently running program
   */
  abort(): void;

  /**
   * Parse compiler/runtime error output into structured errors
   *
   * @param stderr - Error output from compilation or execution
   * @returns Array of parsed errors with location information
   */
  parseErrors(stderr: string): ParsedError[];

  /**
   * Whether the runtime has become corrupted and needs to be reset before the
   * next execution. Optional: executors extending BaseExecutor inherit this.
   */
  isRuntimeCorrupted?(): boolean;

  /**
   * Clean up resources used by the executor
   */
  dispose(): void;
}
