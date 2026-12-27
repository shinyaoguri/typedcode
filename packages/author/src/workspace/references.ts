/**
 * 定義ファイル (問題・試験) の参照の付け替えと、ファイルを使っている定義の一覧 (#1508)。フォルダにも画面にも触れない。
 *
 * 定義に書かれた参照は「その定義のあるフォルダからの相対パス」なので、参照先が動いたときだけでなく、定義そのものが別の
 * フォルダへ動いたときにも書き換えが要る。変わらない参照は、書かれた綴りのまま残す。
 */

import type { WorkspaceIndex } from './authorWorkspace.js';
import type { ExamDefinition, ExamDefinitionPatch, ProblemDefinition, ProblemDefinitionPatch } from './definitions.js';
import { relativeWorkspaceReference, resolveWorkspaceReference, workspaceBasename } from './paths.js';

/** パスを付け替える (動かないパスは undefined)。渡るのは参照を解決したパスで、綴りは NFC とは限らない */
export type Relocate = (path: string) => string | undefined;

/** ファイルを使っている定義 1 つ */
export interface FileUser {
  readonly kind: 'problem' | 'exam';
  /** 定義ファイルのパス */
  readonly path: string;
  /** 画面に出す名前 (問題は `title` か `id`、試験はファイル名) */
  readonly name: string;
}

function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/') + 1);
}

function samePath(a: string, b: string): boolean {
  return a.normalize('NFC') === b.normalize('NFC');
}

function moveReference(from: string, to: string, reference: string, relocate: Relocate): string {
  const resolved = resolveWorkspaceReference(from, reference);
  if (!resolved.ok) return reference;
  const target = relocate(resolved.path);
  if (target === undefined && parentOf(from) === parentOf(to)) return reference;
  return relativeWorkspaceReference(to, target ?? resolved.path);
}

function changedList(before: readonly string[], move: (reference: string) => string): string[] | undefined {
  const after = before.map(move);
  return after.some((reference, i) => reference !== before[i]) ? after : undefined;
}

/** 問題定義 (`from` から `to` へ動く。動かなければ同じパス) の参照の差分。変わらなければ空の差分 */
export function relocateProblemReferences(
  from: string,
  to: string,
  definition: ProblemDefinition,
  relocate: Relocate
): ProblemDefinitionPatch {
  const move = (reference: string): string => moveReference(from, to, reference, relocate);
  const patch: ProblemDefinitionPatch = {};
  for (const key of ['statement', 'starter', 'cases'] as const) {
    const before = definition[key];
    if (before === undefined) continue;
    const after = move(before);
    if (after !== before) patch[key] = after;
  }
  for (const key of ['hints', 'solutions', 'materials'] as const) {
    const after = changedList(definition[key] ?? [], move);
    if (after) patch[key] = after;
  }
  return patch;
}

/** 試験定義の採用問題の差分。変わらなければ空の差分 */
export function relocateExamReferences(
  from: string,
  to: string,
  definition: ExamDefinition,
  relocate: Relocate
): ExamDefinitionPatch {
  const problems = changedList(definition.problems, (reference) => moveReference(from, to, reference, relocate));
  return problems ? { problems } : {};
}

/** そのファイルを参照している、読める問題定義と試験定義 (パス順。問題が先) */
export function usersOf(index: WorkspaceIndex, path: string): FileUser[] {
  const users: FileUser[] = [];
  for (const problem of index.problems) {
    if (problem.status !== 'ok') continue;
    if (!problem.parts.some((part) => part.path !== null && samePath(part.path, path))) continue;
    const { title, id } = problem.definition;
    users.push({ kind: 'problem', path: problem.path, name: title ?? id });
  }
  for (const exam of index.examDefinitions) {
    if (exam.status !== 'ok') continue;
    const uses = exam.definition.problems.some((reference) => {
      const resolved = resolveWorkspaceReference(exam.path, reference);
      return resolved.ok && samePath(resolved.path, path);
    });
    if (uses) users.push({ kind: 'exam', path: exam.path, name: workspaceBasename(exam.path) });
  }
  return users;
}
