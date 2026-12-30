/**
 * 教材に足りないもの・読めないものの判定 (#1444)。純関数で、DOM にもフォルダにも触れない。ツリーの問題の行と、下のパネルの
 * 「指摘」が同じ結果を読む。
 *
 * 理由の種類は新しく作らず、配布できない理由は `WorkspaceIssue` (`workspace/examBundle.ts`)、足りないだけのものは
 * `VerificationBlockReason` (`collectTargets.ts`) のものを使う。
 */

import type { IndexedExam, IndexedProblem } from '../workspace/authorWorkspace.js';
import type { WorkspaceIssue } from '../workspace/examBundle.js';
import { casesPathOf, readCases, type VerificationBlockReason } from './collectTargets.js';

/** 配布はできるが、解答例を確かめられない理由 */
export type ProblemGap = Extract<VerificationBlockReason, { kind: 'no-solutions' | 'no-cases' | 'empty-cases' }>;

/** 指摘 1 件 */
export interface Finding {
  /** 理由が属する問題定義のパス (試験定義そのものの理由なら null) */
  readonly problem: string | null;
  /** 理由を見つけた定義ファイル (問題定義か試験定義)。直すファイルが決まらないときに開く */
  readonly source: string;
  readonly issue: WorkspaceIssue | ProblemGap;
}

/** `error` = このままでは配布できない、`warning` = 配布はできるが足りない */
export type FindingSeverity = 'error' | 'warning';

export function findingSeverity({ issue }: Finding): FindingSeverity {
  switch (issue.kind) {
    case 'no-solutions':
    case 'no-cases':
    case 'empty-cases':
      return 'warning';
    default:
      return 'error';
  }
}

/** 定義ファイルそのものが読めない理由 */
function definitionIssue(
  entry: Exclude<IndexedProblem | IndexedExam, { status: 'ok' }>,
  problem: string | null
): WorkspaceIssue {
  return entry.status === 'invalid'
    ? { kind: 'invalid-definition', problem, path: entry.path, issues: [...entry.issues] }
    : { kind: 'unreadable-file', problem, path: entry.path, message: entry.message };
}

/** 読めない試験定義の指摘 (読める試験の、採用した問題の指摘は `buildExamBundleProblems` の結果を使う) */
export function examFindings(exam: IndexedExam): Finding[] {
  return exam.status === 'ok' ? [] : [{ problem: null, source: exam.path, issue: definitionIssue(exam, null) }];
}

/**
 * 問題 1 つの指摘。`casesText` はケースファイルの今のテキスト (まだ読んでいなければ undefined で、ケースの中身は見ない)
 */
export function problemFindings(problem: IndexedProblem, casesText: string | null | undefined): Finding[] {
  const source = problem.path;
  const found = (issue: Finding['issue']): Finding => ({ problem: source, source, issue });
  if (problem.status !== 'ok') return [found(definitionIssue(problem, source))];

  const findings: Finding[] = problem.parts
    .filter((part) => !part.exists)
    .map(({ path, reference, rejection }) =>
      found(
        path === null
          ? { kind: 'invalid-reference', problem: source, source, reference, reason: rejection! }
          : { kind: 'missing-file', problem: source, path }
      )
    );
  if (!problem.parts.some((part) => part.role === 'solution')) findings.push(found({ kind: 'no-solutions' }));
  if (!problem.parts.some((part) => part.role === 'cases')) findings.push(found({ kind: 'no-cases' }));

  const casesPath = casesPathOf(problem);
  const cases = casesPath !== null && typeof casesText === 'string' ? readCases(casesPath, casesText) : null;
  if (cases && !cases.ok) {
    const { reason } = cases;
    findings.push(
      found(
        reason.kind === 'empty-cases'
          ? { kind: 'empty-cases', path: reason.path }
          : { kind: 'invalid-definition', problem: source, path: reason.path, issues: [...reason.issues] }
      )
    );
  }
  return findings;
}

/** 指摘を見分ける鍵。例外の文言だけの違いは見ない。足りないだけのものは理由に問題のパスを持たないので足す */
function findingKey(finding: Finding): string {
  const { issue } = finding;
  if (findingSeverity(finding) === 'warning') return JSON.stringify([issue.kind, finding.problem]);
  const { kind, message: _message, ...rest } = issue as WorkspaceIssue & { message?: string };
  return JSON.stringify([kind, Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1))]);
}

/** 重なりを除いて並べる (問題ごとの判定と、試験ごとの変換は、同じ理由を返すことがある。先に出たものを残す) */
export function uniqueFindings(findings: readonly Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = findingKey(finding);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 選んだときに開くファイル。理由のファイルが在ればそれ、無ければ理由を見つけた定義。`.seb` は試験定義で選び直す */
export function findingFile(finding: Finding, exists: (path: string) => boolean): string {
  const { issue } = finding;
  if ('setting' in issue && issue.setting) return finding.source;
  const path = 'path' in issue ? issue.path : undefined;
  if (path !== undefined && exists(path)) return path;
  return finding.problem !== null && exists(finding.problem) ? finding.problem : finding.source;
}
