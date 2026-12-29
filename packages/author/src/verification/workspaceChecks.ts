/**
 * 開いている教材フォルダの、解答例の確認の記録と指摘 (#1444)。DOM に触れない。教材フォルダごとに 1 つ作る。
 *
 * - **記録**: 問題ごとに、最後に確かめた結果 (`VerificationTable`) と、そのとき読んだ内容を持つ。画面の状態だけで、教材フォルダ・
 *   IndexedDB・localStorage・proof のどこにも書かない (フォルダを開き直すと消える)
 * - **古い**: 確かめたときに読んだファイル (問題定義・解答例・ケース・教材) のどれかの今の内容 (未保存を含む) が違えば `stale`。
 *   元に戻せば `stale` でなくなる。結果 (表) は消さずに残す
 * - **確かめられない**: 足りないものは、確かめる前から索引とケースの中身で分かる (`verificationBlocker`)。実行しようとして
 *   分かった理由 (教材が規則に合わない・読めない) は記録に残し、内容が変わったら未確認に戻す
 * - **指摘**: 問題ごとの足りないもの (`problemFindings`) と、試験定義ごとの配布できない理由 (`buildExamBundleProblems`)
 *
 * フォルダのファイルは `CurrentContents` が 1 度だけ読む。試験定義ごとの変換は、打鍵のたびには回さず間を置く。
 */

import { type AuthorWorkspace, type IndexedProblem, problemName } from '../workspace/authorWorkspace.js';
import { buildExamBundleProblems } from '../workspace/examBundle.js';
import { casesPathOf, type VerificationBlockReason, verificationBlocker } from './collectTargets.js';
import { type ContentsWorkspace, CurrentContents } from './currentContents.js';
import { examFindings, type Finding, problemFindings, uniqueFindings } from './problemFindings.js';
import type { CellStatus, VerificationTable } from './verificationTable.js';

/**
 * 問題の確認の状態
 * - `unchecked`: まだ確かめていない
 * - `running`: 確かめている
 * - `match`: すべて一致した
 * - `mismatch`: 合わないケースがある (実行時エラー・時間切れを含む)
 * - `blocked`: 確かめられない (理由は `reason`)
 * - `aborted`: 途中で止めた (残りは実行していない)
 * - `stale`: 確かめた後に内容が変わった
 */
export type CheckState = 'unchecked' | 'running' | 'match' | 'mismatch' | 'blocked' | 'aborted' | 'stale';

/** 確かめられない理由。`unsupported-language` = 実行に対応しない言語の解答例がある (表は残る) */
export type CheckBlockReason = VerificationBlockReason | { readonly kind: 'unsupported-language' };

/** 問題 1 つの、今の確認の状態 */
export interface ProblemCheck {
  readonly path: string;
  readonly name: string;
  readonly state: CheckState;
  /** `blocked` のときだけ */
  readonly reason: CheckBlockReason | null;
  /** 最後の結果 (走っている間は途中の表)。確かめていなければ null */
  readonly table: VerificationTable | null;
  /** `table` が、今の内容と違う内容で確かめたものか */
  readonly stale: boolean;
  /** 足りないもの・読めないもの */
  readonly findings: readonly Finding[];
}

/** 確かめたときに読んだ内容。`null` はファイルが無かった */
export type CheckedContents = ReadonlyMap<string, string | Uint8Array | null>;

/** 全体のまとめ。一致・不一致はケースの件数、残りは問題の数 */
export interface CheckSummary {
  readonly matches: number;
  readonly failures: number;
  readonly unchecked: number;
  readonly stale: number;
  readonly blocked: number;
  readonly lastCheckedAt: Date | null;
}

/** 検証の進行 (`verificationRun.ts`) が結果を入れる口 */
export interface CheckRecorder {
  /** 確かめ始めた・セルが 1 つ終わった */
  progress(problemPath: string, table: VerificationTable): void;
  /** 終わった (止めた場合を含む) */
  finish(problemPath: string, table: VerificationTable, contents: CheckedContents): void;
  /** 走らせずに終わった */
  block(problemPath: string, reason: VerificationBlockReason, contents: CheckedContents): void;
}

export type ChecksWorkspace = ContentsWorkspace & Pick<AuthorWorkspace, 'index' | 'onChange'>;

interface CheckRecord {
  readonly table: VerificationTable | null;
  readonly reason: VerificationBlockReason | null;
  readonly contents: CheckedContents;
}

/** 試験定義ごとの変換を、文書の変更からどれだけ待って回すか */
const EXAM_FINDINGS_DELAY_MS = 300;

/** 「合わない」に数えるセル */
export function isFailure(status: CellStatus): boolean {
  return status === 'mismatch' || status === 'runtime-error' || status === 'timeout';
}

export function countCells(table: VerificationTable | null, matches: (status: CellStatus) => boolean): number {
  return (table?.cells ?? []).flat().filter((cell) => matches(cell.status)).length;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((byte, index) => byte === b[index]);
}

function sameCheck(a: ProblemCheck, b: ProblemCheck): boolean {
  return (
    a.path === b.path &&
    a.name === b.name &&
    a.state === b.state &&
    a.reason?.kind === b.reason?.kind &&
    a.table === b.table &&
    a.stale === b.stale &&
    a.findings === b.findings
  );
}

export class WorkspaceChecks implements CheckRecorder {
  private readonly contents: CurrentContents;
  private readonly records = new Map<string, CheckRecord>();
  private readonly running = new Map<string, VerificationTable>();
  /** 同じ定義・同じケースの判定をやり直さない (打鍵のたびに全問の YAML を読まないため) */
  private readonly judged = new Map<
    string,
    {
      problem: IndexedProblem;
      casesText: string | null | undefined;
      findings: Finding[];
      blocker: VerificationBlockReason | null;
    }
  >();
  private examIssues: Finding[] = [];
  private examGeneration = 0;
  private examTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCheckedAt: Date | null = null;
  private current: { checks: ProblemCheck[]; findings: Finding[] } = { checks: [], findings: [] };
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private disposed = false;

  constructor(
    private readonly workspace: ChecksWorkspace,
    private readonly now: () => Date = () => new Date()
  ) {
    this.contents = new CurrentContents(workspace);
    this.unsubscribe = workspace.onChange((change) => {
      if (change.kind === 'index') {
        // `.seb` は索引がフォルダから読み直しているので、控えも合わせる (同じ名前で置き換えたとき)
        for (const { path } of workspace.index.sebFiles) this.contents.forget(path);
        void this.sync();
        return;
      }
      // 動いた・消えたファイルの控えを捨てる (後で同じ名前のファイルができても、前の内容で比べない)。続けて索引が変わる
      if (change.kind === 'removed') {
        this.contents.forget(change.path);
        return;
      }
      if (change.kind === 'moved') {
        this.contents.forget(change.from);
        this.contents.forget(change.to);
        this.moveRecords(change.from, change.to);
        return;
      }
      this.contents.noteDocument(change.path);
      this.update();
      this.scheduleExams();
    });
  }

  dispose(): void {
    this.disposed = true;
    this.unsubscribe();
    this.listeners.clear();
    if (this.examTimer !== null) clearTimeout(this.examTimer);
  }

  /** 変わったら呼ぶ。返り値で外す */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 問題ごとの状態 (索引の順) */
  get checks(): readonly ProblemCheck[] {
    return this.current.checks;
  }

  check(problemPath: string): ProblemCheck | undefined {
    return this.current.checks.find(({ path }) => path === problemPath);
  }

  /** 指摘 (問題の順、その後に試験) */
  get findings(): readonly Finding[] {
    return this.current.findings;
  }

  /**
   * 試験定義 1 つの、採用した問題を配布できない理由 (`buildExamBundleProblems` の結果。定義は保存済み、ほかの
   * ファイルは未保存を含む今の内容で見る)。問題ごとの指摘と重なるものも含む。読めない試験定義では空
   */
  examFindings(examPath: string): readonly Finding[] {
    return this.examIssues.filter(({ source }) => source === examPath);
  }

  get summary(): CheckSummary {
    const settled = this.checks.filter(({ state }) => state === 'match' || state === 'mismatch');
    const cells = (matches: (status: CellStatus) => boolean): number =>
      settled.reduce((sum, { table }) => sum + countCells(table, matches), 0);
    const problems = (...states: CheckState[]): number =>
      this.checks.filter(({ state }) => states.includes(state)).length;
    return {
      matches: cells((status) => status === 'match'),
      failures: cells(isFailure),
      unchecked: problems('unchecked', 'running', 'aborted'),
      stale: problems('stale'),
      blocked: problems('blocked'),
      lastCheckedAt: this.lastCheckedAt,
    };
  }

  /** 索引に合わせる: まだ読んでいないケースを読み、指摘を作り直す */
  async sync(): Promise<void> {
    const paths = new Set(this.workspace.index.problems.map(({ path }) => path));
    for (const path of [...this.records.keys()]) if (!paths.has(path)) this.records.delete(path);
    for (const path of [...this.judged.keys()]) if (!paths.has(path)) this.judged.delete(path);
    this.update();
    for (const problem of this.workspace.index.problems) {
      const casesPath = casesPathOf(problem);
      if (casesPath !== null) await this.contents.load(casesPath);
      if (this.disposed) return;
    }
    this.update();
    await this.updateExams();
  }

  /** 利用者がフォルダを読み直した: 画面の外で変わった内容を拾う */
  async reload(): Promise<void> {
    await this.contents.reload();
    await this.sync();
  }

  progress(problemPath: string, table: VerificationTable): void {
    this.running.set(problemPath, table);
    this.update();
  }

  finish(problemPath: string, table: VerificationTable, contents: CheckedContents): void {
    if (table.state === 'done') this.lastCheckedAt = this.now();
    this.record(problemPath, { table, reason: null, contents });
  }

  block(problemPath: string, reason: VerificationBlockReason, contents: CheckedContents): void {
    this.record(problemPath, { table: null, reason, contents });
  }

  private record(problemPath: string, record: CheckRecord): void {
    for (const [path, content] of record.contents) {
      if (content !== null && path !== problemPath) this.contents.remember(path, content);
    }
    this.running.delete(problemPath);
    this.records.set(problemPath, record);
    this.update();
  }

  /** 確かめた結果を、新しいパスに付け替える (名前を変えただけで、確かめ直しにしない) */
  private moveRecords(from: string, to: string): void {
    for (const [problem, record] of [...this.records]) {
      const contents = new Map([...record.contents].map(([path, content]) => [path === from ? to : path, content]));
      if (problem === from) this.records.delete(problem);
      this.records.set(problem === from ? to : problem, { ...record, contents });
    }
  }

  /** `examsChanged` = 試験定義ごとの理由が変わった (問題ごとの指摘と重なると、`findings` には現れない) */
  private update(examsChanged = false): void {
    if (this.disposed) return;
    const checks = this.workspace.index.problems.map((problem) => this.compute(problem));
    const findings = uniqueFindings([
      ...checks.flatMap((check) => check.findings),
      ...this.workspace.index.examDefinitions.flatMap(examFindings),
      ...this.examIssues,
    ]);
    const before = this.current;
    if (
      !examsChanged &&
      checks.length === before.checks.length &&
      checks.every((check, index) => sameCheck(check, before.checks[index]!)) &&
      JSON.stringify(findings) === JSON.stringify(before.findings)
    ) {
      return;
    }
    this.current = { checks, findings };
    for (const listener of this.listeners) listener();
  }

  private judge(problem: IndexedProblem): { findings: Finding[]; blocker: VerificationBlockReason | null } {
    const casesPath = casesPathOf(problem);
    const casesText = casesPath === null ? undefined : this.contents.text(casesPath);
    const known = this.judged.get(problem.path);
    if (known && known.problem === problem && known.casesText === casesText) return known;
    const judged = {
      problem,
      casesText,
      findings: problemFindings(problem, casesText),
      blocker: verificationBlocker(problem, casesText),
    };
    this.judged.set(problem.path, judged);
    return judged;
  }

  private compute(problem: IndexedProblem): ProblemCheck {
    const { path } = problem;
    const { findings, blocker } = this.judge(problem);
    const running = this.running.get(path);
    const record = this.records.get(path);
    const stale = record !== undefined && !this.isCurrent(record.contents);
    const base = { path, name: problemName(problem), findings };
    if (running) return { ...base, state: 'running', reason: null, table: running, stale: false };
    const table = record?.table ?? null;
    if (blocker) return { ...base, state: 'blocked', reason: blocker, table, stale: stale && table !== null };
    if (!record) return { ...base, state: 'unchecked', reason: null, table: null, stale: false };
    if (!table) {
      return stale
        ? { ...base, state: 'unchecked', reason: null, table: null, stale: false }
        : { ...base, state: 'blocked', reason: record.reason, table: null, stale: false };
    }
    if (table.state === 'aborted') return { ...base, state: 'aborted', reason: null, table, stale };
    if (stale) return { ...base, state: 'stale', reason: null, table, stale };
    if (countCells(table, isFailure) > 0) return { ...base, state: 'mismatch', reason: null, table, stale };
    if (countCells(table, (status) => status === 'unsupported') > 0) {
      return { ...base, state: 'blocked', reason: { kind: 'unsupported-language' }, table, stale };
    }
    return { ...base, state: 'match', reason: null, table, stale };
  }

  /** 確かめたときに読んだ内容が、今の内容と同じか。まだ読んでいない (分からない) ファイルは同じとみなす */
  private isCurrent(contents: CheckedContents): boolean {
    for (const [path, checked] of contents) {
      if (checked === null) {
        if (this.workspace.listedPath(path) !== undefined) return false;
      } else if (typeof checked === 'string') {
        const now = this.contents.text(path);
        if (now !== undefined && now !== checked) return false;
      } else {
        const now = this.contents.bytes(path);
        if (now !== undefined && (now === null || !sameBytes(now, checked))) return false;
      }
    }
    return true;
  }

  private scheduleExams(): void {
    if (this.examTimer !== null) clearTimeout(this.examTimer);
    this.examTimer = setTimeout(() => {
      this.examTimer = null;
      void this.updateExams();
    }, EXAM_FINDINGS_DELAY_MS);
  }

  private async updateExams(): Promise<void> {
    const generation = ++this.examGeneration;
    const reader = this.contents.reader();
    const issues: Finding[] = [];
    for (const exam of this.workspace.index.examDefinitions) {
      if (exam.status !== 'ok') continue;
      const result = await buildExamBundleProblems(exam.path, reader);
      if (result.ok) continue;
      for (const issue of result.issues) {
        issues.push({ problem: 'problem' in issue ? issue.problem : null, source: exam.path, issue });
      }
    }
    // 後から始まった判定があれば、古い結果で上書きしない
    if (generation !== this.examGeneration || this.disposed) return;
    const changed = JSON.stringify(issues) !== JSON.stringify(this.examIssues);
    this.examIssues = issues;
    this.update(changed);
  }
}
