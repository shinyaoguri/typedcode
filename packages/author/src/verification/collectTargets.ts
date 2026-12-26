/**
 * 教員用の一括検証の対象を、作問画面の索引の問題から集める (#799 / ADR-0051 Decision 6)。DOM に触れない。
 *
 * - 解答例: 問題定義の `solutions` の順。名前は根からの相対パス、ファイル名はその basename、言語は拡張子から
 *   (`starterLanguage.ts` の対応。C / C++ / Python 以外は実行器が `unsupported` にする)
 * - ケース: 問題定義の `cases` のケースファイルを `parseCasesDefinition` で読む (`match` を渡す)
 * - 内容は `source.readText` から読む。作問画面は「開いている文書の今のテキスト (未保存を含む)、開いていなければ
 *   フォルダ」を返す口 (`AuthorWorkspace.readCurrentText`) を渡す。直しながら回せるようにするため
 * - 教材 (`materials`。#1256) は `source.readBytes` からバイト列で読み、配布物と同じ名前 (basename、NFC) で入力ファイル
 *   として渡す。配布物の規則 (`checkClassMaterials`) に合わなければ走らせない (書き出せない教材で合格を出さない)
 *
 * 実行できない (解答例が無い・ケースが無い・参照先が欠けている・読めない) ときは、何も走らせずに理由を返す。
 * 結果は proof にも教材フォルダにも記録しない。
 */

import { type ClassMaterialIssueCode, checkClassMaterials } from '@typedcode/shared';
import type { ExecutionFile } from '@typedcode/code-runtime/files';
import type { IndexedProblem, ProblemPart } from '../workspace/authorWorkspace.js';
import { type DefinitionIssue, parseCasesDefinition } from '../workspace/definitions.js';
import { workspaceBasename } from '../workspace/paths.js';
import { extensionToLanguage } from '../starterLanguage.js';
import type { VerificationCase, VerificationSolution } from './runBatchVerification.js';

/** 対象を読む口 */
export interface VerificationSource {
  /** 根からの相対パスのファイルの今のテキスト */
  readText(path: string): Promise<string>;
  /** 根からの相対パスのファイルの今の中身 (教材。#1256) */
  readBytes(path: string): Promise<Uint8Array>;
}

/** 実行できない理由 */
export type VerificationBlockReason =
  /** 問題定義が読めない */
  | { readonly kind: 'problem-invalid'; readonly path: string }
  /** 解答例が 1 つも無い */
  | { readonly kind: 'no-solutions' }
  /** ケースファイルが設定されていない */
  | { readonly kind: 'no-cases' }
  /** 参照先のファイルが無い (参照が解決できない場合を含む。`path` は解決できなければ参照の綴り) */
  | { readonly kind: 'missing-file'; readonly path: string }
  /** ファイルを読めなかった */
  | { readonly kind: 'read-failed'; readonly path: string; readonly cause: unknown }
  /** ケースファイルを定義として読めない */
  | { readonly kind: 'cases-invalid'; readonly path: string; readonly issues: readonly DefinitionIssue[] }
  /** ケースファイルにケースが 1 つも無い */
  | { readonly kind: 'empty-cases'; readonly path: string }
  /**
   * 教材が配布物の規則に合わない (#1256。`reason` は shared の `ClassMaterialIssueCode`)。`path` は教材のファイル
   * (問題ごとの件数の超過では無い)
   */
  | { readonly kind: 'material-invalid'; readonly path?: string; readonly reason: ClassMaterialIssueCode };

export type VerificationTargets =
  | {
      readonly ok: true;
      readonly problemPath: string;
      readonly solutions: VerificationSolution[];
      readonly cases: VerificationCase[];
      /** 教材 (#1256)。問題に教材があるときだけ持つ (無い問題の実行は今までどおり入力ファイルを渡さない) */
      readonly inputFiles?: ExecutionFile[];
    }
  | { readonly ok: false; readonly problemPath: string; readonly reason: VerificationBlockReason };

function blocked(problemPath: string, reason: VerificationBlockReason): VerificationTargets {
  return { ok: false, problemPath, reason };
}

/** 参照先が在れば一覧の綴りのパス、無ければ null */
function existingPath(part: ProblemPart): string | null {
  return part.exists && part.path !== null ? part.path : null;
}

/** 問題の解答例の参照 (定義の順) */
function solutionPartsOf(problem: Extract<IndexedProblem, { status: 'ok' }>): ProblemPart[] {
  return problem.parts.filter((part) => part.role === 'solution');
}

/**
 * 索引だけで分かる、実行できない理由 (定義が読めない・解答例が無い・ケースが無い・参照先が欠けている)。
 * 検証を始めるときと、開いた画面のツリーに出す状態 (#1444) が同じ判定を使う
 */
function indexBlocker(problem: IndexedProblem): VerificationBlockReason | null {
  if (problem.status !== 'ok') return { kind: 'problem-invalid', path: problem.path };
  const solutions = solutionPartsOf(problem);
  const cases = problem.parts.find((part) => part.role === 'cases');
  if (solutions.length === 0) return { kind: 'no-solutions' };
  if (!cases) return { kind: 'no-cases' };
  const missing = [...solutions, cases].find((part) => existingPath(part) === null);
  return missing ? { kind: 'missing-file', path: missing.path ?? missing.reference } : null;
}

/** ケースファイルのテキストを読む。定義として読めない・ケースが 1 つも無いときは理由を返す */
export function readCases(
  path: string,
  text: string
):
  | { readonly ok: true; readonly cases: VerificationCase[] }
  | {
      readonly ok: false;
      readonly reason: Extract<VerificationBlockReason, { kind: 'cases-invalid' | 'empty-cases' }>;
    } {
  const parsed = parseCasesDefinition(text);
  if (!parsed.ok) return { ok: false, reason: { kind: 'cases-invalid', path, issues: parsed.issues } };
  if (parsed.value.length === 0) return { ok: false, reason: { kind: 'empty-cases', path } };
  return {
    ok: true,
    cases: parsed.value.map((item) => ({
      name: item.name,
      stdin: item.stdin,
      stdout: item.stdout,
      match: item.match,
    })),
  };
}

/** 問題のケースファイルのパス (一覧の綴り)。ケースが無いか、ファイルが無ければ null */
export function casesPathOf(problem: IndexedProblem): string | null {
  if (problem.status !== 'ok') return null;
  const part = problem.parts.find(({ role }) => role === 'cases');
  return part ? existingPath(part) : null;
}

/**
 * 実行しなくても分かる、確かめられない理由 (#1444)。`casesText` はケースファイルの今のテキスト (まだ読んでいなければ
 * null / undefined で、索引だけで判定する)
 */
export function verificationBlocker(
  problem: IndexedProblem,
  casesText: string | null | undefined
): VerificationBlockReason | null {
  const blocker = indexBlocker(problem);
  const casesPath = casesPathOf(problem);
  if (blocker || casesPath === null || typeof casesText !== 'string') return blocker;
  const cases = readCases(casesPath, casesText);
  return cases.ok ? null : cases.reason;
}

/** 問題の解答例とケースを集める */
export async function collectVerificationTargets(
  problem: IndexedProblem,
  source: VerificationSource
): Promise<VerificationTargets> {
  const problemPath = problem.path;
  const blocker = indexBlocker(problem);
  if (blocker) return blocked(problemPath, blocker);
  if (problem.status !== 'ok') throw new Error('unreachable: indexBlocker reports unreadable definitions');

  const materialParts = problem.parts.filter((part) => part.role === 'material');
  const solutions: VerificationSolution[] = [];
  for (const part of solutionPartsOf(problem)) {
    const path = existingPath(part)!;
    let code: string;
    try {
      code = await source.readText(path);
    } catch (cause) {
      return blocked(problemPath, { kind: 'read-failed', path, cause });
    }
    const filename = workspaceBasename(path);
    solutions.push({ name: path, language: extensionToLanguage(filename), filename, code });
  }

  const casesPath = casesPathOf(problem)!;
  let casesText: string;
  try {
    casesText = await source.readText(casesPath);
  } catch (cause) {
    return blocked(problemPath, { kind: 'read-failed', path: casesPath, cause });
  }
  const read = readCases(casesPath, casesText);
  if (!read.ok) return blocked(problemPath, read.reason);
  const { cases } = read;
  if (materialParts.length === 0) return { ok: true, problemPath, solutions, cases };
  const materials = await readProblemMaterials(problem, source);
  if (!materials.ok) return blocked(problemPath, materials.reason);
  return { ok: true, problemPath, solutions, cases, inputFiles: materials.files };
}

/** 教材を読んだ結果 */
export type ProblemMaterialsResult =
  | { readonly ok: true; readonly files: ExecutionFile[] }
  | { readonly ok: false; readonly reason: VerificationBlockReason };

/**
 * 問題の教材 (#1256) を、配布物と同じ名前 (参照先の basename、NFC) の入力ファイルにする。教材の無い問題は空。
 * 欠けている・読めない・配布物の規則 (`checkClassMaterials`) に合わないときは理由を返す (ターミナルの実行も使う)
 */
export async function readProblemMaterials(
  problem: Extract<IndexedProblem, { status: 'ok' }>,
  source: Pick<VerificationSource, 'readBytes'>
): Promise<ProblemMaterialsResult> {
  const materials: { path: string; file: ExecutionFile }[] = [];
  for (const part of problem.parts) {
    if (part.role !== 'material') continue;
    const path = existingPath(part);
    if (path === null) return { ok: false, reason: { kind: 'missing-file', path: part.path ?? part.reference } };
    try {
      const bytes = await source.readBytes(path);
      materials.push({ path, file: { path: workspaceBasename(path).normalize('NFC'), bytes } });
    } catch (cause) {
      return { ok: false, reason: { kind: 'read-failed', path, cause } };
    }
  }
  const [issue] = checkClassMaterials(
    materials.map(({ file }) => ({ problemId: problem.path, path: file.path, size: file.bytes.byteLength })),
    [problem.path]
  );
  if (!issue) return { ok: true, files: materials.map(({ file }) => file) };
  const path = materials.find(({ file }) => file.path === issue.path)?.path ?? issue.path;
  return {
    ok: false,
    reason: { kind: 'material-invalid', reason: issue.code, ...(path !== undefined ? { path } : {}) },
  };
}
