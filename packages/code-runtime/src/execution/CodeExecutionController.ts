/**
 * CodeExecutionController - コード実行の制御
 * 言語に応じたExecutorの選択、実行、中断を管理
 */

import { type ExecutionFile, type OutputFileIssue, supportsInputFiles } from '../executors/files/executionFiles.js';
import type {
  ExecutionCallbacks,
  ExecutionOptions,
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

/** 実行可能な言語 */
export const EXECUTABLE_LANGUAGES = ['c', 'cpp', 'javascript', 'typescript', 'python', 'p5js'];

/** コンパイル型言語 */
const COMPILED_LANGUAGES = ['c', 'cpp'];

/** プログラムの引数 (#712) を渡せる言語。ほかの言語では引数を渡さず、その旨をターミナルに出す */
export const ARGS_LANGUAGES: readonly string[] = ['c', 'cpp'];

/** 言語がプログラムの引数 (#712) を受け取れるか */
export function supportsProgramArgs(language: string): boolean {
  return ARGS_LANGUAGES.includes(language);
}

// 入力ファイル (#992) を渡せる言語。ほかの言語では渡さず、その旨をターミナルに出す。正本は `executionFiles.ts`
// (非対話の実行も同じ言語に絞るため。#1256)
export { INPUT_FILES_LANGUAGES, supportsInputFiles } from '../executors/files/executionFiles.js';

/** 複数のソースをまとめてコンパイルできる言語 (#713。C だけ。C++ は対象外)。ほかの言語では渡さず、その旨をターミナルに出す */
export const PROGRAM_SOURCES_LANGUAGES: readonly string[] = ['c'];

/** 言語が複数のソースからなるプログラム (#713) を受け取れるか */
export function supportsProgramSources(language: string): boolean {
  return PROGRAM_SOURCES_LANGUAGES.includes(language);
}

/**
 * program を渡さない run の診断のうち、所有タブに付けてよいファイル (#713)。単一ファイルの run が置く利用者のソースの
 * 名前で、入力ファイル (#992) のヘッダなど、ほかのファイルの診断を所有タブの行に付けない (`file` の無い診断は付ける)
 */
const SINGLE_SOURCE_FILES: ReadonlySet<string> = new Set([C_SOURCE_FILE, CPP_SOURCE_FILE]);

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
  /** `output/` の下に書かれたファイル (`path` は `output/` から始まる) */
  files: readonly ExecutionFile[];
  /** 回収できなかったものとその理由 */
  issues: readonly OutputFileIssue[];
}

/** ランタイム状態 */
export type RuntimeState = 'not-ready' | 'loading' | 'ready';

export interface CodeExecutionCallbacks {
  /**
   * run を始めた (断らずに走り出した)。`ownerTabId` は onRecordEvent と同じ run の所有タブ (授業の教材の生成物を
   * タブごとに持つ editor が、そのタブの前の生成物を捨てるのに使う。ADR-0715)
   */
  onRunStart?: (ownerTabId: string | undefined) => void;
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
   * コンパイル型言語かチェック
   */
  private isCompiled(language: string): boolean {
    return COMPILED_LANGUAGES.includes(language);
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
    // 引数は最初の await より前に複製して固定する (#712。実行中の編集・別タブの引数が混ざらない)
    const args = target.args ? [...target.args] : [];
    // 入力ファイルも同じ (#992)。`slice` は、呼び出し側が大きなバッファの一部を渡していても、その範囲だけを写す
    const inputFiles = target.inputFiles?.map(({ path, bytes }) => ({ path, bytes: bytes.slice() }));
    // 複数のソース (#713) も同じ。名前・内容・タブ・チェーンの根を要素ごとに写す (実行中の編集・改名・タブの削除が混ざらない)
    const program = target.program && copyProgram(target.program);
    if (this.isRunning) {
      this.callbacks.onNotification?.(this.translate('alreadyRunning'));
      return;
    }

    // 試験の許可言語 (#727)。保存状態の復元や直接の状態変更で非許可の言語になったタブも、ここで止める
    if (this.languageGate && !this.languageGate(target.language)) {
      this.callbacks.onNotification?.(
        this.translate('languageNotAllowed', { language: target.language }),
        'language-not-allowed'
      );
      return;
    }

    if (!this.isExecutable(target.language)) {
      this.callbacks.onNotification?.(this.translate('languageNotExecutable', { language: target.language }));
      return;
    }

    const executor = this.getExecutorForLanguage(target.language);
    if (!executor) {
      this.callbacks.onNotification?.(this.translate('runtimeNotFound', { language: target.language }));
      return;
    }

    const runId = ++this.runSeq;
    this.activeRunId = runId;
    const isCurrent = (): boolean => this.activeRunId === runId;

    // Check if runtime needs recovery (for C/C++ after forced stop)
    const needsRecovery = executor.isRuntimeCorrupted?.() ?? false;

    const ownerTabId = target.ownerTabId;
    // 複数のソース (#713) は対応する言語 (C) のときだけ渡す。渡さなければ、ほかはすべて従来の単一ファイルの run と同じ
    const programPassed = program && supportsProgramSources(target.language) ? program : undefined;
    const sources = programPassed && programSources(programPassed);
    this.currentExecutor = executor;
    this.activeTarget = { language: target.language, ownerTabId };
    this.isRunning = true;
    this.callbacks.onRunStart?.(ownerTabId);
    this.callbacks.onClearErrors?.(ownerTabId);
    // 選んだファイルのタブのマーカーも、この run の開始時に消す (所有タブは上で消した)
    for (const tabId of programFileTabs(programPassed, ownerTabId)) this.callbacks.onClearErrors?.(tabId);
    const markerTabOf = markerTabResolver(programPassed, ownerTabId);

    const isCompiled = this.isCompiled(target.language);
    const langName = executor.config.name;

    this.terminal?.clear();
    this.terminal?.markRunStarted(runId);

    // Show recovery message if needed
    if (needsRecovery) {
      this.terminal?.writeInfo('$ Recovering from previous error...\n');
      this.callbacks.onRuntimeStatusChange?.(target.language, 'loading');
    }

    if (isCompiled) {
      this.terminal?.writeInfo(`$ Compiling ${langName} program (${target.filename})...\n`);
    } else {
      this.terminal?.writeInfo(`$ Running ${langName} (${target.filename})...\n`);
    }

    // 複数のソース (#713) も黙って捨てない: 使うならファイルの一覧を、渡せない言語ならその旨を 1 行出す
    if (sources) {
      const paths = sources.map(({ path }) => quoteForTerminal(path)).join(',');
      this.terminal?.writeInfo(`$ Sources (${sources.length}): [${paths}]\n`);
    } else if (program) {
      this.terminal?.writeInfo(
        `$ Program sources are not supported for ${langName}; running ${target.filename} alone\n`
      );
    }

    // 引数 (#712) は黙って捨てない: 渡すならその値を、渡せない言語ならその旨を 1 行出す
    const argsSupported = supportsProgramArgs(target.language);
    if (args.length > 0) {
      if (argsSupported) {
        this.terminal?.writeInfo(`$ Arguments (${args.length}): [${args.map(quoteForTerminal).join(',')}]\n`);
      } else {
        this.terminal?.writeInfo(`$ Program arguments are not supported for ${langName}; running without them\n`);
      }
    }
    // 入力ファイル (#992) も同じ
    const filesSupported = supportsInputFiles(target.language);
    if (inputFiles && inputFiles.length > 0) {
      if (filesSupported) {
        const paths = inputFiles.map(({ path }) => quoteForTerminal(path)).join(',');
        this.terminal?.writeInfo(`$ Input files (${inputFiles.length}): [${paths}]\n`);
      } else {
        this.terminal?.writeInfo(`$ Input files are not supported for ${langName}; running without them\n`);
      }
    }
    // どれも無ければ従来と同じ呼び出しにする (argc = 1 の挙動を変えない)。複数のソースのタブとチェーンの根は実行系に渡さない
    const passed: ExecutionOptions = {
      ...(argsSupported && args.length > 0 ? { args } : {}),
      ...(filesSupported && inputFiles ? { inputFiles } : {}),
      ...(programPassed
        ? {
            program: {
              entryPath: programPassed.entryPath,
              files: programPassed.files.map(({ path, code }) => ({ path, code })),
            },
          }
        : {}),
    };
    const runOptions = Object.keys(passed).length > 0 ? passed : undefined;

    // コード実行イベントを記録 (ADR-0021: start / result の 2 イベント)
    const executionStartedAt = performance.now();
    this.callbacks.onRecordEvent?.(
      {
        type: 'codeExecution',
        data: {
          phase: 'start',
          filename: target.filename,
          language: target.language,
          // 複数のソースの run (#713) だけ、置いたファイルの名前とチェーンの根 (入口が先頭)。result には載せない
          ...(sources ? { sources } : {}),
        },
        description: this.translate('codeExecution', { filename: target.filename }),
      },
      ownerTabId
    );

    // 実行結果を記録する (ADR-0021)。catch/abort を含む全終端経路から 1 回だけ呼ぶ。
    let resultRecorded = false;
    const recordResult = (outcome: CodeExecutionOutcome, exitCode: number | null): void => {
      if (resultRecorded) return;
      resultRecorded = true;
      this.terminal?.markRunFinished(outcome);
      this.callbacks.onRecordEvent?.(
        {
          type: 'codeExecution',
          data: {
            phase: 'result',
            filename: target.filename,
            language: target.language,
            outcome,
            exitCode,
            elapsedMs: Math.round(performance.now() - executionStartedAt),
          },
          description: `${target.filename}: ${outcome}${exitCode !== null ? ` (exit ${exitCode})` : ''}`,
        },
        ownerTabId
      );
    };
    this.recordAbortedResult = () => recordResult('aborted', null);

    // 今の run の取得の失敗を受け手に渡したか (#1069。渡したら読み込みの表示は外さない)
    let fetchFailure: ClangFetchFailure | null = null;
    try {
      // 初回は初期化 (C / C++ はここで初めて実行系を読み込む = #617。並行する初期化は executor が 1 つにまとめる)
      if (!executor.isInitialized) {
        if (isCompiled) {
          this.callbacks.onShowClangLoading?.();
        }
        this.callbacks.onRuntimeStatusChange?.(target.language, 'loading');

        // 文言が変わったときだけターミナルに 1 行書く (取得の量の更新ごとに書かない。#1069)
        let lastMessage: string | null = null;
        try {
          await executor.initialize((progress) => {
            if (!isCurrent()) return;
            if (isCompiled) {
              this.callbacks.onClangProgress?.(progress);
            }
            if (progress.message === lastMessage) return;
            lastMessage = progress.message;
            if (isCompiled) {
              this.callbacks.onUpdateClangStatus?.(progress.message);
            }
            this.terminal?.writeInfo(progress.message + '\n');
          });
        } catch (error) {
          // 失敗した初期化は残らない (次の実行で取り直す)。表示を loading のまま残さない
          this.callbacks.onRuntimeStatusChange?.(target.language, 'not-ready');
          if (isCompiled && isCurrent() && error instanceof ClangFetchError && this.callbacks.onClangFetchFailed) {
            fetchFailure = error.failure;
          }
          throw error;
        } finally {
          // 待ちが終われば、成否と停止を問わず読み込みの表示を外す (停止した run の待ちの後も残さない)。
          // ただし今の run の取得の失敗は、受け手が表示を失敗の案内に切り替えるので外さない (#1069)
          if (isCompiled && !fetchFailure) {
            this.callbacks.onHideClangLoading?.();
          }
        }

        this.callbacks.onRuntimeStatusChange?.(target.language, 'ready');
      }

      // 初期化を待つ間に停止された run は実行しない
      if (!isCurrent()) return;

      const callbacks: ExecutionCallbacks = {
        onStdout: (text: string) => {
          if (isCurrent()) this.terminal?.write(text);
        },
        onStderr: (text: string) => {
          if (!isCurrent()) return;
          this.terminal?.writeError(text);
          // マーカーを付けるタブごとに分けて、タブごとに 1 回渡す (#713。付け先の無い診断は捨てる)
          for (const [tabId, errors] of groupByMarkerTab(executor.parseErrors(text) ?? [], markerTabOf)) {
            this.callbacks.onShowErrors?.(errors, tabId);
          }
        },
        onStdinReady: (stdin: InteractiveStdin) => {
          // 選択の無い Ctrl+C は停止ボタンと同じ abort (#707)。古い run の Ctrl+C は新しい run を止めない
          if (isCurrent()) {
            this.terminal?.connectStdin(stdin, {
              onInterrupt: () => {
                if (isCurrent()) this.abort();
              },
            });
          }
        },
        onProgress: (msg: string) => {
          if (isCurrent()) this.terminal?.writeInfo(msg + '\n');
        },
      };
      const result = runOptions
        ? await executor.run(target.code, callbacks, runOptions)
        : await executor.run(target.code, callbacks);

      // 停止済み (abort が aborted を記録済み) の run は、結果も表示も新しい run に任せる
      if (result && isCurrent()) {
        const outcome = result.outcome ?? (result.success ? 'success' : 'failure');
        this.writeOutcome(langName, outcome, result.exitCode, result.error, result.timeoutMs);
        const exitCode = outcome === 'success' || outcome === 'failure' ? (result.exitCode ?? null) : null;
        recordResult(outcome, exitCode);
        if (result.outputFiles) {
          this.callbacks.onOutputFiles?.({ files: result.outputFiles, issues: result.outputIssues ?? [] }, ownerTabId);
        }
      }
    } catch (error) {
      console.error('[CodeExecutionController] Execution error:', error);
      if (!isCurrent()) return;
      if (!fetchFailure) this.callbacks.onHideClangLoading?.();

      // Handle unrecoverable Wasmer SDK corruption
      if (error instanceof WasmerSdkCorruptedError) {
        this.terminal?.writeError(
          '\n[System] The WebAssembly runtime is corrupted and cannot be recovered.\n' +
            '[System] Please reload the page to continue using the C/C++ compiler.\n'
        );
        this.callbacks.onRuntimeStatusChange?.(target.language, 'not-ready');
      } else {
        this.terminal?.writeError('Execution error: ' + error + '\n');
      }
      if (fetchFailure) {
        // 読み込みの表示が失敗と次の操作を案内するので、汎用の通知は重ねない (#1069)
        this.callbacks.onClangFetchFailed?.({ ...fetchFailure }, ownerTabId);
      } else {
        this.callbacks.onNotification?.(this.translate('executionFailed'));
      }
      recordResult('error', null);
    } finally {
      // 今の run のときだけ状態を戻す (停止 → 再実行の後の古い run は何も書かない)
      if (isCurrent()) {
        // abort 経路 (recordAbortedResult) を含め、未記録なら記録漏れを塞ぐ。
        recordResult('error', null);
        this.recordAbortedResult = null;
        this.isRunning = false;
        this.currentExecutor = null;
        this.activeRunId = null;
        this.terminal?.disconnectStdin();
        this.callbacks.onRunEnd?.();
      }
    }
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
      this.terminal?.writeError(`\n$ ${langName} execution aborted\n`);
      // ADR-0021: 中断も結果として記録する (run() の finally より先に確定させる)
      recordAborted?.();
      this.callbacks.onRunEnd?.();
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
