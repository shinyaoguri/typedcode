/**
 * 作問画面の「検証」の進行 (#799 / #1350)。対象の問題・中止・実行の入口・ターミナルの実行との排他を持つ。
 *
 * 画面の部品は `VerificationHost` で受け取り、DOM と Monaco に触れない (`AuthorPage` は呼び出しと表示の配線だけを持つ)。
 * 規則は次のとおり。
 *
 * - executor を対話の実行と共有するので、ターミナルの実行中は始めない (`terminal-busy`)。検証中は「実行」を止め、
 *   どの終わり方 (完了・中止・例外・フォルダの切り替え) でも、終わったら使える状態に戻す
 * - 検証中に別のフォルダを開いたら (`reset`) 中止し、前のフォルダの結果はパネルに出さない。まだ準備中 (教材の読み取りと
 *   実行系の読み込み) なら、その終わりを待たずに排他を外し、新しいフォルダの検証をすぐ始められるようにする (#1382)
 * - 結果は画面の状態だけで、proof にも教材フォルダにも IndexedDB にも記録しない
 */

import type { NonInteractiveRunner } from '@typedcode/code-runtime/non-interactive';
import { describeVerificationBlock } from '../ui/messages.js';
import type { VerificationPanel } from '../ui/VerificationPanel.js';
import type { AuthorWorkspace } from '../workspace/authorWorkspace.js';
import { workspaceBasename } from '../workspace/paths.js';
import { collectVerificationTargets } from './collectTargets.js';
import { createVerificationTable, ExecutionLock, runVerificationTable } from './verificationTable.js';

/** 検証が画面に求めるもの */
export interface VerificationHost {
  readonly panel: Pick<VerificationPanel, 'showEmpty' | 'showBlocked' | 'showTable'>;
  /** 今開いている教材フォルダ。開き直すと別のインスタンスになる (前のフォルダの結果を捨てる判定に使う) */
  workspace(): Pick<AuthorWorkspace, 'problem' | 'readCurrentText' | 'readCurrentBytes'> | null;
  /** 下のパネルを検証にする */
  revealPanel(): void;
  /** ターミナルでプログラムが動いているか */
  terminalRunning(): boolean;
  /** ターミナルの「実行」を押せるかを変える */
  setRunEnabled(enabled: boolean): void;
}

export class VerificationRun {
  /** executor を共有するターミナルの実行との排他 */
  private readonly lock = new ExecutionLock();
  /** 検証の対象の問題定義のパス */
  private target: string | null = null;
  private controller: AbortController | null = null;
  /** 実行の入口の差し替え (dev フックの偽物)。null は実物 (`runNonInteractive`) */
  private runner: NonInteractiveRunner | null = null;
  /** 今のターミナルの実行の排他を外す関数 (実行していなければ null。#820) */
  private releaseTerminal: (() => void) | null = null;

  constructor(private readonly host: VerificationHost) {}

  /** 実行の入口を差し替える (null で実物に戻す) */
  setRunner(runner: NonInteractiveRunner | null): void {
    this.runner = runner;
  }

  /** エクスプローラーの「検証」: 下のパネルを検証にして、その問題で始める (検証中ならパネルを出すだけ) */
  async verify(problemPath: string): Promise<void> {
    this.host.revealPanel();
    if (this.lock.verificationRunning) return;
    this.target = problemPath;
    await this.start();
  }

  /**
   * 対象の問題の解答例をケースで走らせる。内容は開いている文書の今のテキスト (未保存を含む)。
   * ターミナルの実行中は始めず、理由を出す
   */
  async start(): Promise<void> {
    const { panel } = this.host;
    const workspace = this.host.workspace();
    const problemPath = this.target;
    if (!workspace || problemPath === null || this.lock.verificationRunning) return;
    const problem = workspace.problem(problemPath);
    const name =
      problem?.status === 'ok' ? (problem.definition.title ?? problem.definition.id) : workspaceBasename(problemPath);
    if (!problem) {
      panel.showBlocked(
        problemPath,
        name,
        'problem-invalid',
        describeVerificationBlock({ kind: 'problem-invalid', path: problemPath })
      );
      return;
    }
    if (!this.lock.beginVerification()) {
      panel.showBlocked(problem.path, name, 'terminal-busy', describeVerificationBlock({ kind: 'terminal-busy' }));
      return;
    }
    this.updateRunAvailability();
    const controller = new AbortController();
    this.controller = controller;
    try {
      const targets = await untilAborted(
        collectVerificationTargets(problem, {
          readText: (path) => workspace.readCurrentText(path),
          readBytes: (path) => workspace.readCurrentBytes(path),
        }),
        controller.signal
      );
      if (!targets || this.host.workspace() !== workspace) return;
      if (!targets.ok) {
        panel.showBlocked(problem.path, name, targets.reason.kind, describeVerificationBlock(targets.reason));
        return;
      }
      let run: NonInteractiveRunner | null;
      try {
        run = this.runner ?? (await untilAborted(realRunner(), controller.signal));
      } catch (error) {
        console.error('[verification] runtime load failed:', error);
        if (this.host.workspace() !== workspace) return;
        const reason = { kind: 'runtime-load-failed' } as const;
        panel.showBlocked(problem.path, name, reason.kind, describeVerificationBlock(reason));
        return;
      }
      if (!run) return;
      const table = createVerificationTable(problem.path, targets.solutions, targets.cases);
      await runVerificationTable(table, targets.solutions, targets.cases, {
        run,
        signal: controller.signal,
        ...(targets.inputFiles ? { inputFiles: targets.inputFiles } : {}),
        onChange: (next) => {
          if (this.host.workspace() === workspace) panel.showTable(name, next);
        },
      });
    } finally {
      if (this.controller === controller) this.controller = null;
      this.lock.endVerification();
      this.updateRunAvailability();
    }
  }

  /** 走っている検証を止める */
  abort(): void {
    this.controller?.abort();
  }

  /** フォルダを開き直したとき: 走っている検証を止め、パネルを空にする */
  reset(): void {
    this.abort();
    this.target = null;
    this.host.panel.showEmpty();
  }

  /**
   * ターミナルの実行を始める。検証中なら null。返した関数は排他を 1 回だけ外す: 停止した run の promise が後から
   * 戻って呼んでも、次の run の排他は外さない (#820)
   */
  beginTerminal(): (() => void) | null {
    if (!this.lock.beginTerminal()) return null;
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      this.lock.endTerminal();
      if (this.releaseTerminal === release) this.releaseTerminal = null;
    };
    this.releaseTerminal = release;
    return release;
  }

  /** ターミナルのプログラムが終わった (停止を含む): 今の実行の排他を外す */
  endTerminal(): void {
    this.releaseTerminal?.();
  }

  /** 検証の実行中はターミナルの「実行」を止める */
  private updateRunAvailability(): void {
    this.host.setRunEnabled(!this.lock.verificationRunning && !this.host.terminalRunning());
  }
}

/** 準備の結果を待つ。先に中止されたら null (残りの結果と失敗は捨てる) */
async function untilAborted<T>(preparation: Promise<T>, signal: AbortSignal): Promise<T | null> {
  let onAbort!: () => void;
  const aborted = new Promise<null>((resolve) => {
    onAbort = () => resolve(null);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([preparation, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** 実物の入口 (実行系は重いので初回の検証で dynamic import する) */
async function realRunner(): Promise<NonInteractiveRunner> {
  const { runNonInteractive } = await import('@typedcode/code-runtime/non-interactive');
  return (request, options) => runNonInteractive(request, options);
}
