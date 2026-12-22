/**
 * ユーザーの JS を opaque origin の sandbox iframe の中の Worker で実行する (#290 / ADR-0041)。
 *
 * 実行ごとに `<iframe sandbox="allow-scripts" hidden src=runner のページ>` を作り、終わったら iframe ごと
 * 除去する (= Worker の強制終了)。ユーザーコードの協力 (AbortSignal を見る等) を当てにしない。
 * runner のページは同じ origin の静的なページ (#897。`deliveryPaths.ts` の `runnerPageUrl('js')`) で、
 * sandbox により opaque origin になり、親の CSP ではなく自分の応答の CSP (`runnerDocument.ts`) を受ける。
 *
 * 結果 (outcome) の決まり方:
 * - `success` / `failure`: Worker 内の完了 (`done`)。完了の定義は Node と同じ (workerSource.ts)
 * - `aborted`: `abort()` (停止ボタン)
 * - `timeout`: `timeoutMs` を超えた (`timeLimit: false` では起きない。終わりの無い p5.js の描画 #1295)
 * - `error`: 出力予算の超過 / runner の準備応答が来ない / iframe を作れない / Worker が落ちた
 *
 * 親子通信は postMessage。受け取るのは `e.source === iframe.contentWindow` で、かつ
 * `parseSandboxMessage` の形の検査と runId の一致を通ったものだけ (#318)。runner は静的なページなので
 * runId を知らず、準備応答 (`ready`) だけは runId を持たない。runId は親が `run` で渡し、以後の出力はそれを持つ。
 * 終わった run のメッセージは listener ごと外して捨てる (停止後に出力が出ない)。
 *
 * DOM への依存は `SandboxHost` に閉じてあり、ユニットテストは偽の host を渡す。
 */

import type { CodeExecutionOutcome } from '@typedcode/shared';
import { runnerPageUrl } from '../../deliveryPaths.js';
import type { ExecutionFile } from '../files/executionFiles.js';
import { type ExecutionLimits, getExecutionLimits } from './limits.js';
import {
  parseSandboxMessage,
  type SandboxNotice,
  type SandboxRunRequest,
  type SandboxSaveImageRequest,
} from './protocol.js';
import { isSavableImage, type SavedImageResult } from './savedImage.js';

/** postMessage を受けられる相手 (iframe の contentWindow) */
export interface SandboxTarget {
  postMessage(message: unknown, targetOrigin: string): void;
}

/** 1 回の実行に使う iframe */
export interface SandboxFrame {
  readonly contentWindow: SandboxTarget | null;
  remove(): void;
}

/** 受け取ったメッセージのうち、検査に使う部分 */
export interface SandboxMessageEventLike {
  source: unknown;
  data: unknown;
}

/** SandboxRunner が使う環境 (ブラウザでは document / window) */
export interface SandboxHost {
  /** `url` (runner のページ) を読む iframe を作る */
  createFrame(url: string): SandboxFrame;
  addMessageListener(listener: (e: SandboxMessageEventLike) => void): void;
  removeMessageListener(listener: (e: SandboxMessageEventLike) => void): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SandboxCallbacks {
  onStdout: (text: string) => void;
  onStderr: (text: string) => void;
  /** p5.js の runner からの知らせ (#1297) */
  onNotice?: (notice: SandboxNotice) => void;
}

/** sandbox が返す結果の outcome (ADR-0021 の outcome そのもの) */
export type SandboxOutcome = CodeExecutionOutcome;

export interface SandboxResult {
  outcome: SandboxOutcome;
  /** success = 0 / failure = 1。それ以外 (Worker 外で決まった結果) は null */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** error のときの理由 (英語固定) */
  error?: string;
}

export interface SandboxRun {
  readonly result: Promise<SandboxResult>;
  /** 実行を止める (iframe を除去して `aborted` で確定する)。終わった run には何もしない */
  abort(): void;
  /**
   * 描いている canvas の PNG を runner に頼む (p5.js だけが答える。#1297)。reject しない。頼めるのは 1 つずつで、返事を待つ
   * 間にもう一度呼ぶと同じ結果を返す。期限までに返らなければ諦め、run は止めない
   */
  saveImage(): Promise<SavedImageResult>;
}

/**
 * iframe の sandbox 属性。`allow-same-origin` を足さない (足すと親の保存領域と DOM に届く)。
 * runner のページの中身 (`runnerDocument.ts`) を import しないので、Worker のソースの文字列は親のバンドルに入らない
 */
export const SANDBOX_IFRAME_TOKENS = 'allow-scripts';

/** 実行中の iframe に付ける印 (E2E が「片付いた」ことを確かめる) */
export const SANDBOX_FRAME_ATTRIBUTE = 'data-code-runner';

/** ブラウザの document / window を使う既定の host */
export const browserSandboxHost: SandboxHost = {
  createFrame(url: string): SandboxFrame {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', SANDBOX_IFRAME_TOKENS);
    iframe.setAttribute(SANDBOX_FRAME_ATTRIBUTE, '');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.tabIndex = -1;
    iframe.hidden = true;
    iframe.src = url;
    document.body.appendChild(iframe);
    return {
      get contentWindow() {
        return iframe.contentWindow;
      },
      remove: () => iframe.remove(),
    };
  },
  addMessageListener: (listener) => window.addEventListener('message', listener),
  removeMessageListener: (listener) => window.removeEventListener('message', listener),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
};

function defaultRunId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** 出力予算を超えたときに stderr に一度だけ出す通知 (英語固定。ターミナルの他の system 表示と同じ流儀) */
export function outputLimitNotice(budget: number): string {
  return `\n[System] Output limit exceeded (${budget} characters). Execution stopped.\n`;
}

export interface SandboxRunnerOptions {
  host?: SandboxHost;
  limits?: () => ExecutionLimits;
  createRunId?: () => string;
  /** runner のページの URL (既定はビルドが決めたもの) */
  pageUrl?: string;
  /** 実行時間の上限を掛けるか (既定は true) */
  timeLimit?: boolean;
}

export class SandboxRunner {
  private readonly host: SandboxHost;
  private readonly limits: () => ExecutionLimits;
  private readonly createRunId: () => string;
  private readonly pageUrl: string | undefined;
  private readonly timeLimit: boolean;

  constructor(options: SandboxRunnerOptions = {}) {
    this.host = options.host ?? browserSandboxHost;
    this.limits = options.limits ?? getExecutionLimits;
    this.createRunId = options.createRunId ?? defaultRunId;
    this.pageUrl = options.pageUrl;
    this.timeLimit = options.timeLimit ?? true;
  }

  /**
   * code を新しい sandbox で実行する。呼ぶたびに独立した iframe と Worker を作る。`files` は runner に一緒に渡す入力
   * ファイル (p5.js のスケッチだけが使う。#1296)
   */
  start(code: string, callbacks: SandboxCallbacks, files?: readonly ExecutionFile[]): SandboxRun {
    const host = this.host;
    const limits = this.limits();
    const runId = this.createRunId();

    let settled = false;
    let ready = false;
    let frame: SandboxFrame | null = null;
    let readyTimer: unknown = null;
    let timeoutTimer: unknown = null;
    let stdout = '';
    let stderr = '';
    let received = 0;
    let saveSeq = 0;
    let pendingSave: { id: number; result: Promise<SavedImageResult>; settle(r: SavedImageResult): void } | null = null;

    let resolveResult!: (r: SandboxResult) => void;
    const result = new Promise<SandboxResult>((resolve) => {
      resolveResult = resolve;
    });

    // 出力先 (ターミナル) の例外で実行の後始末を止めない
    const write = (stream: 'stdout' | 'stderr', text: string): void => {
      if (stream === 'stdout') stdout += text;
      else stderr += text;
      try {
        (stream === 'stdout' ? callbacks.onStdout : callbacks.onStderr)(text);
      } catch (error) {
        console.error('[SandboxRunner] output callback failed:', error);
      }
    };

    const finish = (outcome: SandboxOutcome, exitCode: number | null, error?: string): void => {
      if (settled) return;
      settled = true;
      host.removeMessageListener(onMessage);
      if (readyTimer !== null) host.clearTimeout(readyTimer);
      if (timeoutTimer !== null) host.clearTimeout(timeoutTimer);
      pendingSave?.settle({ ok: false, reason: 'ended' });
      try {
        frame?.remove();
      } catch (removeError) {
        console.error('[SandboxRunner] failed to remove the runner frame:', removeError);
      }
      frame = null;
      resolveResult({ outcome, exitCode, stdout, stderr, ...(error !== undefined ? { error } : {}) });
    };

    const fail = (message: string): void => {
      write('stderr', `[System] ${message}\n`);
      finish('error', null, message);
    };

    const deliver = (stream: 'stdout' | 'stderr', text: string): void => {
      const budget = limits.outputBudgetChars;
      const room = Math.max(0, budget - received);
      received += text.length;
      const part = text.length > room ? text.slice(0, room) : text;
      if (part.length > 0) write(stream, part);
      if (received > budget) {
        write('stderr', outputLimitNotice(budget));
        finish('error', null, 'Output limit exceeded');
      }
    };

    const saveImage = (): Promise<SavedImageResult> => {
      if (pendingSave) return pendingSave.result;
      if (settled) return Promise.resolve({ ok: false, reason: 'ended' });
      const target = frame?.contentWindow;
      if (!ready || !target) return Promise.resolve({ ok: false, reason: 'no-canvas' });
      const id = ++saveSeq;
      let resolveSave!: (r: SavedImageResult) => void;
      const saved = new Promise<SavedImageResult>((resolve) => {
        resolveSave = resolve;
      });
      const settle = (r: SavedImageResult): void => {
        pendingSave = null;
        host.clearTimeout(timer);
        resolveSave(r);
      };
      const timer = host.setTimeout(() => settle({ ok: false, reason: 'timeout' }), limits.imageTimeoutMs);
      pendingSave = { id, result: saved, settle };
      const request: SandboxSaveImageRequest = { type: 'save-image', saveId: id };
      target.postMessage(request, '*');
      return saved;
    };

    const onMessage = (e: SandboxMessageEventLike): void => {
      if (settled || !frame) return;
      const target = frame.contentWindow;
      if (!target || e.source !== target) return;
      const msg = parseSandboxMessage(e.data, runId);
      if (!msg) return;
      switch (msg.type) {
        case 'ready': {
          if (ready) return;
          ready = true;
          if (readyTimer !== null) host.clearTimeout(readyTimer);
          readyTimer = null;
          const request: SandboxRunRequest = {
            type: 'run',
            runId,
            code,
            outputBudgetChars: limits.outputBudgetChars,
            ...(files ? { files } : {}),
          };
          target.postMessage(request, '*');
          return;
        }
        case 'stdout':
        case 'stderr':
          if (ready) deliver(msg.type, msg.text);
          return;
        case 'done':
          if (ready) finish(msg.outcome, msg.exitCode);
          return;
        case 'fatal':
          fail(msg.message);
          return;
        case 'image':
          // 待っていない画像 (期限で諦めた後のもの・頼んでいないもの) は捨てる
          if (pendingSave?.id !== msg.saveId) return;
          pendingSave.settle(isSavableImage(msg) ? { ok: true, bytes: msg.bytes } : { ok: false, reason: 'invalid' });
          return;
        case 'image-failed':
          if (pendingSave?.id === msg.saveId) pendingSave.settle({ ok: false, reason: msg.reason });
          return;
        case 'notice':
          callbacks.onNotice?.(msg.notice);
          return;
      }
    };

    host.addMessageListener(onMessage);
    if (this.timeLimit) timeoutTimer = host.setTimeout(() => finish('timeout', null), limits.timeoutMs);
    readyTimer = host.setTimeout(() => {
      if (!ready) fail('The code runner did not start.');
    }, limits.readyTimeoutMs);
    try {
      frame = host.createFrame(this.pageUrl ?? runnerPageUrl('js'));
    } catch (error) {
      fail(`Failed to create the code runner: ${error instanceof Error ? error.message : String(error)}`);
    }

    return {
      result,
      abort: () => finish('aborted', null),
      saveImage,
    };
  }
}
