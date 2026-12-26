/**
 * 解答例の確認の状態 (`verification/workspaceChecks.ts`) と指摘を、短い文と印にする (#1444)。
 * 状態の層は機械可読な値を返し、文言はここで i18n から作る。色だけに頼らないよう、印にはいつも語を添える。
 */

import { getI18n, t } from '../i18n/index.js';
import type { Finding } from '../verification/problemFindings.js';
import type { CellStatus, VerificationTable } from '../verification/verificationTable.js';
import {
  type CheckBlockReason,
  type CheckState,
  type CheckSummary,
  countCells,
  isFailure,
  type ProblemCheck,
} from '../verification/workspaceChecks.js';
import { describeVerificationBlock, describeWorkspaceIssue } from './messages.js';

export const CHECK_ICONS: Record<CheckState, string> = {
  unchecked: 'codicon codicon-circle-large-outline',
  running: 'codicon codicon-loading codicon-modifier-spin',
  match: 'codicon codicon-pass',
  mismatch: 'codicon codicon-error',
  blocked: 'codicon codicon-circle-slash',
  aborted: 'codicon codicon-stop-circle',
  stale: 'codicon codicon-history',
};

export const CELL_ICONS: Record<CellStatus, string> = {
  pending: 'codicon codicon-circle-large-outline',
  running: 'codicon codicon-loading codicon-modifier-spin',
  match: 'codicon codicon-pass',
  mismatch: 'codicon codicon-error',
  'runtime-error': 'codicon codicon-bug',
  timeout: 'codicon codicon-watch',
  unsupported: 'codicon codicon-circle-slash',
};

const separator = (): string => t('author.checks.separator');

function blockLabel(reason: CheckBlockReason): string {
  switch (reason.kind) {
    case 'no-solutions':
      return t('author.checks.blocked.noSolutions');
    case 'no-cases':
    case 'empty-cases':
      return t('author.checks.blocked.noCases');
    case 'missing-file':
      return t('author.checks.blocked.missingFile');
    case 'problem-invalid':
      return t('author.checks.blocked.problemInvalid');
    case 'cases-invalid':
      return t('author.checks.blocked.casesInvalid');
    case 'read-failed':
      return t('author.checks.blocked.readFailed');
    case 'material-invalid':
      return t('author.checks.blocked.materialInvalid');
    case 'unsupported-language':
      return t('author.checks.blocked.unsupportedLanguage');
  }
}

/** 結果の表のまとめ (「3件 不一致」「一致」など) */
export function tableLabel(table: VerificationTable): string {
  const failures = countCells(table, isFailure);
  if (failures > 0) return t('author.checks.mismatchCount', { n: failures });
  if (countCells(table, (status) => status === 'unsupported') > 0) {
    return t('author.checks.blocked.unsupportedLanguage');
  }
  return t('author.checks.states.match');
}

/** 問題の状態の短い語。未確認は `''` でなく語を返す (出すかは呼び出し側が決める) */
export function checkLabel(check: ProblemCheck): string {
  const gaps = gapKinds(check);
  switch (check.state) {
    case 'blocked':
      if (gaps.includes('no-solutions') && (gaps.includes('no-cases') || gaps.includes('empty-cases'))) {
        return t('author.checks.blocked.noSolutionsOrCases');
      }
      return check.reason ? blockLabel(check.reason) : t('author.checks.states.unchecked');
    case 'mismatch':
      return t('author.checks.mismatchCount', { n: countCells(check.table, isFailure) });
    default:
      return t(`author.checks.states.${check.state}`);
  }
}

/** ツリーの問題の行に出す短い状態。何も言うことが無い (足りないものの無い未確認) ときは空文字 */
export function explorerLabel(check: ProblemCheck): string {
  // 本文・初期コード・ヒントの欠けは解答例の確認を止めないが、配布できないので、一致より先に出す
  const missing = check.findings.some(
    ({ issue }) => issue.kind === 'missing-file' || issue.kind === 'invalid-reference'
  );
  if (missing && check.state !== 'running' && check.state !== 'mismatch') return t('author.checks.blocked.missingFile');
  return check.state === 'unchecked' ? '' : checkLabel(check);
}

/** 指摘の種類 (重なりを除く)。状態契約の `data-gaps` */
export function gapKinds(check: ProblemCheck): string[] {
  return [...new Set(check.findings.map(({ issue }) => issue.kind))];
}

/** `nameOf` = 問題定義のパスから、画面に出す問題の名前を引く (省略はパスのまま) */
export function findingText({ issue, source }: Finding, nameOf: (path: string) => string = (path) => path): string {
  switch (issue.kind) {
    case 'no-solutions':
    case 'no-cases':
    case 'empty-cases':
      return `${nameOf(source)}: ${describeVerificationBlock(issue)}`;
    default:
      return describeWorkspaceIssue(issue, nameOf);
  }
}

/** まとめの 1 文 (0 のものは出さない) */
export function summaryLabel(summary: CheckSummary): string {
  const parts: string[] = [];
  if (summary.matches > 0) parts.push(t('author.checks.summary.matches', { n: summary.matches }));
  if (summary.failures > 0) parts.push(t('author.checks.summary.failures', { n: summary.failures }));
  if (summary.unchecked > 0) parts.push(t('author.checks.summary.unchecked', { n: summary.unchecked }));
  if (summary.stale > 0) parts.push(t('author.checks.summary.stale', { n: summary.stale }));
  if (summary.blocked > 0) parts.push(t('author.checks.summary.blocked', { n: summary.blocked }));
  return parts.join(separator());
}

export function checkedAtLabel(at: Date): string {
  const time = new Intl.DateTimeFormat(getI18n().getLocale(), { hour: '2-digit', minute: '2-digit' }).format(at);
  return t('author.checks.summary.checkedAt', { time });
}
