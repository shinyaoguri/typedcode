/**
 * C Language Executor
 *
 * Compiles and executes C code in the browser using Wasmer SDK and Clang.
 *
 * この executor は C / C++ の実行系の専用 Worker (`clangWorker.ts`) の中でだけ動き、メイン側は代理の
 * `ClangWorkerExecutor` を使う (#711)。`Process.kill()` は走っている wasm を止めないので、ターミナルからの停止は
 * 代理が Worker ごと terminate する。ここの `abort()` (run ごとの `ActiveRun`・段階の境目の停止) は Worker の中の
 * 契約として残してある (Worker の中で run が先へ進まないこと)
 */

// 0.19 以降の SDK は wasm 本体と worker を自分で `new URL(..., import.meta.url)` で解決する
// (旧 `init({ module })` と `@wasmer/sdk/wasm?url` は廃止。#364)
import {
  Wasmer,
  type CommandRef,
  type Output,
  type Package,
  type Process,
  type ReadableBytes,
  type Sandbox,
  type WritableBytes,
} from '@wasmer/sdk';

import { CLANG_BUNDLE_SIZE, CLANG_BUNDLE_URL } from '../../origins.js';
import { BaseExecutor } from '../base/BaseExecutor.js';
import { ClangFetchError, WasmerSdkCorruptedError } from './errors.js';
import { fetchClangBundle } from './fetchClangBundle.js';
import { parseClangBundle } from './clangBundle.js';
import { parseDriverOutput, relocateTempPaths } from './clangDriver.js';
import { type CollectInputs, collectOutputFiles } from '../files/collectOutputFiles.js';
import { checkInputFiles, normalizeInputPath } from '../files/executionFiles.js';
import { checkProgramSources, isCSourcePath } from '../files/programSources.js';
import { jobOutputPath, lacksMain, placeJobOutput, readGccArguments, tidyBuildOutput } from './buildCommand.js';
import { parseClangErrors } from './clangDiagnostics.js';
import { PROGRAM_STOPPED_NOTICE, SDK_CORRUPTED_NOTICE } from './clangWorkerProtocol.js';
import { ALLOCATION_FAILED_NOTICE, MEMORY_LINK_ARG } from './memoryLimits.js';
import { describeRuntimeError } from './runtimeErrorMessage.js';
import {
  C_SOURCE_FILE,
  CLANG_TEMP_DIR,
  OUTPUT_DIR,
  PROGRAM_WASM_FILE,
  stdoutSupportFileName,
  WORKSPACE_DIR,
} from './workspaceLayout.js';
import type {
  BuildRequest,
  BuiltFile,
  ExecutorConfig,
  ExecutionCallbacks,
  ExecutionOptions,
  ExecutionResult,
  InitializationProgress,
  InteractiveStdin,
  ParsedError,
} from '../interfaces/ILanguageExecutor.js';

// Re-export ParsedError for backward compatibility
export type { ParsedError } from '../interfaces/ILanguageExecutor.js';

/**
 * `clock()` を使えるようにする引数 (C / C++ 共通。#714)。
 *
 * wasi-libc の `<time.h>` は `_WASI_EMULATED_PROCESS_CLOCKS` が無いと `clock()` を非推奨として宣言し
 * (`-Wdeprecated-declarations` の警告になる)、実体はリンクに `libwasi-emulated-process-clocks.a` (sysroot にある) を
 * 足さないと無い (`undefined symbol: clock`)。clang 22 のドライバはどちらも足さないので、マクロは target の直後
 * (`EMULATED_CLOCKS_DEFINE`)、ライブラリはリンクの引数 (`LINK_ARGS`) で渡す。
 * このライブラリの `clock()` はプログラムの開始からの CLOCK_MONOTONIC の経過 (= 実時間) を返し、CPU 時間ではない
 */
const EMULATED_CLOCKS_DEFINE = ['-D_WASI_EMULATED_PROCESS_CLOCKS'];

/** 利用者のコードの後ろに付けるリンクの引数 (C / C++ 共通)。理由は `EMULATED_CLOCKS_DEFINE` と `memoryLimits.ts` */
const LINK_ARGS = ['-lwasi-emulated-process-clocks', MEMORY_LINK_ARG];

/**
 * 出力の target (C / C++ 共通)。WASI preview1 の wasm を作り、Wasmer の sandbox で動かす
 * (clang 22 では旧名の `wasm32-wasi` が非推奨の警告になる)
 */
const TARGET_ARGS = ['-target', 'wasm32-wasip1'];

/** clang のドライバ (C は `clang`、C++ は `clang++`)。bundle のパッケージのコマンド名でもある */
export type ClangDriver = 'clang' | 'clang++';

/**
 * ドライバの子プロセスとして起こしてよいツール (bundle のパッケージのコマンド。どれも同じ LLVM のモジュールで、
 * argv[0] でツールが切り替わる)。cc1 の行のツール名はドライバの名前 (`clang` / `clang++`)、リンクは `wasm-ld`
 */
const CLANG_TOOLS: ReadonlySet<string> = new Set(['clang', 'clang++', 'wasm-ld']);

/**
 * C のコンパイルフラグ (#710)。授業に合わせて固定した値の正本で、学生は変えられない (設定の UI も配布物の欄も持たない)。
 *
 * - `-std=c17`: 規格を C17 に固定する (GNU 拡張のモードではない。`__STRICT_ANSI__` が立つので、wasi-libc (musl) は
 *   POSIX / BSD の拡張 (`<math.h>` の `M_PI`・`<time.h>` の `nanosleep` など) を、`_POSIX_C_SOURCE` などの機能マクロを書かないかぎり宣言しない)
 * - `-Wall -Wextra -Wpedantic`: 主な警告を出す (未使用の変数・printf の書式の不一致など)。警告はエラーにしない
 * - `-Werror=implicit-function-declaration`: 宣言の無い関数の呼び出し (ヘッダの書き忘れなど) だけはエラーにする
 * - `-O0`: 最適化しない (未定義動作を定義するものではない)
 *
 * C だけに付ける: `CppExecutor` は自分の `compileArgs` を渡し、これを使わない (C++ の設定は #710 の範囲外)。
 * 値を変えたら `packages/editor/README.md` の「ブラウザ内コード実行」の記述も直す
 */
export const C_COMPILE_FLAGS: readonly string[] = [
  '-std=c17',
  '-Wall',
  '-Wextra',
  '-Wpedantic',
  '-Werror=implicit-function-declaration',
  '-O0',
];

/**
 * clang のドライバに渡す引数の全体 (#710)。入力 (利用者のソースと stdout の支援コード) → 出力 → target →
 * `clock()` のマクロ (#714) → 言語ごとのフラグ (`compileArgs`) → リンクの引数、の順に並べる。
 *
 * 利用者のソースは、`/workspace/` の下の名前を 1 つか、複数のソースの run (#713) では翻訳単位 (`.c`) の名前を
 * 入口から順に渡す (ドライバは翻訳単位ごとに cc1 のジョブを 1 つ出す)。支援コードは先頭の名前と同じ拡張子で
 * 1 つだけ足す。名前を 1 つ渡せば従来と同じ配列になる
 */
export function buildClangArgs(sourceFiles: string | readonly string[], compileArgs: readonly string[]): string[] {
  const sources = typeof sourceFiles === 'string' ? [sourceFiles] : sourceFiles;
  return [
    ...sources.map((source) => `${WORKSPACE_DIR}/${source}`),
    `${WORKSPACE_DIR}/${stdoutSupportFileName(sources[0] ?? C_SOURCE_FILE)}`,
    '-o',
    `${WORKSPACE_DIR}/${PROGRAM_WASM_FILE}`,
    ...TARGET_ARGS,
    ...EMULATED_CLOCKS_DEFINE,
    ...compileArgs,
    ...LINK_ARGS,
  ];
}

/** 取得したコンパイラの動作確認に使うプログラム (#1531)。コンパイル・リンク・実行ができれば終了コード 0 で終わる */
const SELF_CHECK_SOURCE = 'int main(void) { return 0; }\n';

/** `argv[0]` にそのまま使える名前 (Wasmer のコマンド名の決まり)。使えない名前 (日本語など) は `main` にする */
const COMMAND_NAME = /^(?!\.{1,2}$)[A-Za-z0-9._+-]+$/;

/** Error patterns that indicate runtime corruption requiring reset */
const RUNTIME_ERROR_PATTERNS = [
  'runtimeerror',
  'memory access out of bounds',
  'unreachable executed',
  'unreachable',
  'call stack exhausted',
  'integer overflow',
  'integer divide by zero',
  'stack overflow',
  'out of memory',
  'null function',
  'function signature mismatch',
  'table index is out of bounds',
  'invalid conversion to integer',
  'indirect call type mismatch',
  'wasm trap',
  'aborted',
  'atomics.wait',
];

// 判定する側が Wasmer を読まずに済むよう、型は errors.ts に置く (#617)
export { WasmerSdkCorruptedError };

/**
 * stdout を非バッファにする支援コード (#709)。利用者のソースとは**別の翻訳単位**としてコンパイル・リンクする。
 *
 * 利用者のプログラムの stdin / stdout は pipe で (#707。tty にしない)、そのままでは stdout がフルバッファになり、
 * 改行の無いプロンプト (`printf("name? ")`) が入力を待つ間に出ない。constructor で main より前に
 * `setvbuf(stdout, NULL, _IONBF, 0)` を呼び、書いた分がすぐターミナルに出るようにする。
 * 利用者が main の中で自分でバッファを渡して `setvbuf(stdout, buf, _IOFBF, sizeof buf)` を呼べば、その設定が後から
 * 上書きする (`fflush` もそのまま効く)。ただし wasi-libc (musl) の `setvbuf` はバッファを渡されたときだけ大きさを
 * 変えるので、`setvbuf(stdout, NULL, _IOFBF, n)` では非バッファのまま (ネイティブの pipe の既定のフルバッファとは違う。
 * 回帰は `packages/e2e/tests/code-execution-c-stdout.spec.ts`)。
 *
 * 利用者のソースには何も前置しない: 前置すると `stdio.h` を書き忘れたコードが通り、利用者の翻訳単位に
 * `FILE` や `EOF` などの宣言が入る (#709)。行番号・`__LINE__`・`__FILE__` も利用者のソースのまま (#489)。
 * C++ では同じ内容を `.cpp` としてコンパイルする (C++ の実行の `-std=c++17` は C の入力に付けられない)。
 *
 * 同じ翻訳単位で、作業ディレクトリも `WORKSPACE_DIR` にする (#573 / #992)。wasi-libc (wasm32-wasip1) は作業ディレクトリを
 * libc の中で持ち、ホスト (Wasmer) の作業ディレクトリを使わない: `command(…, { cwd })` を渡しても環境変数の `PWD` でも
 * `getcwd()` は `/` のままで、相対パスの `fopen("input.txt")` や `fopen("output/a.txt", "w")` が ENOENT で落ちる。
 * main より前に `chdir` すれば相対パスがすべて `WORKSPACE_DIR` から解決される。失敗しても黙って続ける (相対パスを
 * 使わないプログラムには関係が無い)
 *
 * `malloc`・`calloc`・`realloc` も同じ翻訳単位で包み (`MEMORY_LINK_ARG` の `--wrap`)、確保に失敗したら
 * `ALLOCATION_FAILED_NOTICE` を 1 回だけ stderr に出す (#1479)。戻り値と `errno` は元の関数のまま返す
 */
export const STDOUT_SUPPORT_SOURCE = `/* TypedCode: unbuffered stdout for immediate output (#709) */
#include <stdio.h>
#include <unistd.h>
__attribute__((constructor))
static void __typedcode_init_stdout(void) {
    setvbuf(stdout, (char *)0, _IONBF, 0);
}
/* TypedCode: relative paths start at ${WORKSPACE_DIR} (wasip1 does not use the host working directory) */
__attribute__((constructor))
static void __typedcode_init_cwd(void) {
    (void)chdir("${WORKSPACE_DIR}");
}
/* TypedCode: say why an allocation failed, once per run (#1479) */
#include <errno.h>
#include <stdlib.h>
#ifdef __cplusplus
extern "C" {
#endif
void *__real_malloc(size_t size);
void *__real_calloc(size_t count, size_t size);
void *__real_realloc(void *old, size_t size);
static void *__typedcode_allocated(void *p, int wanted) {
    static int shown = 0;
    if (!p && wanted && !shown) {
        static const char notice[] = ${JSON.stringify(`${ALLOCATION_FAILED_NOTICE}\n`)};
        int saved = errno;
        shown = 1;
        (void)write(2, notice, sizeof notice - 1);
        errno = saved;
    }
    return p;
}
void *__wrap_malloc(size_t size) { return __typedcode_allocated(__real_malloc(size), size > 0); }
void *__wrap_calloc(size_t count, size_t size) {
    return __typedcode_allocated(__real_calloc(count, size), count > 0 && size > 0);
}
void *__wrap_realloc(void *old, size_t size) { return __typedcode_allocated(__real_realloc(old, size), size > 0); }
#ifdef __cplusplus
}
#endif
`;

/** Options for compiling with different settings */
export interface CompileOptions {
  sourceFile?: string;
  /** clang のドライバ。C は `clang`、C++ は `clang++` (libc++ をリンクに足す)。省略は `clang` */
  driver?: ClangDriver;
  /** target の後ろに付ける言語ごとのフラグ (規格・警告・最適化)。C は `C_COMPILE_FLAGS` */
  compileArgs?: readonly string[];
}

/** コンパイル (ドライバとその子プロセスの全部) の結果。停止された run では null */
interface CompileOutcome {
  /** 0 以外は失敗 (最初に失敗したプロセスの終了コード) */
  exitCode: number;
  /** 起こしたプロセスの stdout を順につないだもの (`gcc -E` の結果など) */
  stdout: string;
  /** ドライバの診断と、起こしたプロセスの stderr を順につないだもの (利用者に出す) */
  stderr: string;
  /** 起こしたジョブ (失敗したものまで) */
  jobs: readonly string[][];
}

/**
 * 実行 1 回分の所有権 (#711)。`abort()` はその時点の run にだけ `aborted` を立て、
 * 保持している Process (コンパイラか利用者プログラム) を止める。run は段階の境目ごとに
 * 自分の `aborted` を見て、立っていれば後続の段階 (特に利用者プログラムの起動) へ進まない。
 * 基底の `_abortRequested` は次の run の `resetAbort()` で消えるので、run の判定には使わない
 */
interface ActiveRun {
  aborted: boolean;
  /** 今の段階で止める対象 (コンパイル中はコンパイラ、実行中は利用者プログラム) */
  process: Process | null;
  /** process が利用者プログラムか (停止の通知と既存の 137 の流儀を分ける) */
  isProgram: boolean;
  callbacks: ExecutionCallbacks;
}

/**
 * 断った理由のコードを重複を除いて `, ` でつなぐ。ターミナルに出る文字列 (`error`) に使うので、断った名前
 * (制御文字を含みうる) は載せない。名前は結果の `inputIssues` / `programIssues` にある
 */
function issueCodes(issues: readonly { code: string }[]): string {
  return [...new Set(issues.map((issue) => issue.code))].join(', ');
}

/** 停止した run の結果。controller は aborted を自分で記録するので、ここは executor 単体の契約 */
function abortedResult(exitCode = 1): ExecutionResult {
  return { success: false, exitCode, stdout: '', stderr: '', outcome: 'aborted' };
}

/**
 * 終わったプログラムの結果に、生成物 (#992) を足す。sandbox を閉じる前に呼ぶ。`exitCode` と `success` は変えず、
 * 回収の失敗は `outputIssues` に出る。回収の途中で停止された run は、読んだ分も渡さず aborted にする
 */
async function withOutputFiles(
  run: ActiveRun,
  sandbox: Sandbox,
  given: CollectInputs,
  result: ExecutionResult
): Promise<ExecutionResult> {
  const collected = await collectOutputFiles(sandbox.fs, given, () => run.aborted);
  return collected ? { ...result, ...collected } : abortedResult(result.exitCode);
}

export class CExecutor extends BaseExecutor {
  readonly config: ExecutorConfig = {
    id: 'c',
    name: 'C',
    fileExtension: '.c',
    monacoLanguage: 'c',
    icon: 'c-icon',
  };

  /** Wasmer client (owns the worker pool and runtime) */
  protected wasmer: Wasmer | null = null;

  protected clangPkg: Package | null = null;

  /** Cached Clang binary to avoid re-downloading on reset */
  private clangBinary: Uint8Array | null = null;

  /** この初期化で取得したコンパイラを、使い始める前に動かして確かめる (#1531)。`requireSelfCheck` で立てる */
  private selfCheckRequired = false;

  /** The run that `abort()` stops (null when nothing is running). See ActiveRun */
  private activeRun: ActiveRun | null = null;

  /**
   * Wasmer を起こし、clang の bundle を取ってパッケージにする。進み具合の段階は `sdk` (Wasmer の起動) → `compiler` (取得。取得
   * するときだけで、`download` に展開後の量を載せる。#1069) → `runtime` (取得した・持ち越した bundle の展開とパッケージの作成)
   * → `check` (動作確認。`requireSelfCheck` の後に取得したときだけ。#1531) → `ready`。取得済みの bundle を持っていれば `compiler` の段階は出さない (取得していない進み具合を出さない)。
   * 取得の失敗は `ClangFetchError` のまま投げる (画面が再試行を選ばせる。#1069)。bundle の形が壊れていたときは
   * 初期化の失敗で、取得の失敗にはしない
   */
  protected async _doInitialize(onProgress?: (progress: InitializationProgress) => void): Promise<void> {
    try {
      onProgress?.({ stage: 'sdk', message: 'Initializing Wasmer SDK...' });

      this.wasmer = new Wasmer();
      await this.wasmer.ready();

      const downloads = !this.clangBinary;
      // Cache Clang binary to avoid re-downloading on reset
      if (!this.clangBinary) {
        // Load clang package from Cloudflare R2 to avoid:
        // 1. CORS issues with Wasmer CDN
        // 2. Cloudflare Pages 25MB file size limit
        // Version in filename ensures cache busting when updated (CLANG_BUNDLE_URL in origins.ts)
        // 途中で失敗したら途中までのデータは持たない (次の initialize が取り直す)
        this.clangBinary = await fetchClangBundle(CLANG_BUNDLE_URL, {
          expectedBytes: CLANG_BUNDLE_SIZE,
          onProgress: (download) => onProgress?.({ stage: 'compiler', message: 'Downloading C compiler...', download }),
        });
      }

      onProgress?.({ stage: 'runtime', message: 'Loading C compiler...' });
      // bundle = LLVM のモジュール (clang・wasm-ld などを 1 つにまとめた WASI のモジュール) と `/usr/…` の sysroot
      // (#573 / ADR-0067)。コマンドはどれも同じモジュールを指し、argv[0] (コマンド名) でツールが切り替わる
      const { llvm, files } = parseClangBundle(this.clangBinary);
      this.clangPkg = await this.wasmer.packages.create({
        modules: { llvm },
        commands: { clang: { module: 'llvm' }, 'clang++': { module: 'llvm' }, 'wasm-ld': { module: 'llvm' } },
        entrypoint: 'clang',
        files,
      });

      if (downloads && this.selfCheckRequired) {
        onProgress?.({ stage: 'check', message: 'Checking C compiler...' });
        await this.checkCompiler();
      }

      onProgress?.({ stage: 'ready', message: 'C compiler ready!' });
    } catch (error) {
      console.error('[CExecutor] Initialization failed:', error);
      // 失敗した回の client (worker pool) を手放す。次の initialize が作り直す (#617。再試行で client を溜めない)
      this.closeWasmer();
      this.clangPkg = null;

      // 取得の失敗は種類を持ったまま返す (#1069)。文言で SDK の破損と取り違えない (`aborted` などを含みうる)
      if (error instanceof ClangFetchError) throw error;

      // Check if this is an unrecoverable Wasmer SDK corruption
      const errorMsg = error instanceof Error ? error.message : String(error);
      if (this.isRuntimeCorruptionError(error)) {
        // Mark as corrupted so we don't keep trying
        this.markRuntimeCorrupted();
        throw new WasmerSdkCorruptedError(
          'The WebAssembly runtime is corrupted. Please reload the page to continue using the C/C++ compiler.'
        );
      }

      throw new Error(`Failed to initialize C compiler: ${errorMsg}`);
    }
  }

  /**
   * 小さな C のプログラムをコンパイルして実行し、終了コード 0 を確かめる (#1531)。利用者の run と同じ経路を通すが、出力も結果も
   * 外へ渡さない。C++ の executor でも C で確かめる (コンパイラは同じモジュール)。失敗したら bundle を持ち越さず、次の
   * 初期化が取得と確認をやり直す
   */
  private async checkCompiler(): Promise<void> {
    let stderr = '';
    const callbacks: ExecutionCallbacks = {
      onStdout: () => {},
      onStderr: (text) => {
        stderr += text;
      },
    };
    const result = await this.runWithOptions(
      SELF_CHECK_SOURCE,
      callbacks,
      { compileArgs: C_COMPILE_FLAGS },
      { stdin: '' }
    );
    if (result.success) return;
    this.clangBinary = null;
    throw new Error(`the compiler check failed (exit code ${result.exitCode}): ${stderr.trim()}`);
  }

  /** C の実行。複数のソース (`execution.program`。#713) を受け取るのは C だけ (`CppExecutor.run` は外して渡す) */
  async run(code: string, callbacks: ExecutionCallbacks, execution: ExecutionOptions = {}): Promise<ExecutionResult> {
    return this.runWithOptions(code, callbacks, { compileArgs: C_COMPILE_FLAGS }, execution);
  }

  /**
   * Run code with custom compile options (for subclasses like CppExecutor)
   */
  protected async runWithOptions(
    code: string,
    callbacks: ExecutionCallbacks,
    options: CompileOptions,
    execution: ExecutionOptions = {}
  ): Promise<ExecutionResult> {
    // 復旧の初期化より前に run を登録し、その待ちの間の abort もこの run に効かせる (#711)
    const run: ActiveRun = { aborted: false, process: null, isProgram: false, callbacks };
    this.activeRun = run;
    this.resetAbort();
    try {
      return await this.runOwned(run, code, callbacks, options, execution);
    } finally {
      // 停止後に始まった新しい run の所有を、古い run の後始末が外さない
      if (this.activeRun === run) this.activeRun = null;
    }
  }

  /** runWithOptions の本体。段階の境目ごとに `run.aborted` を見て、立っていれば先へ進まない */
  private async runOwned(
    run: ActiveRun,
    code: string,
    callbacks: ExecutionCallbacks,
    options: CompileOptions,
    execution: ExecutionOptions
  ): Promise<ExecutionResult> {
    // 入力ファイル (#992) は sandbox を作る前に検査する。渡されていなければ、以下はすべて従来と同じ呼び出しになる
    const { inputFiles, program, build, binary } = execution;
    const inputIssues = checkInputFiles(
      (inputFiles ?? []).map(({ path, bytes }) => ({ path, size: bytes.byteLength })),
      // 前の実行が `output/` に書いたファイルも受け取る (#1306)。利用者と配布物には、画面と配布物の読み手が許さない
      { allowOutputDir: true }
    );
    /** 生成物の回収 (#1306) で、書き換えられていない入力と利用者のソースを除くのに使う */
    const given: CollectInputs = {
      inputFiles: (inputFiles ?? []).map(({ path, bytes }) => ({ path: normalizeInputPath(path), bytes })),
      sourcePaths: program
        ? [program.entryPath, ...program.files.map(({ path }) => path)]
        : (binary?.sources.map(({ path }) => path) ?? []),
    };
    if (inputIssues.length > 0) {
      return {
        success: false,
        exitCode: 1,
        stdout: '',
        stderr: '',
        error: `Input files were rejected (${issueCodes(inputIssues)})`,
        outcome: 'error',
        inputIssues,
      };
    }
    // 複数のソース (#713) の名前も同じく sandbox を作る前に検査する (画面も同じ関数で断るが、Worker の内側でもう一度見る)
    if (program) {
      const programIssues = checkProgramSources(
        program.entryPath,
        program.files.map(({ path }) => path),
        (inputFiles ?? []).map(({ path }) => normalizeInputPath(path))
      );
      if (programIssues.length > 0) {
        return {
          success: false,
          exitCode: 1,
          stdout: '',
          stderr: '',
          error: `Program sources were rejected (${issueCodes(programIssues)})`,
          outcome: 'error',
          programIssues,
        };
      }
    }

    // Auto-reset and reinitialize if runtime was corrupted
    if (this._runtimeCorrupted) {
      console.log('[CExecutor] Runtime was corrupted, attempting recovery...');
      callbacks.onProgress?.('Resetting runtime due to previous error...');
      await this.resetRuntime();

      try {
        // Reinitialize after reset (uses cached binary, so no re-download needed)
        await this.initialize((progress) => {
          callbacks.onProgress?.(progress.message);
        });
      } catch (error) {
        if (run.aborted) return abortedResult();
        // If reinitialization fails with SDK corruption, inform user to reload
        if (error instanceof WasmerSdkCorruptedError) {
          callbacks.onStderr(SDK_CORRUPTED_NOTICE);
          return {
            success: false,
            exitCode: 1,
            stdout: '',
            stderr: error.message,
            error: error.message,
          };
        }
        throw error;
      }
      // 初期化を待つ間に停止された
      if (run.aborted) return abortedResult();
    }

    // 動作確認 (#1531) は初期化の途中で走る。どちらも初期化の失敗・reset・dispose で null に戻る
    if (!this.wasmer || !this.clangPkg) {
      throw new Error('Executor not initialized. Call initialize() first.');
    }

    if (build) return this.runBuild(run, this.wasmer, this.clangPkg, callbacks, build);

    const sourceFile = options.sourceFile ?? C_SOURCE_FILE;
    const driver = options.driver ?? 'clang';
    const extraArgs = options.compileArgs ?? [];

    const wasmer = this.wasmer;
    const clangPkg = this.clangPkg;
    let sandbox: Sandbox | null = null;
    /** 利用者のプログラムが動いて終わった (実行時エラーで落ちたものも含む。書き終えたファイルを回収できる) */
    let programEnded = false;

    try {
      if (!binary) callbacks.onProgress?.('Compiling...');

      // 利用者のソース。複数のソースの run (#713) は入口と各ファイルを自分の名前で置き (`main.c` は使わない。診断に
      // 実際のファイル名が出る)、`.c` だけを翻訳単位にする (`.h` は置くだけ)。渡さない run は従来どおり `sourceFile` 1 つ
      const userFiles: Record<string, string> = program
        ? Object.fromEntries([
            [`${WORKSPACE_DIR}/${program.entryPath}`, code],
            ...program.files.map(({ path, code: fileCode }) => [`${WORKSPACE_DIR}/${path}`, fileCode]),
          ])
        : { [`${WORKSPACE_DIR}/${sourceFile}`]: code };
      const translationUnits = program
        ? [program.entryPath, ...program.files.map(({ path }) => path).filter(isCSourcePath)]
        : [sourceFile];

      // 利用者のソースはそのまま置き、stdout の支援コードは別の翻訳単位として隣に置く (#709)
      const supportFile = stdoutSupportFileName(translationUnits[0] ?? sourceFile);

      // Each run gets a fresh sandbox holding clang and the source files
      sandbox = await wasmer.sandboxes.create({
        packages: [clangPkg],
        files: {
          ...Object.fromEntries(given.inputFiles.map(({ path, bytes }) => [`${WORKSPACE_DIR}/${path}`, bytes])),
          ...(binary
            ? Object.fromEntries(binary.sources.map(({ path, bytes }) => [`${WORKSPACE_DIR}/${path}`, bytes]))
            : { ...userFiles, [`${WORKSPACE_DIR}/${supportFile}`]: STDOUT_SUPPORT_SOURCE }),
        },
      });
      if (run.aborted) return abortedResult();
      if (inputFiles) {
        // `fopen("output/…", "w")` はフォルダを作らないので、先に作っておく。前の実行の `output/` のファイルを置いた
        // ときは、もうある (#1306)
        if (!given.inputFiles.some(({ path }) => path.startsWith(`${OUTPUT_DIR}/`))) {
          await sandbox.fs.mkdir(`${WORKSPACE_DIR}/${OUTPUT_DIR}`);
        }
        if (run.aborted) return abortedResult();
      }

      if (!binary) {
        // `-###` は入力ファイルの存在を確かめるので、利用者のファイル (ヘッダを含む) は上で sandbox に置いてから起こす
        const compiled = await this.compile(
          run,
          sandbox,
          clangPkg,
          driver,
          buildClangArgs(translationUnits, extraArgs)
        );
        // コンパイル中に停止された (SDK がコンパイラを殺せずに完了まで走った場合も含む)
        if (!compiled) return abortedResult();

        // コンパイラの診断は成否を問わずここで 1 回だけ転送する (#708)。成功時の警告もターミナルと
        // マーカーに出し、実行結果 (success / exitCode) はプログラムの終わり方だけで決める
        const { stderr } = compiled;
        if (stderr) callbacks.onStderr(stderr);

        if (compiled.exitCode !== 0) {
          // Compilation failed (診断は上で転送済み)
          return {
            success: false,
            exitCode: compiled.exitCode,
            stdout: compiled.stdout,
            stderr: stderr,
            error: 'Compilation failed',
          };
        }
      }

      callbacks.onProgress?.('Running...');

      // Read the compiled WASM binary and install it as a package (raw wasm → command `main`)
      const wasmBinary = binary?.bytes ?? (await sandbox.fs.readFile(`${WORKSPACE_DIR}/${PROGRAM_WASM_FILE}`));
      if (run.aborted) return abortedResult();
      const programPackage = await this.installProgram(wasmer, sandbox, wasmBinary, binary?.name);
      if (run.aborted) return abortedResult();

      // Start the program。引数 (#712) は argv[1] 以降にそのまま渡す (argv[0] は `main` か、`binary` の名前。シェルの解釈はしない)。
      // 作業ディレクトリは SDK の既定も `/workspace` だが、相対パスで開くファイルを渡す run では既定に頼らない (#992)。
      // ただし wasip1 のプログラムはホストの作業ディレクトリを使わないので、相対パスを効かせるのは支援コードの
      // `chdir` (`STDOUT_SUPPORT_SOURCE`)。ここの `cwd` は SDK の側の指定として残す
      const programArgs = execution.args ?? [];
      const command = inputFiles
        ? sandbox.command(programPackage, programArgs, { cwd: WORKSPACE_DIR })
        : sandbox.command(programPackage, programArgs);
      const runInstance = await command.spawn({ stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
      if (!this.holdProcess(run, runInstance, true)) return abortedResult();

      // Stream stdout/stderr to callbacks. Keep the promises to ensure all output
      // is flushed before returning
      const stdoutPromise = pumpOutput(runInstance.stdout, callbacks.onStdout);
      const stderrPromise = pumpOutput(runInstance.stderr, callbacks.onStderr);

      if (runInstance.stdin) {
        if (execution.stdin !== undefined) {
          // 非対話の実行 (#802): 全体を書いてから閉じる (EOF)。ターミナルにはつながない
          feedAndClose(runInstance.stdin, execution.stdin);
        } else {
          // 対話の実行 (#707): ターミナルが確定した行と EOF を pipe に渡す。tty (`terminal: true`) は使わない
          // (行の編集は Python と同じ line discipline が受け持ち、記録と受け取る行を同じ文字列にする)
          callbacks.onStdinReady?.(pipeInteractiveStdin(runInstance.stdin));
        }
      }
      callbacks.onProgramStart?.();

      // Wait for the program to finish
      let runResult: Output;
      try {
        runResult = await runInstance.wait();
      } finally {
        run.process = null;
        programEnded = true;
      }
      // 停止された run は、kill が間に合わずに exit 0 で終わっても success にしない
      if (run.aborted) return abortedResult(runResult.exitCode);

      // Wait for output streams to flush with a timeout
      // (safety valve in case a stream doesn't close properly)
      const flushTimeout = new Promise<void>((resolve) => setTimeout(resolve, 100));
      await Promise.race([Promise.all([stdoutPromise, stderrPromise]), flushTimeout]);

      const finished: ExecutionResult = {
        success: runResult.exitCode === 0,
        exitCode: runResult.exitCode,
        stdout: '', // Already streamed via callbacks
        stderr: '', // Already streamed via callbacks
      };
      return inputFiles ? await withOutputFiles(run, sandbox, given, finished) : finished;
    } catch (error) {
      // 停止済みの run の遅れた失敗は、新しい run の runtime 状態 (破損の印) にも出力にも触れない
      if (run.aborted) return abortedResult();
      console.error('[CExecutor] Execution error:', error);
      const errorMsg = error instanceof Error ? error.message : String(error);

      // Check if this is a runtime corruption error
      if (this.isRuntimeCorruptionError(error)) {
        console.warn('[CExecutor] Runtime corruption detected, marking for reset');
        this.markRuntimeCorrupted();

        // SDK の文言は内部のスタックトレースを含むので、利用者には説明の 1 行だけを出す (#1463)
        callbacks.onStderr(`Runtime Error: ${describeRuntimeError(errorMsg)}\n`);
      } else {
        callbacks.onStderr(`Error: ${errorMsg}\n`);
      }

      const failed: ExecutionResult = {
        success: false,
        exitCode: 1,
        stdout: '',
        stderr: errorMsg,
        error: errorMsg,
      };
      // 実行時エラー (範囲外アクセスなど) で落ちたプログラムは wait が投げる。それまでに書き終えたファイルは残っている
      return inputFiles && sandbox && programEnded ? await withOutputFiles(run, sandbox, given, failed) : failed;
    } finally {
      // Release the per-run sandbox (errors on close are not actionable)
      if (sandbox) {
        sandbox.close().catch(() => {});
      }
    }
  }

  /**
   * ドライバの代行でコンパイルする (#573 / ADR-0067)。WASI ではドライバが子プロセスを起こせないので、まず
   * `<driver> -###` で子プロセスのコマンド列 (入力ごとの cc1 と wasm-ld) を読み取り、同じ sandbox で順に起こす。
   * `/tmp/` を指す中間ファイルは `/workspace/<CLANG_TEMP_DIR>/` へ移す (プロセスごとの `/tmp` は共有されない)。
   *
   * どのプロセスも run() ではなく spawn() で起こし、abort() が止められるよう Process を持つ (#711)。各段で停止を見て、
   * 停止されていれば null を返す (後続のプロセスは起こさない)。ドライバが失敗した (終了コードが 0 以外か、ジョブが
   * 1 つも無い) ときと、ジョブが知らないツールを指すときは何も起こさずに失敗を返す。最初に失敗したジョブで止まり、
   * その終了コードを返す (cc1 が失敗したらリンクへ進まない)。`prepareJob` は、起こす前のジョブに手を入れる (#1619)
   */
  private async compile(
    run: ActiveRun,
    sandbox: Sandbox,
    clangPkg: Package,
    driver: ClangDriver,
    args: readonly string[],
    prepareJob: (job: readonly string[]) => readonly string[] = (job) => job
  ): Promise<CompileOutcome | null> {
    const driverProcess = await sandbox
      .command(clangPkg.command(driver), ['-###', ...args])
      .spawn({ stdin: 'closed', stdout: 'capture', stderr: 'capture' });
    if (!this.holdProcess(run, driverProcess, false)) return null;
    const driverResult = await driverProcess.wait({ check: false });
    run.process = null;
    if (run.aborted) return null;

    // `-###` の出力は stderr に出る (stdout も合わせて読む)
    const { jobs, diagnostics } = parseDriverOutput(driverResult.stderr.text() + driverResult.stdout.text());
    if (driverResult.exitCode !== 0 || jobs.length === 0) {
      return {
        exitCode: driverResult.exitCode !== 0 ? driverResult.exitCode : 1,
        stdout: '',
        stderr: diagnostics || `${driver}: error: the driver produced no commands to run\n`,
        jobs: [],
      };
    }
    const unknown = jobs.find((job) => !CLANG_TOOLS.has(job[0] ?? ''));
    if (unknown) {
      return {
        exitCode: 1,
        stdout: '',
        stderr: `${diagnostics}${driver}: error: unsupported tool in the driver commands: ${JSON.stringify(unknown[0] ?? '')}\n`,
        jobs: [],
      };
    }

    const tempDir = `${WORKSPACE_DIR}/${CLANG_TEMP_DIR}`;
    await sandbox.fs.mkdir(tempDir);
    if (run.aborted) return null;

    let stdout = '';
    let stderr = diagnostics;
    const started: string[][] = [];
    for (const job of jobs) {
      const prepared = [...prepareJob(relocateTempPaths(job, tempDir))] as [string, ...string[]];
      const [tool, ...toolArgs] = prepared;
      started.push(prepared);
      const child = await sandbox
        .command(clangPkg.command(tool), toolArgs)
        .spawn({ stdin: 'closed', stdout: 'capture', stderr: 'capture' });
      if (!this.holdProcess(run, child, false)) return null;
      const result = await child.wait({ check: false });
      run.process = null;
      if (run.aborted) return null;
      stdout += result.stdout.text();
      stderr += result.stderr.text();
      if (result.exitCode !== 0) return { exitCode: result.exitCode, stdout, stderr, jobs: started };
    }
    return { exitCode: 0, stdout, stderr, jobs: started };
  }

  /**
   * 利用者のプログラムを sandbox に入れる。名前があれば (#1619)、それを `argv[0]` にする。生の wasm をそのまま入れると
   * コマンド名は `main` になる
   */
  private async installProgram(
    wasmer: Wasmer,
    sandbox: Sandbox,
    wasm: Uint8Array,
    name: string | undefined
  ): Promise<Package | CommandRef> {
    if (name === undefined || name === 'main' || !COMMAND_NAME.test(name)) return sandbox.installPackage(wasm);
    const pkg = await wasmer.packages.create({
      modules: { program: wasm },
      commands: { [name]: { module: 'program' } },
      entrypoint: name,
    });
    return (await sandbox.installPackage(pkg)).command(name);
  }

  /**
   * 打った引数のまま clang を動かし、できたファイルを返す (#1619)。プログラムは動かさない。
   *
   * 実行ファイルを作るときは、実行ボタンと同じ支援コード (`STDOUT_SUPPORT_SOURCE`) とリンクの引数を足す。支援コードは
   * 先に別のコマンドで `.o` にしておき、打ったオプション (`-Werror`・`-std=c89` など) を支援コードに効かせない
   */
  private async runBuild(
    run: ActiveRun,
    wasmer: Wasmer,
    clangPkg: Package,
    callbacks: ExecutionCallbacks,
    { args, files }: BuildRequest
  ): Promise<ExecutionResult> {
    const { driverArgs, inputs, links, informationOnly } = readGccArguments(args);
    const failure = (exitCode: number): ExecutionResult => ({ success: false, exitCode, stdout: '', stderr: '' });
    if (!informationOnly && inputs.length === 0) {
      callbacks.onStderr('clang: error: no input files\n');
      return failure(1);
    }
    let sandbox: Sandbox | null = null;
    try {
      const supportSource = `${WORKSPACE_DIR}/${stdoutSupportFileName(C_SOURCE_FILE)}`;
      const supportObject = supportSource.replace(/\.c$/, '.o');
      sandbox = await wasmer.sandboxes.create({
        packages: [clangPkg],
        files: {
          ...Object.fromEntries(files.map(({ path, bytes }) => [`${WORKSPACE_DIR}/${path}`, bytes])),
          [supportSource]: STDOUT_SUPPORT_SOURCE,
        },
      });
      if (run.aborted) return abortedResult();

      if (informationOnly) {
        const process = await sandbox
          .command(clangPkg.command('clang'), [...driverArgs, ...TARGET_ARGS])
          .spawn({ stdin: 'closed', stdout: 'capture', stderr: 'capture' });
        if (!this.holdProcess(run, process, false)) return abortedResult();
        const answer = await process.wait({ check: false });
        run.process = null;
        if (run.aborted) return abortedResult();
        callbacks.onStdout(answer.stdout.text());
        callbacks.onStderr(answer.stderr.text());
        return answer.exitCode === 0 ? { ...failure(0), success: true } : failure(answer.exitCode);
      }

      // 後ろに書いた指定が勝つので、target は打った引数の後ろに置く
      const compileOnly = [...TARGET_ARGS, ...EMULATED_CLOCKS_DEFINE];
      if (links) {
        const support = await this.compile(run, sandbox, clangPkg, 'clang', [
          supportSource,
          '-c',
          '-o',
          supportObject,
          ...compileOnly,
        ]);
        if (!support) return abortedResult();
        if (support.exitCode !== 0) throw new Error(`the support code did not compile: ${support.stderr.trim()}`);
        await sandbox.fs.remove(`${WORKSPACE_DIR}/${CLANG_TEMP_DIR}`, { recursive: true });
        if (run.aborted) return abortedResult();
      }
      callbacks.onProgress?.('Compiling...');
      const compiled = await this.compile(
        run,
        sandbox,
        clangPkg,
        'clang',
        [
          ...driverArgs,
          ...(links ? [supportObject] : []),
          ...compileOnly,
          // `__FILE__` と assert の文にも、打ったとおりの名前を出す
          `-fmacro-prefix-map=${WORKSPACE_DIR}/=`,
          ...(links ? LINK_ARGS : []),
        ],
        placeJobOutput
      );
      if (!compiled) return abortedResult();
      if (compiled.stdout) callbacks.onStdout(tidyBuildOutput(compiled.stdout));
      if (compiled.stderr) callbacks.onStderr(tidyBuildOutput(compiled.stderr));

      const builtFiles: BuiltFile[] = [];
      for (const job of compiled.jobs) {
        const path = jobOutputPath(job);
        if (path === null) continue;
        // 失敗したジョブの出力先は、できていないことがある
        const bytes = await sandbox.fs.readFile(`${WORKSPACE_DIR}/${path}`).catch(() => null);
        if (run.aborted) return abortedResult();
        if (!bytes) continue;
        const executable = job[0] === 'wasm-ld';
        if (executable && lacksMain(bytes)) {
          callbacks.onStderr('wasm-ld: error: undefined symbol: main\n');
          return { ...failure(1), builtFiles };
        }
        builtFiles.push({ path, bytes, executable });
      }
      return { ...failure(compiled.exitCode), success: compiled.exitCode === 0, builtFiles };
    } catch (error) {
      if (run.aborted) return abortedResult();
      console.error('[CExecutor] Build error:', error);
      const message = error instanceof Error ? error.message : String(error);
      if (this.isRuntimeCorruptionError(error)) this.markRuntimeCorrupted();
      callbacks.onStderr(`clang: error: ${message}\n`);
      return { ...failure(1), error: message };
    } finally {
      sandbox?.close().catch(() => {});
    }
  }

  protected _onAbort(): void {
    console.log('[CExecutor] Abort requested');
    const run = this.activeRun;
    if (!run) return;
    // この run を手放す: 以後の段階の境目でこの run は先へ進まない (#711)
    run.aborted = true;
    this.activeRun = null;
    if (run.process) {
      this.killProcess(run, run.process, run.isProgram);
    }
  }

  /**
   * spawn した Process を run に持たせる。spawn を待つ間に停止されていたら、
   * 起動したばかりの Process をその場で止めて false を返す (呼び出し側は先へ進まない)
   */
  private holdProcess(run: ActiveRun, process: Process, isProgram: boolean): boolean {
    if (run.aborted) {
      this.killProcess(run, process, isProgram);
      return false;
    }
    run.process = process;
    run.isProgram = isProgram;
    return true;
  }

  /** 停止した run の Process (コンパイラか利用者プログラム) を止める */
  private killProcess(run: ActiveRun, process: Process, isProgram: boolean): void {
    // Force-terminate the process
    process.kill().catch(() => {
      // Ignore errors - process may already have exited
    });

    if (isProgram) {
      // Notify user
      run.callbacks.onStderr(PROGRAM_STOPPED_NOTICE);
    }

    // Mark runtime for reset as a conservative fallback
    // (in case the kill leaves the worker pool in a bad state; the same holds for the compiler)
    this.markRuntimeCorrupted();
    run.process = null;
    console.log('[CExecutor] Runtime marked for reset');
  }

  /**
   * Check if an error indicates runtime corruption
   */
  private isRuntimeCorruptionError(error: unknown): boolean {
    const errorMsg = error instanceof Error ? error.message : String(error);
    const lowerMsg = errorMsg.toLowerCase();
    return RUNTIME_ERROR_PATTERNS.some((pattern) => lowerMsg.includes(pattern));
  }

  /**
   * Reset the Wasmer runtime to a clean state
   * Clears all instance references but keeps cached binary for fast reinitialization
   */
  override async resetRuntime(): Promise<void> {
    console.log('[CExecutor] Performing full runtime reset...');

    // 実行中の run の所有 (activeRun) はここで外さない: 復旧のための reset は run の中から呼ばれ、
    // その間の abort もその run に効かせる (#711)

    // Close the Wasmer client and clear Clang package (but keep binary cached for fast reload)
    this.closeWasmer();
    this.clangPkg = null;

    // Reset base class state
    await super.resetRuntime();

    console.log('[CExecutor] Runtime reset complete, will reinitialize on next run');
  }

  /**
   * Close the Wasmer client (releases workers) and drop the reference
   */
  private closeWasmer(): void {
    const wasmer = this.wasmer;
    this.wasmer = null;
    wasmer?.close().catch((error: unknown) => {
      console.warn('[CExecutor] Failed to close Wasmer client:', error);
    });
  }

  parseErrors(stderr: string): ParsedError[] {
    return parseClangErrors(stderr);
  }

  /**
   * 取得済みの clang の bundle (#711)。この executor は専用の Worker の中で動き、停止のたびに Worker ごと捨てられるので、
   * host (`clangWorkerHost.ts`) がこれをメイン側へ写し、次の Worker に `useClangBundle` で渡して取り直さない
   */
  get clangBundle(): Uint8Array | null {
    return this.clangBinary;
  }

  /** 前の Worker が取得した clang の bundle を使う。持っていれば initialize は取得しない (#711) */
  useClangBundle(bytes: Uint8Array): void {
    this.clangBinary = bytes;
  }

  /** 次の初期化でコンパイラを取得したら、使い始める前に動作を確かめる (#1531) */
  requireSelfCheck(): void {
    this.selfCheckRequired = true;
  }

  override dispose(): void {
    // 実行中の run を止めてから手放す (止めずに参照だけ外すと、その run が後続の段階へ進む)
    this._onAbort();
    super.dispose();
    this.closeWasmer();
    this.clangPkg = null;
    this.clangBinary = null; // Release cached binary on dispose
  }
}

/**
 * 非対話の実行の stdin を書いて閉じる (#802)。待たない: 読まずに終わるプログラムでも run を止めない。
 * 書けなかった (プログラムが先に終わった) ときの失敗は捨てる
 */
function feedAndClose(stdin: WritableBytes, text: string): void {
  void (async () => {
    try {
      if (text) await stdin.write(text);
    } catch {
      // 読まずに終わったプログラム
    }
    try {
      await stdin.close();
    } catch {
      // 既に閉じている
    }
  })();
}

/**
 * 対話の実行の stdin (#707) を Wasmer の pipe に写す。書き込みと close を 1 本の列に並べ、渡した行を
 * 順に届けてから閉じる (close で EOF。プログラムは止めない)。close の後の行は捨てる。
 * プログラムが先に終わって書けなかったときの失敗は捨てる
 */
export function pipeInteractiveStdin(stdin: WritableBytes): InteractiveStdin {
  let closed = false;
  let queue: Promise<void> = Promise.resolve();
  const enqueue = (op: () => Promise<void>): void => {
    queue = queue.then(op).catch(() => {
      // 読まずに終わった・既に閉じている
    });
  };
  return {
    writeLine(line) {
      if (closed) return;
      enqueue(() => stdin.write(line));
    },
    close() {
      if (closed) return;
      closed = true;
      enqueue(() => stdin.close());
    },
  };
}

/**
 * Decode a process output stream and forward it to a callback.
 * Stream errors (e.g., when the program ends abruptly) are ignored.
 */
async function pumpOutput(stream: ReadableBytes | null, onText: (text: string) => void): Promise<void> {
  if (!stream) return;
  const decoder = new TextDecoder();
  try {
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      if (text) onText(text);
    }
    const rest = decoder.decode();
    if (rest) onText(rest);
  } catch {
    // Ignore stream errors
  }
}
