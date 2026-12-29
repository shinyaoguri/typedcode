/**
 * 試験定義 1 つを、今のままでは書き出せない理由 (ADR-1445)。DOM に触れない。配布のビューが、書き出すボタンを押す前から出す。
 *
 * 判定はここに書かない。読めない定義は `examFindings`、採用した問題の理由は `buildExamBundleProblems` の結果
 * (`WorkspaceChecks.examFindings`)、足りないものは `examGaps`、条件は `exportConditions` が決め、ここは並べて、直す場所を
 * 付けるだけ。押したときの最終判定は `AuthorWorkspace.buildExamBundle` が保存済みの内容で行う
 */

import type { ExamPackageFormat } from '../config/packageSpec.js';
import { type ConditionProblem, exportConditions } from '../distribution.js';
import { examFindings, type Finding, findingFile, uniqueFindings } from '../verification/problemFindings.js';
import type { IndexedExam } from './authorWorkspace.js';
import { type ExamGap, examGaps } from './examBundle.js';

/** 試験の設定 (フォーム) の節 */
export type ExamSection = 'basic' | 'problems' | 'policy' | 'seb' | 'input' | 'variant';

/** 直す場所。`section` があれば試験の設定のその節、無ければファイル */
export interface FixTarget {
  readonly path: string;
  readonly section?: ExamSection;
}

export type ExportReason =
  /** 未保存の変更があるファイル */
  | { readonly kind: 'dirty'; readonly target: FixTarget }
  /** 読めない試験定義か、採用した問題を配布できない理由 */
  | { readonly kind: 'finding'; readonly finding: Finding; readonly target: FixTarget }
  /** 試験定義に足りないもの・使えない値 */
  | { readonly kind: ExamGap | ConditionProblem; readonly target: FixTarget };

const SECTIONS: Readonly<Record<ExamGap | ConditionProblem, ExamSection>> = {
  empty: 'problems',
  'no-languages': 'basic',
  'no-policy': 'policy',
  'invalid-variant': 'variant',
};

export interface ExportReasonInputs {
  /** 未保存のファイル (教材フォルダのどのファイルでも、残っている間は書き出せない) */
  readonly unsaved: readonly string[];
  /** その試験の採用した問題を配布できない理由 (`WorkspaceChecks.examFindings`) */
  readonly findings: readonly Finding[];
  readonly format: ExamPackageFormat;
  readonly exists: (path: string) => boolean;
}

/** 書き出せない理由を、直す順 (保存 → 定義と問題 → 足りないもの → 条件) に並べる。無ければ空 */
export function exportReasons(
  exam: IndexedExam,
  { unsaved, findings, format, exists }: ExportReasonInputs
): ExportReason[] {
  const dirty = unsaved.map((path): ExportReason => ({ kind: 'dirty', target: { path } }));
  if (exam.status !== 'ok') {
    return [
      ...dirty,
      ...examFindings(exam).map((finding): ExportReason => ({ kind: 'finding', finding, target: { path: exam.path } })),
    ];
  }
  const inSettings = (kind: ExamGap | ConditionProblem): ExportReason => ({
    kind,
    target: { path: exam.path, section: SECTIONS[kind] },
  });
  const conditions = exportConditions(exam.definition, format);
  return [
    ...dirty,
    ...uniqueFindings(findings).map((finding): ExportReason => {
      const path = findingFile(finding, exists);
      const section = 'setting' in finding.issue ? (finding.issue.setting ?? 'problems') : 'problems';
      return { kind: 'finding', finding, target: path === exam.path ? { path, section } : { path } };
    }),
    ...examGaps(exam.definition).map(inSettings),
    ...(conditions.ok ? [] : [inSettings(conditions.reason)]),
  ];
}
