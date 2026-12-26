/**
 * 作問画面の「検証」の進行 (#799 / #1350 / #1444)。対象の問題・中止・実行の入口・ターミナルの実行との排他を持つ。
 *
 * 画面の部品は `VerificationHost` で受け取り、DOM と Monaco に触れない (`AuthorPage` は呼び出しと表示の配線だけを持つ)。
 * 規則は次のとおり。
 *
 * - executor を対話の実行と共有するので、ターミナルの実行中は始めない (`terminal-busy`)。検証中は「実行」を止め、
 *   どの終わり方 (完了・中止・例外・フォルダの切り替え) でも、終わったら使える状態に戻す
 * - 検証中に別のフォルダを開いたら (`reset`) 中止し、前のフォルダの結果はパネルに出さない。まだ準備中 (教材の読み取りと
 *   実行系の読み込み) なら、その終わりを待たずに排他を外し、新しいフォルダの検証をすぐ始められるようにする (#1382)
 * - すべての問題を続けて確かめる (`verifyAll`。#1444) 間は、排他を外さない。確かめられない問題は理由を記録に残して次へ進み、
 *   止めたら残りの問題を始めない。実行系を読み込めなければ、どの問題も同じなのでそこで終わる
 * - 結果は記録 (`CheckRecorder`) に入れる。パネルに出すのは、選んでいる問題 (`target`) の分だけ
 * - 結果は画面の状態だけで、proof にも教材フォルダにも IndexedDB にも記録しない
 */

import type { NonInteractiveRunner } from '@typedcode/code-runtime/non-interactive';
import { describeVerificationBlock } from '../ui/messages.js';
import type { VerificationPanel } from '../ui/VerificationPanel.js';
import type { AuthorWorkspace } from '../workspace/authorWorkspace.js';
import { workspaceBasename } from '../workspace/paths.js';
import { collectVerificationTargets, type VerificationBlockReason } from './collectTargets.js';
import { createVerificationTable, ExecutionLock, runVerificationTable } from './verificationTable.js';
import type { CheckRecorder, ProblemCheck } from './workspaceChecks.js';

/** 問題によらず始められない理由 */
export type RunBlockReason = 'terminal-busy' | 'runtime-load-failed';

/** 進み。1 問だけの検証でも、すべての検証でも同じ形で知らせる */
export interface RunProgress {
  /** `idle` = 始める前、`blocked` = 始められなかった (理由は `reason`) */
  readonly state: 'idle' | 'running' | 'done' | 'aborted' | 'blocked';
  /** 終わった問題の数 (確かめられなかった問題を含む) */
  readonly done: number;
  readonly total: number;
  readonly reason: RunBlockReason | null;
}

export const IDLE_PROGRESS: RunProgress = { state: 'idle', done: 0, total: 0, reason: null };

/** 検証が画面に求めるもの */
export interface VerificationHost {
  readonly panel: Pick<
    VerificationPanel,
    'showEmpty' | 'showReady' | 'showBlocked' | 'showTable' | 'setBusy' | 'selectCell'
  >;
  /** 今開いている教材フォルダ。開き直すと別のインスタンスになる (前のフォルダの結果を捨てる判定に使う) */
  workspace(): Pick<
    AuthorWorkspace,
    'index' | 'problem' | 'definitionText' | 'readCurrentText' | 'readCurrentBytes'
  > | null;
  /** 今開いている教材フォルダの確認の記録 (#1444) */
  checks(): (CheckRecorder & { check(problemPath: string): ProblemCheck | undefined }) | null;
  /** 進みが変わった */
  onProgress(progress: RunProgress): void;
  /** 下のパネルを検証にする */
  revealPanel(): void;
  /** ターミナルでプログラムが動いているか */
  terminalRunning(): boolean;
  /** ターミナルの「実行」を押せるかを変える */
  setRunEnabled(enabled: boolean): void;
}

/** `shown` の値: 記録によらない理由 (始められなかった) を出している */
const TRANSIENT = 'transient';

export class VerificationRun {
  /** executor を共有するターミナルの実行との排他 */
  private readonly lock = new ExecutionLock();
  /** パネルに出している問題 (「検証を開始」の対象) の問題定義のパス */
  private target: string | null = null;
  /** パネルに出している記録の見分け。`syncPanel` が同じものを描き直さない・始められなかった理由を消さないため */
  private shown: string | null = null;
  /** 走っている問題 (続けて確かめる間は順に変わる) */
  private runningPath: string | null = null;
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
   * パネルに出している問題の解答例をケースで走らせる。内容は開いている文書の今のテキスト (未保存を含む)。
   * ターミナルの実行中は始めず、理由を出す
   */
  async start(): Promise<void> {
    if (this.target !== null) await this.run([this.target], 'one');
  }

  /** すべての問題を、索引の順に続けて確かめる (#1444)。下のパネルは出さない (選んでいる問題の結果は描き直す) */
  async verifyAll(): Promise<void> {
    await this.run(
      (this.host.workspace()?.index.problems ?? []).map(({ path }) => path),
      'all'
    );
  }

  /** 記録にある問題の結果をパネルに出す (#1444)。セルを渡せば、その違いまで出す */
  show(problemPath: string, cell?: { solutionIndex: number; caseIndex: number }): void {
    this.target = problemPath;
    this.shown = null;
    const check = this.host.checks()?.check(problemPath);
    if (check) this.render(check);
    if (cell) this.host.panel.selectCell(cell.solutionIndex, cell.caseIndex);
  }

  /** 記録が変わった (古くなった・足りないものが足された): パネルに出している問題の表示を合わせる */
  syncPanel(): void {
    const { target } = this;
    // 走っている間の表は、進行がじかに描く
    if (target === null || target === this.runningPath || this.shown === TRANSIENT) return;
    const check = this.host.checks()?.check(target);
    if (check) this.render(check);
  }

  private render(check: ProblemCheck): void {
    const { path, name, state, reason, stale, table } = check;
    const key = JSON.stringify([path, name, state, stale, reason]);
    if (key === this.shown) return;
    this.shown = key;
    const { panel } = this.host;
    if (table) {
      panel.showTable(name, table, stale);
    } else if (reason && reason.kind !== 'unsupported-language') {
      panel.showBlocked(path, name, reason.kind, describeVerificationBlock(reason));
    } else {
      panel.showReady(path, name);
    }
  }

  private async run(problemPaths: readonly string[], scope: 'one' | 'all'): Promise<void> {
    const workspace = this.host.workspace();
    if (!workspace || problemPaths.length === 0 || this.lock.verificationRunning) return;
    const total = problemPaths.length;
    if (!this.lock.beginVerification()) {
      if (scope === 'one') this.showRunBlocked(problemPaths[0]!, 'terminal-busy');
      this.host.onProgress({ state: 'blocked', done: 0, total, reason: 'terminal-busy' });
      return;
    }
    const controller = new AbortController();
    this.controller = controller;
    this.shown = null;
    this.updateRunAvailability();
    this.host.panel.setBusy(true);
    let done = 0;
    let reason: RunBlockReason | null = null;
    this.host.onProgress({ state: 'running', done, total, reason });
    try {
      for (const problemPath of problemPaths) {
        this.runningPath = problemPath;
        const result = await this.runProblem(workspace, problemPath, controller.signal);
        if (controller.signal.aborted || this.host.workspace() !== workspace) break;
        if (result === 'runtime-load-failed') {
          reason = result;
          this.showRunBlocked(problemPath, result);
          break;
        }
        done++;
        this.host.onProgress({ state: 'running', done, total, reason });
      }
    } finally {
      this.runningPath = null;
      if (this.controller === controller) this.controller = null;
      this.lock.endVerification();
      this.updateRunAvailability();
      this.host.panel.setBusy(false);
      // フォルダを開き直していたら、前のフォルダの進みは出さない (`reset` が戻してある)
      if (this.host.workspace() === workspace) {
        this.host.onProgress({
          state: reason !== null ? 'blocked' : done < total ? 'aborted' : 'done',
          done,
          total,
          reason,
        });
        this.syncPanel();
      }
    }
  }

  /** 問題 1 つを確かめ、記録に入れる。実行系を読み込めなければ、その理由だけを返す (記録には入れない) */
  private async runProblem(
    workspace: NonNullable<ReturnType<VerificationHost['workspace']>>,
    problemPath: string,
    signal: AbortSignal
  ): Promise<'runtime-load-failed' | null> {
    const checks = this.host.checks();
    const { panel } = this.host;
    const isShown = (): boolean => this.host.workspace() === workspace && this.target === problemPath;
    // 確かめた内容の控え。後で今の内容と比べて「古い」を決めるので、読んだものをそのまま残す
    const contents = new Map<string, string | Uint8Array | null>();
    const definition = workspace.definitionText(problemPath);
    if (definition !== undefined) contents.set(problemPath, definition);

    const block = (path: string, reason: VerificationBlockReason): null => {
      if (reason.kind === 'missing-file') contents.set(reason.path, null);
      if (this.host.workspace() === workspace) checks?.block(path, reason, contents);
      if (isShown()) {
        this.shown = null;
        panel.showBlocked(path, this.problemName(path), reason.kind, describeVerificationBlock(reason));
      }
      return null;
    };
    const problem = workspace.problem(problemPath);
    if (!problem) return block(problemPath, { kind: 'problem-invalid', path: problemPath });
    const targets = await untilAborted(
      collectVerificationTargets(problem, {
        readText: async (path) => {
          const text = await workspace.readCurrentText(path);
          contents.set(path, text);
          return text;
        },
        readBytes: async (path) => {
          const bytes = await workspace.readCurrentBytes(path);
          contents.set(path, bytes);
          return bytes;
        },
      }),
      signal
    );
    if (!targets || this.host.workspace() !== workspace) return null;
    if (!targets.ok) return block(problemPath, targets.reason);
    let run: NonInteractiveRunner | null;
    try {
      run = this.runner ?? (await untilAborted(realRunner(), signal));
    } catch (error) {
      console.error('[verification] runtime load failed:', error);
      return 'runtime-load-failed';
    }
    if (!run) return null;
    const table = await runVerificationTable(
      createVerificationTable(problem.path, targets.solutions, targets.cases),
      targets.solutions,
      targets.cases,
      {
        run,
        signal,
        ...(targets.inputFiles ? { inputFiles: targets.inputFiles } : {}),
        onChange: (next) => {
          if (this.host.workspace() !== workspace) return;
          if (next.state === 'running') checks?.progress(problem.path, next);
          if (isShown()) panel.showTable(this.problemName(problem.path), next, false);
        },
      }
    );
    if (this.host.workspace() === workspace) checks?.finish(problem.path, table, contents);
    return null;
  }

  private problemName(problemPath: string): string {
    const problem = this.host.workspace()?.problem(problemPath);
    return problem?.status === 'ok'
      ? (problem.definition.title ?? problem.definition.id)
      : workspaceBasename(problemPath);
  }

  /** 問題によらない理由をパネルに出す。内容の理由ではないので記録には入れず、次に選ぶか始めるまで出しておく */
  private showRunBlocked(problemPath: string, reason: RunBlockReason): void {
    if (this.target !== problemPath) return;
    this.shown = TRANSIENT;
    this.host.panel.showBlocked(
      problemPath,
      this.problemName(problemPath),
      reason,
      describeVerificationBlock({ kind: reason })
    );
  }

  /** 走っている検証を止める */
  abort(): void {
    this.controller?.abort();
  }

  /** フォルダを開き直したとき: 走っている検証を止め、パネルを空にする */
  reset(): void {
    this.abort();
    this.target = null;
    this.shown = null;
    this.host.panel.showEmpty();
    this.host.onProgress(IDLE_PROGRESS);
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
