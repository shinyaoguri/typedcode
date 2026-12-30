/**
 * C / C++ の実行系の専用 Worker (#711) とメイン側の代理 (`ClangWorkerExecutor`) の間のメッセージ。
 *
 * Wasmer の `Process.kill()` は走っている wasm を止めないので、停止は Worker ごとの `terminate()` で行う。
 * Worker 1 本が 1 つの executor (C か C++) を持ち、run は番号 (`runId`) で区別する。代理は今の Worker の
 * 今の run の番号のメッセージだけを扱い、古い run・古い Worker からの遅れたメッセージは捨てる。
 *
 * Worker はこのアプリ自身のスクリプト (同じ origin) で、利用者のコードは Worker の中の Wasmer の sandbox の
 * さらに内側で動く。メッセージは Wasmer の SDK を経た出力なので、形 (type と番号) だけを確かめる。
 * このモジュールは型と純粋関数だけを持ち、`@wasmer/sdk` も `CExecutor` も import しない (#617)
 */

import { INPUT_FILE_ISSUE_CODES, OUTPUT_FILE_ISSUE_CODES } from '../files/executionFiles.js';
import { PROGRAM_SOURCE_ISSUE_CODES } from '../files/programSources.js';
import type { ExecutionOptions, ExecutionResult, InitializationProgress } from '../interfaces/ILanguageExecutor.js';
import { CLANG_FETCH_FAILURE_KINDS, type ClangFetchFailure } from './errors.js';

/** Worker が受け持つ言語 */
export type ClangLanguage = 'c' | 'cpp';

/**
 * 実行中の利用者のプログラムを止めたときに stderr へ出す通知 (CExecutor と代理で同じ文字列)。
 * controller は停止した run の出力を捨てるので、ターミナルからの停止では表示されない
 */
export const PROGRAM_STOPPED_NOTICE =
  '\n[System] Program stopped.\n' + '[System] Runtime will be automatically reset on next execution.\n';

/** Wasmer の SDK が壊れて作り直せないときに stderr へ出す通知 (CExecutor と代理で同じ文字列) */
export const SDK_CORRUPTED_NOTICE =
  '\n[System] The WebAssembly runtime is corrupted and cannot be recovered.\n' +
  '[System] Please reload the page to continue using the C/C++ compiler.\n';

/** 停止した利用者のプログラムの終了コード (SIGKILL 相当。kill された Wasmer のプロセスと同じ値) */
export const KILLED_EXIT_CODE = 137;

/** メイン → Worker */
export type ClangWorkerRequest =
  | {
      type: 'init';
      language: ClangLanguage;
      /** 前の Worker が取得した clang の bundle (あれば Worker は取得しない) */
      clangBundle?: Uint8Array;
    }
  | { type: 'run'; runId: number; code: string; options: ExecutionOptions }
  | { type: 'stdin-line'; runId: number; line: string }
  | { type: 'stdin-close'; runId: number };

/** Worker → メイン */
export type ClangWorkerEvent =
  | { type: 'init-progress'; progress: InitializationProgress }
  | {
      type: 'init-done';
      /** この Worker が取得した clang の bundle (メイン側で持ち越す)。受け取って使った場合は無い */
      clangBundle?: Uint8Array;
    }
  | {
      type: 'init-error';
      message: string;
      /** Wasmer の SDK が壊れていて、ページの再読み込みが要る (`WasmerSdkCorruptedError`) */
      sdkCorrupted: boolean;
      /** clang の bundle を取れなかった (`ClangFetchError`。#1069)。メイン側は同じ型で投げ直す */
      fetchFailure?: ClangFetchFailure;
    }
  | { type: 'stdout'; runId: number; text: string }
  | { type: 'stderr'; runId: number; text: string }
  | { type: 'progress'; runId: number; message: string }
  | { type: 'stdin-ready'; runId: number }
  | { type: 'program-start'; runId: number }
  | {
      type: 'result';
      runId: number;
      result: ExecutionResult;
      /** Worker の中の executor が runtime を作り直す印を立てたか (次の run が作り直す) */
      runtimeCorrupted: boolean;
    }
  /** run が例外で終わった (executor の run が投げた) */
  | { type: 'run-error'; runId: number; message: string };

const RUN_EVENT_TYPES = new Set([
  'stdout',
  'stderr',
  'progress',
  'stdin-ready',
  'program-start',
  'result',
  'run-error',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** プログラムの引数 (#712) の形。省略か、文字列だけの配列 */
function isValidArgs(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every((arg) => typeof arg === 'string'));
}

/** 入力ファイル・生成物 (#992) の形。省略か、パスとバイト列の配列 (パスの中身は executor の検査が見る) */
function isValidFiles(value: unknown): boolean {
  return value === undefined || isFiles(value);
}

function isFiles(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every((file) => isRecord(file) && typeof file.path === 'string' && file.bytes instanceof Uint8Array)
  );
}

/**
 * 複数のソース (#713) の形。省略か、文字列の `entryPath` と、文字列の `path` / `code` の組の配列の `files`
 * (名前の中身は executor の検査 `checkProgramSources` が見る)
 */
function isValidProgram(value: unknown): boolean {
  return (
    value === undefined ||
    (isRecord(value) &&
      typeof value.entryPath === 'string' &&
      Array.isArray(value.files) &&
      value.files.every((file) => isRecord(file) && typeof file.path === 'string' && typeof file.code === 'string'))
  );
}

/** コンパイルだけの指定 (#1619) の形。省略か、文字列の引数とファイルの組 */
function isValidBuild(value: unknown): boolean {
  return (
    value === undefined ||
    (isRecord(value) && Array.isArray(value.args) && isValidArgs(value.args) && isFiles(value.files))
  );
}

/** 動かす実行ファイル (#1619) の形。省略か、名前・バイト列・見せるソースの組 */
function isValidBinary(value: unknown): boolean {
  return (
    value === undefined ||
    (isRecord(value) && typeof value.name === 'string' && value.bytes instanceof Uint8Array && isFiles(value.sources))
  );
}

/** コンパイルでできたファイル (#1619) の形。省略か、パス・バイト列・実行ファイルかどうかの組の配列 */
function isValidBuiltFiles(value: unknown): boolean {
  return (
    value === undefined ||
    (isFiles(value) && (value as Record<string, unknown>[]).every((file) => typeof file.executable === 'boolean'))
  );
}

/** ファイルを断った・回収できなかった理由 (#992) の形。省略か、知っているコードの配列 */
function isValidIssues(value: unknown, codes: readonly string[]): boolean {
  return (
    value === undefined ||
    (Array.isArray(value) &&
      value.every(
        (issue) =>
          isRecord(issue) &&
          codes.includes(issue.code as string) &&
          (issue.path === undefined || typeof issue.path === 'string')
      ))
  );
}

function isByteCount(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** 取得の進み具合 (#1069) の形。省略か、受け取った量と総量 (不明なら null) */
function isValidDownload(value: unknown): boolean {
  return (
    value === undefined ||
    (isRecord(value) &&
      isByteCount(value.receivedBytes) &&
      (value.totalBytes === null || (isByteCount(value.totalBytes) && (value.totalBytes as number) > 0)))
  );
}

/** 取得の失敗 (#1069) の形。省略か、知っている種類と、HTTP の状態コード (`http` のときだけ) */
function isValidFetchFailure(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value) || !CLANG_FETCH_FAILURE_KINDS.includes(value.kind as ClangFetchFailure['kind'])) return false;
  if (value.kind !== 'http') return value.status === undefined;
  return Number.isInteger(value.status) && (value.status as number) >= 100 && (value.status as number) <= 599;
}

/** Worker からのメッセージの形を確かめる。知らない形は null (代理は捨てる) */
export function parseClangWorkerEvent(data: unknown): ClangWorkerEvent | null {
  if (!isRecord(data) || typeof data.type !== 'string') return null;
  switch (data.type) {
    case 'init-progress':
      return isRecord(data.progress) &&
        typeof data.progress.message === 'string' &&
        isValidDownload(data.progress.download)
        ? (data as ClangWorkerEvent)
        : null;
    case 'init-done':
      return data.clangBundle === undefined || data.clangBundle instanceof Uint8Array
        ? (data as ClangWorkerEvent)
        : null;
    case 'init-error':
      return typeof data.message === 'string' &&
        typeof data.sdkCorrupted === 'boolean' &&
        isValidFetchFailure(data.fetchFailure)
        ? (data as ClangWorkerEvent)
        : null;
    default:
      break;
  }
  if (!RUN_EVENT_TYPES.has(data.type) || !Number.isInteger(data.runId)) return null;
  switch (data.type) {
    case 'stdout':
    case 'stderr':
      return typeof data.text === 'string' ? (data as ClangWorkerEvent) : null;
    case 'progress':
    case 'run-error':
      return typeof data.message === 'string' ? (data as ClangWorkerEvent) : null;
    case 'result':
      return isRecord(data.result) &&
        typeof data.runtimeCorrupted === 'boolean' &&
        isValidFiles(data.result.outputFiles) &&
        isValidIssues(data.result.inputIssues, INPUT_FILE_ISSUE_CODES) &&
        isValidIssues(data.result.outputIssues, OUTPUT_FILE_ISSUE_CODES) &&
        isValidArgs(data.result.removedInputs) &&
        isValidIssues(data.result.programIssues, PROGRAM_SOURCE_ISSUE_CODES) &&
        isValidBuiltFiles(data.result.builtFiles)
        ? (data as ClangWorkerEvent)
        : null;
    default:
      return data as ClangWorkerEvent;
  }
}

/** メインからのメッセージの形を確かめる (Worker の側)。知らない形は null */
export function parseClangWorkerRequest(data: unknown): ClangWorkerRequest | null {
  if (!isRecord(data) || typeof data.type !== 'string') return null;
  switch (data.type) {
    case 'init':
      return (data.language === 'c' || data.language === 'cpp') &&
        (data.clangBundle === undefined || data.clangBundle instanceof Uint8Array)
        ? (data as ClangWorkerRequest)
        : null;
    case 'run':
      return Number.isInteger(data.runId) &&
        typeof data.code === 'string' &&
        isRecord(data.options) &&
        isValidArgs(data.options.args) &&
        isValidFiles(data.options.inputFiles) &&
        isValidProgram(data.options.program) &&
        isValidBuild(data.options.build) &&
        isValidBinary(data.options.binary)
        ? (data as ClangWorkerRequest)
        : null;
    case 'stdin-line':
      return Number.isInteger(data.runId) && typeof data.line === 'string' ? (data as ClangWorkerRequest) : null;
    case 'stdin-close':
      return Number.isInteger(data.runId) ? (data as ClangWorkerRequest) : null;
    default:
      return null;
  }
}
