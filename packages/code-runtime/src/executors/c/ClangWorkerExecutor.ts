/**
 * C / C++ の実行系をメイン側から使う代理 (#711)。本物の executor (`CExecutor` / `CppExecutor`) と Wasmer の SDK は
 * 専用の Worker (`clangWorker.ts`) の中で動き、ここはメッセージでそれを動かす。
 *
 * なぜ Worker に入れるか: Wasmer の `Process.kill()` は協調的で、走っている wasm (重いコンパイル中の clang や、
 * 利用者の無限ループ) を止めない。止めた run は aborted で終わっても、wasm は SDK の worker の上で走り続けて
 * CPU とメモリを持ち続け、`wasmer.close()` もそれを待つ (packages/code-runtime/docs/pitfalls/code-execution.md)。Worker ごと
 * `terminate()` すれば、その中の SDK の worker pool (nested worker) と wasm も一緒に止まる。
 *
 * 契約:
 * - Worker は最初の `initialize()` まで起こさない (#617。この module 自体も `LazyClangExecutor` の `import()` で読む)
 * - `abort()` は、run が走っていれば (Worker の作り直しの初期化中・コンパイル中・実行中) Worker を terminate して、
 *   その run を `outcome: 'aborted'` で確定する (利用者のプログラムが動いていたら exit 137 と停止の通知)。
 *   run が無く初期化だけが進んでいれば、Worker を terminate して初期化を `ClangInitializationStoppedError` で
 *   reject する。どちらも無ければ何もしない
 * - 停止の後の run は、新しい Worker を起こして初期化し直してから走る (clang の bundle は前の Worker が取得したものを
 *   メイン側で持ち越して渡すので、取り直さない)。作り直しは run の中で行い、進み具合は `onProgress` に出す
 * - Worker のメッセージは、今の Worker の今の run の番号のものだけを扱う (停止 → 即再実行で古い出力が混ざらない)
 * - `parseErrors` は Worker に問い合わせない純粋関数 (`clangDiagnostics.ts`)
 *
 * `@wasmer/sdk` / `CExecutor` / `CppExecutor` を import しない (#617。それらは Worker の側だけが読む)
 */

import { parseClangErrors } from './clangDiagnostics.js';
import {
  type ClangLanguage,
  type ClangWorkerEvent,
  type ClangWorkerRequest,
  KILLED_EXIT_CODE,
  PROGRAM_STOPPED_NOTICE,
  parseClangWorkerEvent,
  SDK_CORRUPTED_NOTICE,
} from './clangWorkerProtocol.js';
import { ClangFetchError, ClangInitializationStoppedError, WasmerSdkCorruptedError } from './errors.js';
import type { ClangExecutor } from './LazyClangExecutor.js';
import type {
  ExecutionCallbacks,
  ExecutionOptions,
  ExecutionResult,
  ExecutorConfig,
  InitializationProgress,
  InteractiveStdin,
  ParsedError,
} from '../interfaces/ILanguageExecutor.js';

/** Worker の口 (テストで差し替える)。`Worker` はこの形を満たす */
export interface ClangWorkerPort {
  postMessage(message: ClangWorkerRequest): void;
  terminate(): void;
  addEventListener(type: 'message' | 'error' | 'messageerror', listener: (event: Event) => void): void;
}

/** clang の bundle の持ち越し先 (Worker を作り直しても取り直さない。C と C++ で共有する) */
export interface ClangBundleStore {
  get(): Uint8Array | null;
  set(bytes: Uint8Array): void;
}

let sharedClangBundle: Uint8Array | null = null;
const sharedClangBundleStore: ClangBundleStore = {
  get: () => sharedClangBundle,
  set: (bytes) => {
    sharedClangBundle = bytes;
  },
};

/** 本物の Worker を起こす (Vite は `new Worker(new URL(...), { type: 'module' })` の形を見て Worker のチャンクを作る) */
function createClangWorker(): ClangWorkerPort {
  return new Worker(new URL('./clangWorker.ts', import.meta.url), { type: 'module', name: 'typedcode-clang' });
}

/**
 * dev 限定のトレース (#711 の E2E)。E2E が `window.__tcClangTrace = { workers: [], runs: [] }` を置いたときだけ、
 * Worker の生死と run ごとの進み具合・stdout・結果を書く。Worker の中は page から見えないので、止めた run で
 * 利用者のプログラムが動き始めていないこと、停止で Worker が terminate されたことをここで読む。
 * 本番ビルドでは `import.meta.env.DEV` のガードごと除去される
 */
export interface ClangTraceWorker {
  id: number;
  language: ClangLanguage;
  state: 'initializing' | 'ready' | 'failed' | 'terminated';
}

export interface ClangTraceRun {
  id: number;
  language: ClangLanguage;
  /** run を送った Worker の id (作り直しの初期化が終わる前に止めた run は null) */
  workerId: number | null;
  progress: string[];
  stdout: string;
  /** Worker が利用者のプログラムを起動した (`onProgramStart`) */
  programStarted: boolean;
  result: { outcome: string; exitCode: number } | { error: string } | null;
}

export interface ClangTrace {
  workers: ClangTraceWorker[];
  runs: ClangTraceRun[];
}

function devTrace(): ClangTrace | null {
  if (!import.meta.env.DEV) return null;
  const trace = (globalThis as { __tcClangTrace?: unknown }).__tcClangTrace as Partial<ClangTrace> | undefined;
  return trace && Array.isArray(trace.workers) && Array.isArray(trace.runs) ? (trace as ClangTrace) : null;
}

interface PendingInit {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  onProgress?: (progress: InitializationProgress) => void;
}

/** 起こした Worker 1 本 */
interface WorkerSlot {
  id: number;
  port: ClangWorkerPort;
  ready: boolean;
  /** 初期化の待ち (初期化中だけ) */
  init: PendingInit | null;
  trace: ClangTraceWorker | null;
}

/** 走っている run 1 回 */
interface PendingRun {
  id: number;
  callbacks: ExecutionCallbacks;
  programStarted: boolean;
  /** 結果を確定する (2 回目以降は無視) */
  finish: (result: ExecutionResult) => void;
  fail: (error: Error) => void;
  trace: ClangTraceRun | null;
}

/** Worker の初期化の失敗を、Worker の中と同じ型のエラーに戻す (呼び出し側が `instanceof` で見分ける) */
function initErrorOf(event: Extract<ClangWorkerEvent, { type: 'init-error' }>): Error {
  if (event.sdkCorrupted) return new WasmerSdkCorruptedError(event.message);
  if (event.fetchFailure) return new ClangFetchError(event.fetchFailure, event.message);
  return new Error(event.message);
}

function workerFailureMessage(event: Event): string {
  // ErrorEvent はスクリプトの例外の文言を持つ (読み込みの失敗では空)。node のテストには ErrorEvent が無いので形で見る
  const message = (event as { message?: unknown }).message;
  const detail = typeof message === 'string' && message ? `: ${message}` : '';
  return `The C/C++ runtime worker failed${detail}`;
}

export class ClangWorkerExecutor implements ClangExecutor {
  private slot: WorkerSlot | null = null;
  private active: PendingRun | null = null;
  private workerSeq = 0;
  private runSeq = 0;
  /** 一度は初期化に成功した (以後の Worker の作り直しは run が行う) */
  private initializedOnce = false;
  /** Worker の中の executor が runtime の作り直しの印を立てた (最後の結果で受け取る) */
  private workerReportedCorruption = false;

  /**
   * @param config 表示用の設定 (`C_EXECUTOR_CONFIG` / `CPP_EXECUTOR_CONFIG`)
   * @param language Worker に作らせる executor
   * @param createWorker Worker を起こす (テストで差し替える)
   * @param bundleStore clang の bundle の持ち越し先 (テストで差し替える)
   */
  constructor(
    readonly config: ExecutorConfig,
    private readonly language: ClangLanguage,
    private readonly createWorker: () => ClangWorkerPort = createClangWorker,
    private readonly bundleStore: ClangBundleStore = sharedClangBundleStore
  ) {}

  /** 一度初期化した後は true のまま (停止で捨てた Worker の作り直しは run の中で行う)。`resetRuntime` で false に戻る */
  get isInitialized(): boolean {
    return this.initializedOnce;
  }

  get isInitializing(): boolean {
    return Boolean(this.slot?.init);
  }

  initialize(onProgress?: (progress: InitializationProgress) => void): Promise<void> {
    const slot = this.slot;
    if (slot?.ready) return Promise.resolve();
    if (slot?.init) return slot.init.promise;
    return this.spawn(onProgress).promise;
  }

  run(code: string, callbacks: ExecutionCallbacks, options: ExecutionOptions = {}): Promise<ExecutionResult> {
    if (!this.initializedOnce) return Promise.reject(new Error('Executor not initialized. Call initialize() first.'));
    // 前の run が残っていれば、停止ボタンと同じく止めてから始める (controller は止めてから次の run を始める)
    if (this.active) this.stopActiveRun();

    return new Promise<ExecutionResult>((resolve, reject) => {
      let settled = false;
      const trace = this.traceRun();
      const run: PendingRun = {
        id: ++this.runSeq,
        callbacks,
        programStarted: false,
        finish: (result) => {
          if (settled) return;
          settled = true;
          if (trace)
            trace.result = {
              outcome: result.outcome ?? (result.success ? 'success' : 'failure'),
              exitCode: result.exitCode,
            };
          resolve(result);
        },
        fail: (error) => {
          if (settled) return;
          settled = true;
          if (trace) trace.result = { error: String(error) };
          reject(error);
        },
        trace,
      };
      if (trace) trace.id = run.id;
      this.active = run;
      void this.dispatch(run, code, options);
    });
  }

  /** run を今の Worker に送る。Worker が無ければ (停止の後) 作り直して初期化してから送る */
  private async dispatch(run: PendingRun, code: string, options: ExecutionOptions): Promise<void> {
    if (!this.slot?.ready) {
      try {
        if (this.slot?.init) {
          await this.slot.init.promise;
        } else {
          run.callbacks.onProgress?.('Resetting runtime due to previous error...');
          // 文言が変わったときだけ渡す (取得の量の更新ごとにターミナルへ書かない。#1069)
          let lastMessage: string | null = null;
          await this.spawn((progress) => {
            if (this.active !== run || progress.message === lastMessage) return;
            lastMessage = progress.message;
            run.callbacks.onProgress?.(progress.message);
          }).promise;
        }
      } catch (error) {
        // 停止された (結果は abort が確定済み)
        if (this.active !== run) return;
        this.active = null;
        if (error instanceof WasmerSdkCorruptedError) {
          run.callbacks.onStderr(SDK_CORRUPTED_NOTICE);
          run.finish({ success: false, exitCode: 1, stdout: '', stderr: error.message, error: error.message });
        } else {
          run.fail(error instanceof Error ? error : new Error(String(error)));
        }
        return;
      }
    }
    const slot = this.slot;
    if (this.active !== run) return;
    if (!slot?.ready) {
      // 初期化の直後に Worker を失った (ここには来ないはず。run を待たせたままにしない)
      this.active = null;
      run.fail(new Error('The C/C++ runtime worker is not ready.'));
      return;
    }
    if (run.trace) run.trace.workerId = slot.id;
    slot.port.postMessage({ type: 'run', runId: run.id, code, options });
  }

  /** Worker を起こして初期化を始める。返す待ちは、初期化の成功・失敗・停止で終わる */
  private spawn(onProgress?: (progress: InitializationProgress) => void): PendingInit {
    const port = this.createWorker();
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const init: PendingInit = { promise, resolve, reject, onProgress };
    const slot: WorkerSlot = { id: ++this.workerSeq, port, ready: false, init, trace: null };
    const trace = devTrace();
    if (trace) {
      slot.trace = { id: slot.id, language: this.language, state: 'initializing' };
      trace.workers.push(slot.trace);
    }
    this.slot = slot;
    // 生成と同じ同期区間で聞き始める (スクリプトの読み込みの失敗の error を取り逃がさない)
    port.addEventListener('message', (event) => this.onMessage(slot, (event as MessageEvent).data));
    port.addEventListener('error', (event) => this.onWorkerFailure(slot, workerFailureMessage(event)));
    port.addEventListener('messageerror', () =>
      this.onWorkerFailure(slot, 'The C/C++ runtime worker sent a message that could not be read')
    );
    const clangBundle = this.bundleStore.get();
    port.postMessage(
      clangBundle ? { type: 'init', language: this.language, clangBundle } : { type: 'init', language: this.language }
    );
    return init;
  }

  private onMessage(slot: WorkerSlot, data: unknown): void {
    // 捨てた Worker の遅れたメッセージ
    if (slot !== this.slot) return;
    const event = parseClangWorkerEvent(data);
    if (!event) return;
    switch (event.type) {
      case 'init-progress':
        slot.init?.onProgress?.(event.progress);
        return;
      case 'init-done': {
        const init = slot.init;
        if (!init) return;
        if (event.clangBundle) this.bundleStore.set(event.clangBundle);
        slot.init = null;
        slot.ready = true;
        if (slot.trace) slot.trace.state = 'ready';
        this.initializedOnce = true;
        this.workerReportedCorruption = false;
        init.resolve();
        return;
      }
      case 'init-error':
        this.discard(slot, initErrorOf(event));
        return;
      default:
        break;
    }

    const run = this.active;
    // 古い run (停止した run・終わった run) の遅れたメッセージ
    if (!run || event.runId !== run.id) return;
    switch (event.type) {
      case 'stdout':
        if (run.trace) run.trace.stdout += event.text;
        run.callbacks.onStdout(event.text);
        return;
      case 'stderr':
        run.callbacks.onStderr(event.text);
        return;
      case 'progress':
        run.trace?.progress.push(event.message);
        run.callbacks.onProgress?.(event.message);
        return;
      case 'stdin-ready':
        run.callbacks.onStdinReady?.(this.stdinFor(slot, run));
        return;
      case 'program-start':
        run.programStarted = true;
        if (run.trace) run.trace.programStarted = true;
        run.callbacks.onProgramStart?.();
        return;
      case 'result':
        this.active = null;
        this.workerReportedCorruption = event.runtimeCorrupted;
        run.finish(event.result);
        return;
      case 'run-error':
        this.active = null;
        run.fail(new Error(event.message));
        return;
    }
  }

  /**
   * Worker の `error` / `messageerror`。初期化中 (スクリプトの読み込みの失敗・CSP で塞がれた・起動の例外) なら、その
   * Worker を捨てて初期化を失敗させる (次の initialize が作り直す)。初期化の後の捕まらない例外は記録だけにする
   * (Worker の中の SDK が投げても run は続きうる。止まった run は停止ボタンが Worker ごと止める)
   */
  private onWorkerFailure(slot: WorkerSlot, message: string): void {
    if (slot !== this.slot) return;
    console.error('[ClangWorkerExecutor]', message);
    if (slot.init) this.discard(slot, new Error(message));
  }

  /** 対話の stdin (#707)。行と EOF を、その run の Worker へ順に送る。close の後・run の後は送らない */
  private stdinFor(slot: WorkerSlot, run: PendingRun): InteractiveStdin {
    let closed = false;
    const live = (): boolean => this.active === run && this.slot === slot;
    return {
      writeLine: (line) => {
        if (closed || !live()) return;
        slot.port.postMessage({ type: 'stdin-line', runId: run.id, line });
      },
      close: () => {
        if (closed) return;
        closed = true;
        if (live()) slot.port.postMessage({ type: 'stdin-close', runId: run.id });
      },
    };
  }

  /**
   * Worker を terminate して手放す。中の Wasmer の worker pool と wasm も止まる。
   * 初期化中なら、その待ちを `initError` (既定は停止) で reject する
   */
  private discard(slot: WorkerSlot, initError?: Error): void {
    if (this.slot === slot) this.slot = null;
    slot.ready = false;
    slot.port.terminate();
    if (slot.trace) slot.trace.state = initError ? 'failed' : 'terminated';
    const init = slot.init;
    slot.init = null;
    init?.reject(initError ?? new ClangInitializationStoppedError());
  }

  /** 今の run を止める: Worker ごと terminate し、run を aborted で確定する */
  private stopActiveRun(): void {
    const run = this.active;
    if (!run) return;
    this.active = null;
    if (this.slot) this.discard(this.slot);
    if (run.programStarted) run.callbacks.onStderr(PROGRAM_STOPPED_NOTICE);
    run.finish({
      success: false,
      exitCode: run.programStarted ? KILLED_EXIT_CODE : 1,
      stdout: '',
      stderr: '',
      outcome: 'aborted',
    });
  }

  abort(): void {
    if (this.active) {
      this.stopActiveRun();
      return;
    }
    // run は無く初期化 (Worker の起動・clang の取得) だけが進んでいる
    const slot = this.slot;
    if (slot?.init) this.discard(slot);
  }

  parseErrors(stderr: string): ParsedError[] {
    return parseClangErrors(stderr);
  }

  /** 停止で Worker を捨てた後 (次の run が作り直す)、または Worker の中の executor が作り直しの印を立てた */
  isRuntimeCorrupted(): boolean {
    return (this.initializedOnce && !this.slot?.ready) || this.workerReportedCorruption;
  }

  /** Worker を捨てて初期化前に戻す (次の実行は initialize からやり直す)。取得済みの clang の bundle は持ち越す */
  async resetRuntime(): Promise<void> {
    this.release();
  }

  dispose(): void {
    this.release();
  }

  private release(): void {
    this.stopActiveRun();
    if (this.slot) this.discard(this.slot);
    this.initializedOnce = false;
    this.workerReportedCorruption = false;
  }

  private traceRun(): ClangTraceRun | null {
    const trace = devTrace();
    if (!trace) return null;
    const record: ClangTraceRun = {
      id: 0,
      language: this.language,
      workerId: null,
      progress: [],
      stdout: '',
      programStarted: false,
      result: null,
    };
    trace.runs.push(record);
    return record;
  }
}
