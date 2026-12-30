/**
 * 作問画面の状態の結果 (操作の失敗・書き出しを止めた理由) を、人に見せる文にする (#796)。
 * 理由は状態の層が機械可読な形で返し、文言はここで i18n から作る。
 */

import { type ClassMaterialIssueCode, MAX_CLASS_MATERIALS_TOTAL_BYTES, MAX_INPUT_FILES } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import { MAX_SEB_BYTES, type SebFileError } from '../seb/sebFile.js';
import type { SebWarning } from '../seb/sebWarnings.js';
import type { ProblemPartRole, WorkspaceOpError } from '../workspace/authorWorkspace.js';
import type { NameRejection } from '../workspace/paths.js';
import type { WorkspaceIssue } from '../workspace/examBundle.js';
import type { FolderWriteResult } from '../workspace/materialFolder.js';
import type { VerificationBlockReason } from '../verification/collectTargets.js';

export function roleLabel(role: ProblemPartRole): string {
  return t(`author.roles.${role}`);
}

/** 例外・失敗の原因を短い文字列にする */
export function causeMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message || cause.name;
  return String(cause);
}

/** 書き込みの結果 (`saved` 以外) を文にする */
export function describeWriteFailure(result: Exclude<FolderWriteResult, { status: 'saved' }>): string {
  if (result.status === 'conflict') return t('author.notices.writeConflict', { path: result.path });
  return t('author.notices.writeFailed', { path: result.path, message: causeMessage(result.cause) });
}

export function describeNameRejection({ reason, detail }: NameRejection): string {
  return t(`author.nameErrors.${reason}`, { detail: detail ?? '' });
}

/** 操作・名前の検査の結果を、入力欄の下に出す文にする (使えるなら null) */
export function opMessage(
  result: { readonly ok: true } | { readonly ok: false; readonly error: WorkspaceOpError }
): string | null {
  return result.ok ? null : describeOpError(result.error);
}

export function describeOpError(error: WorkspaceOpError): string {
  switch (error.kind) {
    case 'invalid-name':
      return describeNameRejection(error.rejection);
    case 'exists':
      return t('author.notices.exists', { path: error.path });
    case 'unknown-problem':
      return t('author.notices.unknownProblem', { path: error.path });
    case 'definition-dirty':
      return t('author.notices.definitionDirty', { path: error.path });
    case 'definition-invalid':
      return t('author.notices.definitionInvalid', { path: error.path });
    case 'already-assigned':
      return t('author.notices.alreadyAssigned', { role: roleLabel(error.role) });
    case 'missing-file':
      return t('author.notices.missingFile', { path: error.path });
    case 'read-failed':
      return t('author.notices.readFailed', { path: error.path });
    case 'unknown-part':
      return t('author.notices.unknownPart', { reference: error.reference });
    case 'changed-outside':
      return t('author.notices.changedOutside', { path: error.path });
    case 'old-remains':
      return t('author.notices.oldRemains', {
        path: error.path,
        to: error.to,
        message: causeMessage(error.cause),
      });
    case 'delete-failed':
      return t('author.notices.deleteFailed', { path: error.path, message: causeMessage(error.cause) });
    case 'folder-remains':
      return t('author.notices.folderRemains', { path: error.path });
    case 'create-folder-failed':
      return t('author.notices.writeFailed', { path: error.path, message: causeMessage(error.cause) });
    case 'move-into-itself':
      return t('author.notices.moveIntoItself', { path: error.path });
    case 'nothing-to-undo':
      return t('author.notices.nothingToUndo');
    case 'undo-reference':
      return t('author.notices.undoReference', { path: error.path });
    case 'undo-changed':
      return t('author.notices.undoChanged', { paths: error.paths.join(', ') });
    case 'write-failed':
      return describeWriteFailure(error.result);
  }
}

/**
 * 書き出しを止めた理由 1 件を文にする。問題のパスが無い (試験定義そのものの) 理由は `-` を前に置く (`.seb` の理由は試験の
 * 設定の節の名前)。`nameOf` は問題定義のパスから、画面に出す問題の名前を引く (省略はパスのまま)
 */
export function describeWorkspaceIssue(
  issue: WorkspaceIssue,
  nameOf: (path: string) => string = (path) => path
): string {
  const setting = 'setting' in issue && issue.setting ? t(`author.exam.sections.${issue.setting}`) : '-';
  const named = (path: string | null): string => (path === null ? setting : nameOf(path));
  switch (issue.kind) {
    case 'missing-file':
      return t('author.issues.missingFile', { problem: named(issue.problem), path: issue.path });
    case 'invalid-reference':
      return t('author.issues.invalidReference', {
        problem: named(issue.setting ? null : (issue.problem ?? issue.source)),
        reference: issue.reference,
        reason: issue.reason,
      });
    case 'invalid-definition':
      return t('author.issues.invalidDefinition', {
        problem: named(issue.problem),
        path: issue.path,
        detail: issue.issues
          .map((detail) => ('key' in detail && detail.key ? `${detail.kind}: ${detail.key}` : detail.kind))
          .join(', '),
      });
    case 'unreadable-file':
      return t('author.issues.unreadableFile', { problem: named(issue.problem), path: issue.path });
    case 'invalid-seb':
      return t('author.issues.invalidSeb', {
        problem: named(issue.problem),
        path: issue.path,
        detail: describeSebError(issue.reason),
      });
    case 'duplicate-problem-id':
      return t('author.issues.duplicateId', { id: issue.id, problems: issue.problems.map(nameOf).join(', ') });
    case 'duplicate-filename':
      return t('author.issues.duplicateFilename', {
        filename: issue.filename,
        problems: issue.problems.map(nameOf).join(', '),
      });
    case 'materials-in-exam':
      return t('author.issues.materialsInExam', {
        problem: named(issue.problem),
        references: issue.references.join(', '),
      });
    case 'materials-language':
      return t('author.issues.materialsLanguage', { problem: named(issue.problem), language: issue.language || '-' });
    case 'invalid-material':
      return t('author.issues.invalidMaterial', {
        problem: named(issue.problem),
        detail: describeMaterialRule(issue.reason, issue.path),
      });
  }
}

/** `.seb` (#1605) を読めない理由を文にする */
export function describeSebError(error: SebFileError): string {
  switch (error.kind) {
    case 'encrypted':
      return t('author.seb.errors.encrypted');
    case 'broken':
      return t('author.seb.errors.broken');
    case 'not-seb':
      return t('author.seb.errors.notSeb');
    case 'too-large':
      return t('author.seb.errors.tooLarge', { limit: `${MAX_SEB_BYTES / (1024 * 1024)} MiB` });
    case 'unsupported-value':
      return t('author.seb.errors.unsupportedValue', { path: error.path });
  }
}

/** `.seb` の設定の警告を文にする */
export function describeSebWarning(warning: SebWarning): string {
  switch (warning.kind) {
    case 'legacy-webview':
      return t('author.seb.warnings.legacyWebview');
    case 'content-filter':
      return t('author.seb.warnings.contentFilter');
    case 'downloads':
      return t('author.seb.warnings.downloads');
    case 'uploads':
      return t('author.seb.warnings.uploads');
    case 'screen-capture':
      return t('author.seb.warnings.screenCapture');
    case 'start-url':
      return t('author.seb.warnings.startUrl');
    case 'url-filter':
      return t('author.seb.warnings.urlFilter', { hosts: warning.hosts.join(', ') });
  }
}

/** 教材 (#1256) が配布物の規則に合わない理由を文にする。`path` は教材のファイル (件数の超過では無い) */
export function describeMaterialRule(reason: ClassMaterialIssueCode, path: string | undefined): string {
  const named = path ?? '-';
  switch (reason) {
    case 'materials-too-large':
      return t('author.materials.tooLarge', {
        limit: `${MAX_CLASS_MATERIALS_TOTAL_BYTES / (1024 * 1024)} MiB`,
        path: named,
      });
    case 'too-many-files':
      return t('author.materials.tooMany', { max: String(MAX_INPUT_FILES) });
    case 'duplicate-path':
    case 'path-conflict':
      return t('author.materials.duplicate', { path: named });
    case 'reserved-name':
    case 'output-conflict':
      return t('author.materials.reserved', { path: named });
    default:
      return t('author.materials.invalidName', { path: named, reason });
  }
}

/** ターミナルの実行で教材を渡せなかった理由を文にする (#1256)。理由は検証と同じ形 (`readProblemMaterials`) */
export function describeRunMaterialsBlock(reason: VerificationBlockReason): string {
  const detail =
    reason.kind === 'missing-file'
      ? t('author.notices.missingFile', { path: reason.path })
      : reason.kind === 'read-failed'
        ? t('author.notices.readFailed', { path: reason.path })
        : reason.kind === 'material-invalid'
          ? describeMaterialRule(reason.reason, reason.path)
          : describeVerificationBlock(reason);
  return t('author.editor.runMaterialsBlocked', { detail });
}

/** 検証を始めなかった理由を文にする (#799) */
export function describeVerificationBlock(
  reason: VerificationBlockReason | { kind: 'terminal-busy' | 'runtime-load-failed' }
): string {
  switch (reason.kind) {
    case 'problem-invalid':
      return t('author.verify.reasons.problemInvalid', { path: reason.path });
    case 'no-solutions':
      return t('author.verify.reasons.noSolutions');
    case 'no-cases':
      return t('author.verify.reasons.noCases');
    case 'missing-file':
      return t('author.verify.reasons.missingFile', { path: reason.path });
    case 'read-failed':
      return t('author.verify.reasons.readFailed', { path: reason.path });
    case 'cases-invalid':
      return t('author.verify.reasons.casesInvalid', { path: reason.path });
    case 'empty-cases':
      return t('author.verify.reasons.emptyCases', { path: reason.path });
    case 'terminal-busy':
      return t('author.verify.reasons.terminalBusy');
    case 'runtime-load-failed':
      return t('author.run.loadFailed');
    case 'material-invalid':
      return t('author.verify.reasons.materialInvalid', { detail: describeMaterialRule(reason.reason, reason.path) });
  }
}
