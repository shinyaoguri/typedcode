/**
 * 定義ファイル (問題・試験) の参照の付け替えと、ファイルを使っている定義の一覧 (#1508)。フォルダにも画面にも触れない。
 *
 * 定義に書かれた参照は「その定義のあるフォルダからの相対パス」なので、参照先が動いたときだけでなく、定義そのものが別の
 * フォルダへ動いたときにも書き換えが要る。変わらない参照は、書かれた綴りのまま残す。
 */

import type { WorkspaceIndex } from './authorWorkspace.js';
import type { ExamDefinition, ExamDefinitionPatch, ProblemDefinition, ProblemDefinitionPatch } from './definitions.js';
import { parentPath, relativeWorkspaceReference, resolveWorkspaceReference, workspaceBasename } from './paths.js';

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

function samePath(a: string, b: string): boolean {
  return a.normalize('NFC') === b.normalize('NFC');
}

function moveReference(from: string, to: string, reference: string, relocate: Relocate): string {
  const resolved = resolveWorkspaceReference(from, reference);
  if (!resolved.ok) return reference;
  const target = relocate(resolved.path);
  if (target === undefined && parentPath(from) === parentPath(to)) return reference;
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

/** 試験定義の採用問題と `.seb` の参照の差分。変わらなければ空の差分 */
export function relocateExamReferences(
  from: string,
  to: string,
  definition: ExamDefinition,
  relocate: Relocate
): ExamDefinitionPatch {
  const move = (reference: string): string => moveReference(from, to, reference, relocate);
  const problems = changedList(definition.problems, move);
  const seb = definition.seb === undefined ? undefined : move(definition.seb);
  return {
    ...(problems ? { problems } : {}),
    ...(seb !== definition.seb ? { seb } : {}),
  };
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
    const { problems, seb } = exam.definition;
    const uses = [...problems, ...(seb === undefined ? [] : [seb])].some((reference) => {
      const resolved = resolveWorkspaceReference(exam.path, reference);
      return resolved.ok && samePath(resolved.path, path);
    });
    if (uses) users.push({ kind: 'exam', path: exam.path, name: workspaceBasename(exam.path) });
  }
  return users;
}

/**
 * 一覧の 1 行として一緒に動かす・複製するファイル (#1509)。問題定義なら、同じフォルダにあってその問題だけが使っている要素の
 * ファイルが付いてくる (ほかの問題も使うファイルと、別のフォルダのファイルは残し、参照だけを直す)。それ以外はそのファイルだけ
 */
export function entryFiles(index: WorkspaceIndex, path: string): string[] {
  const problem = index.problems.find((entry) => samePath(entry.path, path));
  if (problem?.status !== 'ok') return [path];
  const own = problem.parts.flatMap((part) =>
    part.exists &&
    part.path !== null &&
    parentPath(part.path) === parentPath(problem.path) &&
    usersOf(index, part.path).every((user) => user.path === problem.path)
      ? [part.path]
      : []
  );
  return [...new Set([problem.path, ...own])];
}
