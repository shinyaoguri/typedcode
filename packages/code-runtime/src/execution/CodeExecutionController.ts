/**
 * CodeExecutionController - コード実行の制御
 * 言語に応じたExecutorの選択、実行、中断を管理
 */

import type { ExecutionFile, OutputFileIssue } from '../executors/files/executionFiles.js';
import type {
  BuildRequest,
  BuiltFile,
  BuiltProgram,
  ExecutionCallbacks,
  ExecutionOptions,
  ExecutionResult,
  ILanguageExecutor,
  InitializationProgress,
  InteractiveStdin,
  ParsedError,
} from '../executors/interfaces/ILanguageExecutor.js';
import type { CTerminal } from '../terminal/CTerminal.js';
import type { CodeExecutionEventData, CodeExecutionOutcome, CodeExecutionSource, EventType } from '@typedcode/shared';
// C / C++ は最初の実行まで Wasmer を読まない入口を通す (#617。CExecutor / CppExecutor を静的に import しない)
import { getLazyCExecutor, getLazyCppExecutor } from '../executors/c/LazyClangExecutor.js';
import { ClangFetchError, type ClangFetchFailure, WasmerSdkCorruptedError } from '../executors/c/errors.js';
import { getJavaScriptExecutor } from '../executors/javascript/JavaScriptExecutor.js';
import { getTypeScriptExecutor } from '../executors/typescript/TypeScriptExecutor.js';
import { getPythonExecutor } from '../executors/python/PythonExecutor.js';
import { getExecutionLimits } from '../executors/sandbox/limits.js';
// 名前の定数だけを読む (SDK を連れてこない。#617)
import { C_SOURCE_FILE, CPP_SOURCE_FILE } from '../executors/c/workspaceLayout.js';
import { RunRecord } from './RunRecord.js';
import {
  copyRunInputs,
  type ExecutionProgram,
  isCompiledLanguage,
  type RunInputs,
  selectRunInputs,
} from './runInputs.js';

/** コンパイラの取得の失敗 (#1069)。`onClangFetchFailed` の受け手 (editor の読み込みの表示) が読む */
export type { ClangFetchFailure, ClangFetchFailureKind } from '../executors/c/errors.js';

/**
 * 実行の通知と記録の description に使う文言の id (editor の翻訳では `notifications.<id>`)。
 * 実行系は翻訳を持たず、アプリが `translate` を渡す
 */
export type ExecutionMessageKey =
  | 'alreadyRunning'
  | 'languageNotAllowed'
  | 'languageNotExecutable'
  | 'runtimeNotFound'
  | 'codeExecution'
  | 'executionFailed';

/** 文言 id (と、`{language}` / `{filename}` に入れる値) から利用者向けの文言を作る */
export type ExecutionTranslate = (key: ExecutionMessageKey, params?: Record<string, string | number>) => string;

export interface CodeExecutionControllerOptions {
  /** 必須。実行系が出す通知と、記録される description の文言を作る */
  translate: ExecutionTranslate;
}

/** ターミナルの `gcc` と `./main` (#1619) が使う実行器。C だけ */
const COMMAND_LANGUAGE = 'c';

/** 実行可能な言語 */
export const EXECUTABLE_LANGUAGES = ['c', 'cpp', 'javascript', 'typescript', 'python', 'p5js'];

// 入力ファイル (#992) を渡せる言語。ほかの言語では渡さず、その旨をターミナルに出す。正本は `executionFiles.ts`
// (非対話の実行も同じ言語に絞るため。#1256)
export { INPUT_FILES_LANGUAGES, supportsInputFiles } from '../executors/files/executionFiles.js';
export {
  ARGS_LANGUAGES,
  type ExecutionProgram,
  type ExecutionProgramFile,
  PROGRAM_SOURCES_LANGUAGES,
  supportsProgramArgs,
  supportsProgramSources,
} from './runInputs.js';

/**
 * program を渡さない run の診断のうち、所有タブに付けてよいファイル (#713)。単一ファイルの run が置く利用者のソースの
 * 名前で、入力ファイル (#992) のヘッダなど、ほかのファイルの診断を所有タブの行に付けない (`file` の無い診断は付ける)
 */
const SINGLE_SOURCE_FILES: ReadonlySet<string> = new Set([C_SOURCE_FILE, CPP_SOURCE_FILE]);

/** 選んだファイルのタブ (#713)。所有タブ・重複・タブの無いファイルを除く */
function programFileTabs(program: ExecutionProgram | undefined, ownerTabId: string | undefined): string[] {
  const tabs = new Set<string>();
  for (const { tabId } of program?.files ?? []) {
    if (tabId !== undefined && tabId !== ownerTabId) tabs.add(tabId);
  }
  return [...tabs];
}

/**
 * 診断のマーカーを付けるタブ。`null` は付け先が無い (捨てる)。`undefined` は所有タブを持たない run の所有タブ
 * (`onShowErrors` に従来どおり渡す)
 */
type MarkerTabOf = (error: ParsedError) => string | undefined | null;

/**
 * run の開始時に、診断のマーカーを付けるタブの決め方を固定する (#713)。
 *
 * - 複数のソースの run: 入口の名前 → 所有タブ、選んだファイルの名前 → そのタブ、の表で決める。表に無いファイル
 *   (システムのヘッダ・入力ファイルのヘッダ・タブの無いファイル) の診断は捨てる。`file` の無い診断は所有タブ
 * - 単一ファイルの run: `file` が無いか、利用者のソースの名前 (`main.c` / `main.cpp`) の診断だけを所有タブに付ける
 *   (今までの「main.c の診断だけが所有タブに付く」と同じ。JavaScript / TypeScript / Python の診断は `file` が無い)
 */
function markerTabResolver(program: ExecutionProgram | undefined, ownerTabId: string | undefined): MarkerTabOf {
  if (!program) {
    return (error) => (error.file === undefined || SINGLE_SOURCE_FILES.has(error.file) ? ownerTabId : null);
  }
  const tabs = new Map<string, string | undefined>();
  for (const { path, tabId } of program.files) {
    if (tabId !== undefined) tabs.set(path, tabId);
  }
  tabs.set(program.entryPath, ownerTabId);
  return (error) => {
    if (error.file === undefined) return ownerTabId;
    return tabs.has(error.file) ? tabs.get(error.file) : null;
  };
}

/** 診断をマーカーを付けるタブごとに分ける (タブは最初に出てきた順、各タブの中は元の順)。付け先の無い診断は捨てる */
function groupByMarkerTab(
  errors: readonly ParsedError[],
  markerTabOf: MarkerTabOf
): Map<string | undefined, ParsedError[]> {
  const groups = new Map<string | undefined, ParsedError[]>();
  for (const error of errors) {
    const tabId = markerTabOf(error);
    if (tabId === null) continue;
    const group = groups.get(tabId);
    if (group) group.push(error);
    else groups.set(tabId, [error]);
  }
  return groups;
}

/** 実行が作ったファイル (#992) */
export interface ExecutionOutput {
  /** 作業ディレクトリに書かれたファイル (#1306。`path` は作業ディレクトリからの相対パス) */
  files: readonly ExecutionFile[];
  /** 回収できなかったものとその理由 */
  issues: readonly OutputFileIssue[];
  /** 渡した入力のうち、プログラムが消したもの */
  removedInputs: readonly string[];
}

/** 始まった run の中身 */
export interface RunStart {
  /** `button` = 実行ボタンからの run、`build` = ターミナルの `gcc`、`program` = ターミナルの `./main` (#1619) */
  kind: 'button' | 'build' | 'program';
  /** 動かすプログラムのソース (`program` では、作ったときのソース) */
  code: string;
}

/** ランタイム状態 */
export type RuntimeState = 'not-ready' | 'loading' | 'ready';

export interface CodeExecutionCallbacks {
  /**
   * run を始めた (断らずに走り出した)。`ownerTabId` は onRecordEvent と同じ run の所有タブ (授業の教材の生成物を
   * タブごとに持つ editor が、そのタブの前の生成物を捨てるのに使う。ADR-0715)
   */
  onRunStart?: (ownerTabId: string | undefined, start: RunStart) => void;
  onRunEnd?: () => void;
  /** `notice` は `#block-notification[data-notice]` に出す通知の id (無ければ空) */
  onNotification?: (message: string, notice?: string) => void;
  onRuntimeStatusChange?: (language: string, status: RuntimeState) => void;
  onShowClangLoading?: () => void;
  onHideClangLoading?: () => void;
  /** C / C++ の初期化の文言 (段階)。同じ run の中で文言が変わったときだけ呼ぶ (取得の量の更新では呼ばない。#1069) */
  onUpdateClangStatus?: (message: string) => void;
  /**
   * C / C++ の初期化の進み具合 (段階と取得の量。#1069)。届くたびに呼ぶ (Worker が 1% ごとに間引いて送る)。
   * 読み込みの表示の中を更新するためのもので、ターミナルや読み上げへは流さない
   */
  onClangProgress?: (progress: InitializationProgress) => void;
  /**
   * 今の run の初期化が、コンパイラの取得の失敗 (`ClangFetchError`) で終わった (#1069)。渡すと、読み込みの表示を
   * 外さず (`onHideClangLoading` を呼ばず)、汎用の `executionFailed` の通知も出さずにこれを呼ぶ。表示を外すかどうかは
   * 受け手が決める (editor は「再試行 / 編集に戻る」を選ばせる)。run はほかの失敗と同じく result (`error`) を記録して
   * 終わるので、再試行は新しい run として始める。`ownerTabId` は onRecordEvent と同じ run の所有タブ。
   * 渡さなければ (`/author`) 従来どおり表示を外して通知する
   */
  onClangFetchFailed?: (failure: ClangFetchFailure, ownerTabId: string | undefined) => void;
  /**
   * 実行の start / result を記録する。`ownerTabId` は run() に渡された `ExecutionTarget.ownerTabId`
   * (実行を始めたタブ) で、run の間ずっと同じ値を渡す (#698)。記録先は表示中のタブではなくこれで決める。
   */
  onRecordEvent?: (
    event: { type: EventType; data?: CodeExecutionEventData; description: string },
    ownerTabId: string | undefined
  ) => void;
  /**
   * 実行の診断をマーカーにする / 消す。`tabId` はマーカーを付ける・消すタブで、単一ファイルの run は所有タブ
   * (onRecordEvent と同じ)、複数のソースの run (#713) ではその診断のファイルのタブ。マーカーは表示中のタブではなく
   * このタブのモデルに付ける・消す (#741)。付けるのはタブごとに 1 回ずつ (同じ stderr の中では出てきた順)。
   * 消すのは run の開始時で、所有タブと、複数のソースの run ではそれぞれのファイルのタブ
   */
  onShowErrors?: (errors: ParsedError[], tabId: string | undefined) => void;
  onClearErrors?: (tabId: string | undefined) => void;
  /**
   * 生成物 (#992) を受け取る。`inputFiles` を渡した run のプログラムが終わったときに 1 回、`onRunEnd` より前に呼ぶ
   * (終了コードは問わない。何も書かれていなければ空)。停止した run・古い run・コンパイルに失敗した run では呼ばない。
   * 生成物は proof に記録しない。`ownerTabId` は onRecordEvent と同じ run の所有タブ
   */
  onOutputFiles?: (output: ExecutionOutput, ownerTabId: string | undefined) => void;
}

export interface ExecutionTarget {
  language: string;
  filename: string;
  code: string;
  /**
   * この run の所有者 = 実行を始めたタブの ID (#698)。開始時に固定し、start / result の記録先にする。
   * filename は改名・重複があるので所有者の判別に使わない。タブを持たない呼び出し (/author) は省略する。
   */
  ownerTabId?: string;
  /**
   * プログラムの引数 (#712)。`argv[1]` 以降にそのまま渡す (シェルの解釈はしない)。C / C++ だけが受け取る。
   * run() の開始時に複製して固定するので、実行中に呼び出し側の配列を変えても、その run には効かない。
   * 実行の入力 (stdin と同じ扱い) で、proof には記録しない
   */
  args?: readonly string[];
  /**
   * 入力ファイル (#992)。空の配列は「入力は無いが、生成物は回収する」で、省略すると従来の実行になる。C / C++ と
   * p5.js (#1296。読むだけ) が受け取る。run() の開始時に中身ごと複製して固定するので、実行中に一覧や中身を変えても、その run には効かない。
   * 実行の入力 (stdin・args と同じ扱い) で、proof には記録しない
   */
  inputFiles?: readonly ExecutionFile[];
  /**
   * 一緒にコンパイルするファイル (#713)。C だけが受け取る (ほかの言語では渡さず、その旨をターミナルに出す)。
   * run() の開始時に複製して固定するので、実行中に呼び出し側の配列や要素 (名前・内容) を変えても、その run には効かない。
   * 省略すると従来の単一ファイルの実行。記録には start の `sources` (名前とチェーンの根の一覧) だけが載る
   */
  program?: ExecutionProgram;
}

/** ターミナルのコマンド (#1619) の、`gcc` と `./main` に共通の部分 */
interface CommandTarget {
  filename: string;
  /** 記録とマーカーの既定のタブ。`ExecutionTarget.ownerTabId` と同じ扱い */
  ownerTabId?: string;
  /** ターミナルに出す代わりに stdout を受け取る (`>`) */
  onStdout?: (text: string) => void;
}

/** ターミナルの `gcc` 1 回 (#1619) */
export interface BuildCommand extends CommandTarget, BuildRequest {
  kind: 'build';
  /** ファイル名 → 診断のマーカーを付けるタブ */
  tabs: ReadonlyMap<string, string>;
}

/** ターミナルの `./main` 1 回 (#1619) */
export interface ProgramCommand extends CommandTarget, BuiltProgram {
  kind: 'program';
  args: readonly string[];
  /** 入口のソース (作ったときの中身) */
  code: string;
  /** 2 つ以上のソースから作ったとき、start の記録に載せる一覧 (#713 と同じ形) */
  programSources?: CodeExecutionSource[];
  /** `ExecutionTarget.inputFiles` と同じ */
  inputFiles?: readonly ExecutionFile[];
  /** `<` で渡す入力。渡すと、ターミナルにはつながない */
  stdin?: string;
  /** 終わったときに、生成物に足すファイル (`>` の書き先)。`onOutputFiles` に一緒に渡す */
  redirectedOutput?: () => ExecutionFile;
}

/** コマンドの終わり方 */
export interface CommandResult {
  exitCode: number;
  builtFiles: readonly BuiltFile[];
  /** 停止された (停止ボタン・Ctrl+C) */
  aborted: boolean;
}

/** 停止したコマンドの終了コード (シェルと同じ、SIGINT の 130) */
const INTERRUPTED_EXIT_CODE = 130;

/** 始まった run 1 つ。`isCurrent` は、停止・終了・再実行の後の古い run では false になる */
interface ActiveRun {
  readonly language: string;
  readonly ownerTabId: string | undefined;
  readonly executor: ILanguageExecutor;
  readonly langName: string;
  readonly isCompiled: boolean;
  /** executor に渡す入力 (無ければ undefined) */
  readonly options: ExecutionOptions | undefined;
  readonly markerTabOf: MarkerTabOf;
  readonly record: RunRecord;
  /** ターミナルのコマンド (#1619) なら、その指定。段階や終わり方の行をターミナルに書かない */
  readonly command: BuildCommand | ProgramCommand | null;
  isCurrent(): boolean;
}

export class CodeExecutionController {
  private terminal: CTerminal | null = null;
  private currentExecutor: ILanguageExecutor | null = null;
  private isRunning = false;
  /** 実行中の中断を結果イベントとして記録する (ADR-0021)。run() が設定し finally で破棄。 */
  private recordAbortedResult: (() => void) | null = null;
  /** run の通し番号 (ターミナルの `data-exec-run` にも出す) */
  private runSeq = 0;
  /** 今の run の番号。停止・終了で null。古い run はこれと比べて自分が今の run かを知る */
  private activeRunId: number | null = null;
  private callbacks: CodeExecutionCallbacks = {};
  /** 今のコマンドが停止されたことを、`runCommand` に伝える (#1619) */
  private onCommandAborted: (() => void) | null = null;
  /** 今の run がターミナルのコマンド (#1619) か */
  private activeIsCommand = false;
  /** 今の run の言語と所有タブ */
  private activeTarget: { language: string; ownerTabId: string | undefined } | null = null;
  /** p5.js のスケッチの実行器 (#1295)。描画の場所を持つアプリだけが渡す */
  private sketchExecutor: ILanguageExecutor | null = null;
  /** 実行を始めてよい言語かを判定する (#727。試験の許可言語)。null は制限なし */
  private languageGate: ((language: string) => boolean) | null = null;
  private readonly translate: ExecutionTranslate;

  constructor(options: CodeExecutionControllerOptions) {
    this.translate = options.translate;
  }

  /**
   * ターミナルを設定
   */
  setTerminal(terminal: CTerminal): void {
    this.terminal = terminal;
  }

  /**
   * 実行開始の言語ゲートを設定する (#727)。拒否された言語は実行を始めず、run も記録しない
   */
  setLanguageGate(gate: ((language: string) => boolean) | null): void {
    this.languageGate = gate;
  }

  /**
   * p5.js のスケッチの実行器 (`P5Executor`。アプリの描画の場所を持つ) を設定する (#1295)。
   * 設定しないアプリ (`/author`) では p5.js を実行できない
   */
  setSketchExecutor(executor: ILanguageExecutor): void {
    this.sketchExecutor = executor;
  }

  /**
   * コールバックを設定
   */
  setCallbacks(callbacks: CodeExecutionCallbacks): void {
    this.callbacks = callbacks;
  }

  /**
   * 言語に対応するExecutorを取得
   */
  private getExecutorForLanguage(language: string): ILanguageExecutor | null {
    switch (language) {
      case 'c':
        return getLazyCExecutor();
      case 'cpp':
        return getLazyCppExecutor();
      case 'javascript':
        return getJavaScriptExecutor();
      case 'typescript':
        return getTypeScriptExecutor();
      case 'python':
        return getPythonExecutor();
      case 'p5js':
        return this.sketchExecutor;
      default:
        return null;
    }
  }

  /**
   * 言語が実行可能かチェック
   */
  isExecutable(language: string): boolean {
    return EXECUTABLE_LANGUAGES.includes(language);
  }

  /**
   * 実行中かどうか
   */
  get running(): boolean {
    return this.isRunning;
  }

  /** 実行中の run の言語と所有タブ (実行していなければ null) */
  get runningTarget(): { readonly language: string; readonly ownerTabId: string | undefined } | null {
    return this.isRunning ? this.activeTarget : null;
  }

  /**
   * コードを実行
   *
   * run ごとに通し番号を持ち、状態 (isRunning / currentExecutor / recordAbortedResult) の更新と
   * ターミナルへの出力は「自分が今の run のときだけ」行う (#290)。停止 → 即再実行で、古い run の
   * 遅れた出力や finally が新しい run を壊さない (古い run の出力は新しい run のターミナルに出ない、
   * 新しい run を停止できる)。実行系の例外はここで止め、editor・保存・export へ伝播させない。
   */
  async run(target: ExecutionTarget): Promise<void> {
    // 入力は最初の await より前に複製して固定する (#712 / #992 / #713)
    const inputs = copyRunInputs(target);
    const executor = this.acquireExecutor(target.language);
    if (!executor) return;

    await this.drive(this.startRun(target, executor, inputs), target.code);
  }

  /**
   * ターミナルのコマンド (`gcc` / `./main`。#1619) を 1 つ動かす。排他・停止・記録・マーカーは `run` と同じ仕組みに載せるが、
   * ターミナルは消さず、段階や終わり方の行も書かない (コマンドの出力だけが出る)。始められなければ null
   */
  async runCommand(command: BuildCommand | ProgramCommand): Promise<CommandResult | null> {
    const executor = this.acquireExecutor(COMMAND_LANGUAGE);
    if (!executor) return null;
    const run = this.startCommand(command, executor);
    // 停止したら、実行系の片付けや読み込みの終わりを待たずに返す (次のコマンドを打てるようにする)
    const aborted = new Promise<null>((resolve) => {
      this.onCommandAborted = () => resolve(null);
    });
    const result = await Promise.race([this.drive(run, ''), aborted]);
    return result
      ? { exitCode: result.exitCode, builtFiles: result.builtFiles ?? [], aborted: false }
      : { exitCode: INTERRUPTED_EXIT_CODE, builtFiles: [], aborted: true };
  }

  /** 始めた run を、初期化から後始末まで進める。停止された run は null、例外で終わった run は失敗の結果を返す */
  private async drive(run: ActiveRun, code: string): Promise<ExecutionResult | null> {
    const { executor, language } = run;
    // 今の run の取得の失敗を受け手に渡すか (#1069。渡すなら読み込みの表示は外さない)
    let fetchFailure: ClangFetchFailure | null = null;
    try {
      // 初回は初期化 (C / C++ はここで初めて実行系を読み込む = #617。並行する初期化は executor が 1 つにまとめる)
      if (!executor.isInitialized) {
        if (run.isCompiled) this.callbacks.onShowClangLoading?.();
        this.callbacks.onRuntimeStatusChange?.(language, 'loading');
        try {
          await executor.initialize(this.initializationReporter(run));
        } catch (error) {
          // 失敗した初期化は残らない (次の実行で取り直す)。表示を loading のまま残さない
          this.callbacks.onRuntimeStatusChange?.(language, 'not-ready');
          fetchFailure = this.fetchFailureToHandOver(run, error);
          throw error;
        } finally {
          // 待ちが終われば、成否と停止を問わず読み込みの表示を外す (停止した run の待ちの後も残さない)。
          // ただし今の run の取得の失敗は、受け手が表示を失敗の案内に切り替えるので外さない (#1069)
          if (run.isCompiled && !fetchFailure) this.callbacks.onHideClangLoading?.();
        }
        this.callbacks.onRuntimeStatusChange?.(language, 'ready');
      }

      // 初期化を待つ間に停止された run は実行しない
      if (!run.isCurrent()) return null;

      const callbacks = this.executionCallbacks(run);
      const result = run.options
        ? await executor.run(code, callbacks, run.options)
        : await executor.run(code, callbacks);

      // 停止済み (abort が aborted を記録済み) の run は、結果も表示も新しい run に任せる
      if (!result || !run.isCurrent()) return null;
      this.reportResult(run, result);
      return result;
    } catch (error) {
      console.error('[CodeExecutionController] Execution error:', error);
      if (!run.isCurrent()) return null;
      this.reportFailure(run, error, fetchFailure);
      return { success: false, exitCode: 1, stdout: '', stderr: '' };
    } finally {
      // 今の run のときだけ状態を戻す (停止 → 再実行の後の古い run は何も書かない)
      if (run.isCurrent()) this.finishRun(run);
    }
  }

  /** 実行できるかを判定し、できれば実行器を返す。できなければ理由を通知して null (run は始まらず、記録もしない) */
  private acquireExecutor(language: string): ILanguageExecutor | null {
    if (this.isRunning) {
      this.callbacks.onNotification?.(this.translate('alreadyRunning'));
      return null;
    }

    // 試験の許可言語 (#727)。保存状態の復元や直接の状態変更で非許可の言語になったタブも、ここで止める
    if (this.languageGate && !this.languageGate(language)) {
      this.callbacks.onNotification?.(this.translate('languageNotAllowed', { language }), 'language-not-allowed');
      return null;
    }

    if (!this.isExecutable(language)) {
      this.callbacks.onNotification?.(this.translate('languageNotExecutable', { language }));
      return null;
    }

    const executor = this.getExecutorForLanguage(language);
    if (!executor) this.callbacks.onNotification?.(this.translate('runtimeNotFound', { language }));
    return executor;
  }

  /** run を今の run にし、マーカーとターミナルを始まりの状態にして、start を記録する */
  private startRun(target: ExecutionTarget, executor: ILanguageExecutor, inputs: RunInputs): ActiveRun {
    const { language, ownerTabId } = target;
    const runId = ++this.runSeq;
    this.activeRunId = runId;

    // Check if runtime needs recovery (for C/C++ after forced stop)
    const needsRecovery = executor.isRuntimeCorrupted?.() ?? false;

    const langName = executor.config.name;
    const selected = selectRunInputs({ language, langName, filename: target.filename }, inputs);
    this.currentExecutor = executor;
    this.activeTarget = { language, ownerTabId };
    this.isRunning = true;
    this.activeIsCommand = false;
    this.callbacks.onRunStart?.(ownerTabId, { kind: 'button', code: target.code });
    this.callbacks.onClearErrors?.(ownerTabId);
    // 選んだファイルのタブのマーカーも、この run の開始時に消す (所有タブは上で消した)
    for (const tabId of programFileTabs(selected.program, ownerTabId)) this.callbacks.onClearErrors?.(tabId);

    this.terminal?.clear();
    this.terminal?.markRunStarted(runId);

    // Show recovery message if needed
    if (needsRecovery) {
      this.terminal?.writeInfo('$ Recovering from previous error...\n');
      this.callbacks.onRuntimeStatusChange?.(language, 'loading');
    }
    for (const line of selected.terminalLines) this.terminal?.writeInfo(line);

    // コード実行イベントを記録 (ADR-0021: start / result の 2 イベント)
    const record = new RunRecord(target, {
      record: (event) => this.callbacks.onRecordEvent?.(event, ownerTabId),
      onFinish: (outcome) => this.terminal?.markRunFinished(outcome),
    });
    record.start(this.translate('codeExecution', { filename: target.filename }), selected.sources);
    this.recordAbortedResult = () => record.finish('aborted', null);

    return {
      language,
      ownerTabId,
      executor,
      langName,
      isCompiled: isCompiledLanguage(language),
      options: selected.options,
      markerTabOf: markerTabResolver(selected.program, ownerTabId),
      record,
      command: null,
      isCurrent: () => this.activeRunId === runId,
    };
  }

  /** ターミナルのコマンド (#1619) を今の run にして、start を記録する */
  private startCommand(command: BuildCommand | ProgramCommand, executor: ILanguageExecutor): ActiveRun {
    const { ownerTabId, filename } = command;
    const runId = ++this.runSeq;
    this.activeRunId = runId;
    this.currentExecutor = executor;
    this.activeTarget = { language: COMMAND_LANGUAGE, ownerTabId };
    this.isRunning = true;
    this.activeIsCommand = true;
    const isBuild = command.kind === 'build';
    this.callbacks.onRunStart?.(ownerTabId, { kind: command.kind, code: isBuild ? '' : command.code });
    if (isBuild) for (const tabId of new Set(command.tabs.values())) this.callbacks.onClearErrors?.(tabId);
    this.terminal?.markRunStarted(runId);

    const record = new RunRecord(
      { filename, language: COMMAND_LANGUAGE },
      {
        record: (event) => this.callbacks.onRecordEvent?.(event, ownerTabId),
        onFinish: (outcome) => this.terminal?.markRunFinished(outcome),
      },
      !isBuild
    );
    record.start(this.translate('codeExecution', { filename }), isBuild ? undefined : command.programSources);
    this.recordAbortedResult = () => record.finish('aborted', null);

    const options: ExecutionOptions = isBuild
      ? {
          build: {
            args: [...command.args],
            files: command.files.map(({ path, bytes }) => ({ path, bytes: bytes.slice() })),
          },
        }
      : {
          binary: { name: command.name, bytes: command.bytes, sources: command.sources },
          ...(command.args.length > 0 ? { args: [...command.args] } : {}),
          ...(command.stdin === undefined ? {} : { stdin: command.stdin }),
          ...(command.inputFiles
            ? { inputFiles: command.inputFiles.map(({ path, bytes }) => ({ path, bytes: bytes.slice() })) }
            : {}),
        };
    return {
      language: COMMAND_LANGUAGE,
      ownerTabId,
      executor,
      langName: executor.config.name,
      isCompiled: true,
      options,
      // `gcc` の診断は、そのファイルのタブに付ける。プログラムの stderr は診断として読まない
      markerTabOf: ({ file }) => (isBuild && file !== undefined ? (command.tabs.get(file) ?? null) : null),
      record,
      command,
      isCurrent: () => this.activeRunId === runId,
    };
  }

  /** 初期化の進み具合の受け手。文言が変わったときだけターミナルに 1 行書く (取得の量の更新ごとに書かない。#1069) */
  private initializationReporter(run: ActiveRun): (progress: InitializationProgress) => void {
    let lastMessage: string | null = null;
    return (progress) => {
      if (!run.isCurrent()) return;
      if (run.isCompiled) this.callbacks.onClangProgress?.(progress);
      if (progress.message === lastMessage) return;
      lastMessage = progress.message;
      if (run.isCompiled) this.callbacks.onUpdateClangStatus?.(progress.message);
      if (!run.command) this.terminal?.writeInfo(progress.message + '\n');
    };
  }

  /** 初期化の失敗が今の run のコンパイラの取得の失敗で、受け手 (`onClangFetchFailed`) がいるなら、その内容 (#1069) */
  private fetchFailureToHandOver(run: ActiveRun, error: unknown): ClangFetchFailure | null {
    const handOver =
      run.isCompiled && run.isCurrent() && error instanceof ClangFetchError && this.callbacks.onClangFetchFailed;
    return handOver ? error.failure : null;
  }

  /** executor に渡すコールバック。どれも今の run のときだけ働く */
  private executionCallbacks(run: ActiveRun): ExecutionCallbacks {
    return {
      onStdout: (text: string) => {
        if (!run.isCurrent()) return;
        if (run.command?.onStdout) run.command.onStdout(text);
        else this.terminal?.write(text);
      },
      onStderr: (text: string) => {
        if (!run.isCurrent()) return;
        // 手元で打ったときと同じく、コマンドのエラーには色を付けない
        if (run.command) this.terminal?.write(text);
        else this.terminal?.writeError(text);
        // マーカーを付けるタブごとに分けて、タブごとに 1 回渡す (#713。付け先の無い診断は捨てる)
        for (const [tabId, errors] of groupByMarkerTab(run.executor.parseErrors(text) ?? [], run.markerTabOf)) {
          this.callbacks.onShowErrors?.(errors, tabId);
        }
      },
      onStdinReady: (stdin: InteractiveStdin) => {
        // 選択の無い Ctrl+C は停止ボタンと同じ abort (#707)。古い run の Ctrl+C は新しい run を止めない
        if (run.isCurrent()) {
          this.terminal?.connectStdin(stdin, {
            onInterrupt: () => {
              if (run.isCurrent()) this.abort();
            },
          });
        }
      },
      onProgress: (msg: string) => {
        if (run.isCurrent() && !run.command) this.terminal?.writeInfo(msg + '\n');
      },
    };
  }

  /** 終わった run の結果を表示・記録し、生成物を渡す */
  private reportResult(run: ActiveRun, result: ExecutionResult): void {
    const outcome = result.outcome ?? (result.success ? 'success' : 'failure');
    if (!run.command) {
      this.writeOutcome(run.langName, outcome, result.exitCode, result.error, result.timeoutMs);
    } else if (outcome === 'error' && result.error) {
      this.terminal?.writeError(`${result.error}\n`);
    }
    const exitCode = outcome === 'success' || outcome === 'failure' ? (result.exitCode ?? null) : null;
    run.record.finish(outcome, exitCode);
    const redirected = run.command?.kind === 'program' ? run.command.redirectedOutput?.() : undefined;
    if (result.outputFiles || redirected) {
      const { outputFiles = [], outputIssues: issues = [], removedInputs = [] } = result;
      const files = redirected
        ? [...outputFiles.filter(({ path }) => path !== redirected.path), redirected]
        : outputFiles;
      this.callbacks.onOutputFiles?.({ files, issues, removedInputs }, run.ownerTabId);
    }
  }

  /** 初期化か実行が例外で終わった run の失敗を表示・通知・記録する */
  private reportFailure(run: ActiveRun, error: unknown, fetchFailure: ClangFetchFailure | null): void {
    if (!fetchFailure) this.callbacks.onHideClangLoading?.();

    // Handle unrecoverable Wasmer SDK corruption
    if (error instanceof WasmerSdkCorruptedError) {
      this.terminal?.writeError(
        '\n[System] The WebAssembly runtime is corrupted and cannot be recovered.\n' +
          '[System] Please reload the page to continue using the C/C++ compiler.\n'
      );
      this.callbacks.onRuntimeStatusChange?.(run.language, 'not-ready');
    } else {
      this.terminal?.writeError('Execution error: ' + error + '\n');
    }
    if (fetchFailure) {
      // 読み込みの表示が失敗と次の操作を案内するので、汎用の通知は重ねない (#1069)
      this.callbacks.onClangFetchFailed?.({ ...fetchFailure }, run.ownerTabId);
    } else {
      this.callbacks.onNotification?.(this.translate('executionFailed'));
    }
    run.record.finish('error', null);
  }

  /** 今の run を終える */
  private finishRun(run: ActiveRun): void {
    // どの終端経路でも、未記録なら記録漏れを塞ぐ
    run.record.finish('error', null);
    this.recordAbortedResult = null;
    this.isRunning = false;
    this.currentExecutor = null;
    this.activeRunId = null;
    this.terminal?.disconnectStdin();
    this.callbacks.onRunEnd?.();
  }

  /** 実行の終わり方をターミナルに 1 行で出す (英語固定。既存の `execution aborted` と同じ流儀) */
  private writeOutcome(
    langName: string,
    outcome: CodeExecutionOutcome,
    exitCode: number,
    error?: string,
    timeoutMs?: number
  ): void {
    switch (outcome) {
      case 'success':
        this.terminal?.writeSuccess(`\n$ ${langName} exited with code ${exitCode}\n`);
        return;
      case 'failure':
        this.terminal?.writeError(`\n$ ${langName} failed with code ${exitCode}\n`);
        return;
      case 'timeout':
        // 上限は executor ごとに違う (Python は 60 秒)。executor が言わなければ JS / TS の sandbox の上限
        this.terminal?.writeError(
          `\n$ ${langName} execution timed out after ${Math.round((timeoutMs ?? getExecutionLimits().timeoutMs) / 1000)}s\n`
        );
        return;
      case 'aborted':
        this.terminal?.writeError(`\n$ ${langName} execution aborted\n`);
        return;
      case 'error':
        this.terminal?.writeError(`\n$ ${langName} execution error${error ? `: ${error}` : ''}\n`);
        return;
    }
  }

  /**
   * 実行を中断
   */
  abort(): void {
    if (this.currentExecutor && this.isRunning) {
      const langName = this.currentExecutor.config.name;
      const recordAborted = this.recordAbortedResult;
      // 先に「今の run」を外す: 以後この run の出力・finally は状態に触れない
      this.activeRunId = null;
      this.recordAbortedResult = null;
      this.isRunning = false;
      const executor = this.currentExecutor;
      this.currentExecutor = null;
      try {
        executor.abort();
      } catch (error) {
        console.error('[CodeExecutionController] abort failed:', error);
      }
      this.terminal?.disconnectStdin();
      if (!this.activeIsCommand) this.terminal?.writeError(`\n$ ${langName} execution aborted\n`);
      // ADR-0021: 中断も結果として記録する (run() の finally より先に確定させる)
      recordAborted?.();
      this.callbacks.onRunEnd?.();
      this.onCommandAborted?.();
      this.onCommandAborted = null;
    }
  }

  /**
   * リソースを解放
   */
  dispose(): void {
    this.abort();
    this.terminal = null;
    this.callbacks = {};
  }
}
