/**
 * 教材フォルダの中での複製の計画 (#1509)。フォルダには触れず、作るファイルと中身を決める。
 *
 * - 名前は VS Code のエクスプローラーと同じく、重なるときだけ ` copy`・` copy 2` … を付ける
 * - 問題は、その問題だけが使っている同じフォルダのファイル (`entryFiles`) と一緒に複製する。ほかのファイルは参照だけを直す
 * - 問題の `id` と試験の `examId` は、ほかの定義と重ならない値にする。名前に印を付けたときは `title` にも付ける (一覧には
 *   タイトルが出るので、元と見分けられるように)
 */

import {
  type AuthorWorkspace,
  EXAM_DEFINITION_SUFFIX,
  PROBLEM_DEFINITION_SUFFIX,
  type WorkspaceIndex,
  type WorkspaceOpError,
} from './authorWorkspace.js';
import {
  parseExamDefinition,
  parseProblemDefinition,
  type SerializeResult,
  updateExamDefinitionText,
  updateProblemDefinitionText,
} from './definitions.js';
import type { FileCopy, FileMove } from './fileOperations.js';
import { joinPath, workspaceBasename } from './paths.js';
import { entryFiles, relocateExamReferences, relocateProblemReferences } from './references.js';

export interface CopyRequest {
  readonly index: WorkspaceIndex;
  readonly definitionText: AuthorWorkspace['definitionText'];
  readonly isTaken: (path: string) => boolean;
  /** 複製するファイルかフォルダ */
  readonly path: string;
  /** 複製先のフォルダ (根は空文字) */
  readonly folder: string;
}

export type CopyPlan =
  | {
      readonly ok: true;
      readonly files: readonly FileCopy[];
      /** 作るフォルダ (親が先) */
      readonly folders: readonly string[];
      /** 複製してできた行のパス */
      readonly path: string;
    }
  | { readonly ok: false; readonly error: WorkspaceOpError };

/** ファイル名を、語幹と、名前の印を挟む位置より後ろ (拡張子) に分ける */
export function splitStem(name: string): [stem: string, extension: string] {
  const suffix = [PROBLEM_DEFINITION_SUFFIX, EXAM_DEFINITION_SUFFIX, '.cases.yaml'].find((end) => name.endsWith(end));
  const at = suffix ? name.length - suffix.length : name.lastIndexOf('.');
  return at > 0 ? [name.slice(0, at), name.slice(at)] : [name, ''];
}

function copyMark(n: number): string {
  return n === 0 ? '' : n === 1 ? ' copy' : ` copy ${n}`;
}

export function planCopy({ index, definitionText, isTaken, path, folder }: CopyRequest): CopyPlan {
  const isFolder = index.folders.includes(path);
  const sources = isFolder ? index.files.filter((file) => file.startsWith(`${path}/`)) : entryFiles(index, path);
  if (!isFolder && !index.files.includes(path)) return { ok: false, error: { kind: 'missing-file', path } };

  const name = workspaceBasename(path);
  const [stem] = splitStem(name);
  const rename = (file: string, mark: string): string => {
    if (isFolder) return `${joinPath(folder, `${name}${mark}`)}${file.slice(path.length)}`;
    // 問題の名前で始まるファイル (`最大値-解答.c`) は、新しい問題の名前にそろえる
    const base = workspaceBasename(file);
    const rest = base.startsWith(stem) ? base.slice(stem.length) : '';
    const [own, extension] = /^[-_.\s]/.test(rest) ? [stem, rest] : splitStem(base);
    const marked = `${own}${mark}${extension}`;
    return joinPath(folder, marked);
  };
  let n = 0;
  while (isFolder ? isTaken(rename(path, copyMark(n))) : sources.some((file) => isTaken(rename(file, copyMark(n)))))
    n++;
  const mark = copyMark(n);

  const targets = new Map(sources.map((file) => [file.normalize('NFC'), rename(file, mark)] as const));
  const context: DefinitionCopy = {
    relocate: (file) => targets.get(file.normalize('NFC')),
    problemIds: new Set(index.problems.flatMap((entry) => (entry.status === 'ok' ? [entry.definition.id] : []))),
    examIds: new Set(
      index.examDefinitions.flatMap((entry) => (entry.status === 'ok' ? [entry.definition.examId] : []))
    ),
    titleMark: isFolder ? '' : mark,
  };
  const files: FileCopy[] = [];
  for (const from of sources) {
    const to = rename(from, mark);
    const text = definitionText(from);
    const updated = text === undefined ? null : copyDefinition({ from, to }, text, context);
    if (updated && !updated.ok) {
      return { ok: false, error: { kind: 'definition-invalid', path: from, issues: updated.issues } };
    }
    files.push(updated ? { from, to, text: updated.text } : { from, to });
  }
  const root = rename(path, mark);
  const folders = isFolder
    ? index.folders
        .filter((entry) => entry === path || entry.startsWith(`${path}/`))
        .map((entry) => `${root}${entry.slice(path.length)}`)
    : [];
  return { ok: true, files, folders, path: root };
}

interface DefinitionCopy {
  readonly relocate: (path: string) => string | undefined;
  readonly problemIds: Set<string>;
  readonly examIds: Set<string>;
  readonly titleMark: string;
}

/** 複製した定義のテキスト。読めない定義は null (中身をそのまま写す) */
function copyDefinition(move: FileMove, text: string, context: DefinitionCopy): SerializeResult | null {
  const { from, to } = move;
  const newId = (id: string, suffix: string, taken: Set<string>): string => {
    const stemOf = (path: string): string => workspaceBasename(path).slice(0, -suffix.length);
    // ファイル名から付いた id は、新しいファイル名に合わせる
    const base = id === stemOf(from) ? stemOf(to) : id;
    let next = base;
    for (let n = 2; taken.has(next); n++) next = `${base}-${n}`;
    taken.add(next);
    return next;
  };
  if (from.endsWith(PROBLEM_DEFINITION_SUFFIX)) {
    const parsed = parseProblemDefinition(text);
    if (!parsed.ok) return null;
    const { id, title } = parsed.value;
    return updateProblemDefinitionText(text, {
      ...relocateProblemReferences(from, to, parsed.value, context.relocate),
      id: newId(id, PROBLEM_DEFINITION_SUFFIX, context.problemIds),
      ...(title !== undefined && context.titleMark !== '' ? { title: `${title}${context.titleMark}` } : {}),
    });
  }
  const parsed = parseExamDefinition(text);
  if (!parsed.ok) return null;
  return updateExamDefinitionText(text, {
    ...relocateExamReferences(from, to, parsed.value, context.relocate),
    examId: newId(parsed.value.examId, EXAM_DEFINITION_SUFFIX, context.examIds),
  });
}
