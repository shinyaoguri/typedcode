/**
 * 教材フォルダ → 配布物の問題列 (`ExamBundleProblem[]`) への変換 (ADR-0051 D4 / system-spec §4.10 の写像表)。
 *
 * - `problemId` = 問題定義の `id`、`statement` = 問題文の内容、`starter` = 初期コード
 *   (`filename` は basename、`language` は拡張子から)、`examples` = `public: true` のケースの `{ name, stdin, stdout }`
 * - `title`・ヒント・解答例・非公開ケース・`match` は配らない。ヒントと解答例は中身を読みに行かないが、
 *   ファイルがあるかは確かめる (採用問題が参照するファイルが 1 つでも欠けたら書き出さない)
 * - 欠損・誤りは最初の 1 件で止めずに全部集め、1 件でもあれば問題列を返さない (黙って除外しない)
 * - 教材 (`materials`。ADR-0715 / #1256) は授業 (`kind: class`) の C / C++ の問題だけが持てる。中身をバイト列のまま
 *   読み、配布物の `path` は参照先の basename (NFC)。規則は配布物の読み手と同じ `checkClassMaterials` (shared) で
 *   確かめる。試験 (`kind: exam`) の問題・言語が C / C++ でない問題に教材があれば、中身を読まずに理由を返す
 * - Safe Exam Browser の設定ファイル (`seb`。ADR-1605) は試験だけで読み、Config Key を返す。授業では見ない
 *
 * 配布物の生成器 (`createExamBundlePackage` / `buildClassPackage`) はこの結果をそのまま受ける。
 */

import {
  type ClassMaterialInput,
  type ClassMaterialIssueCode,
  checkClassMaterials,
  type ExamBundleProblem,
  type ProblemExample,
} from '@typedcode/shared';
import { readSebFile, type SebFileError } from '../seb/sebFile.js';
import { extensionToLanguage } from '../starterLanguage.js';
import {
  type DefinitionIssue,
  type ExamDefinition,
  type ParseResult,
  parseCasesDefinition,
  parseExamDefinition,
  parseProblemDefinition,
} from './definitions.js';
import { type ReferenceRejection, resolveWorkspaceReference, workspaceBasename } from './paths.js';
import type { WorkspaceReader } from './reader.js';

/** 理由が試験定義の `seb` の参照から来た印 (ADR-1605)。直す場所は、参照先のファイルでなく試験の設定 */
interface SebSetting {
  setting?: 'seb';
}

/**
 * 変換できない理由。`problem` はその理由が属する問題定義のパス (試験定義そのものの理由なら null)。
 * パスはどれも教材フォルダの根からの相対パス。
 */
export type WorkspaceIssue =
  /** 参照先のファイルが無い */
  | ({ kind: 'missing-file'; problem: string | null; path: string } & SebSetting)
  /** 参照が絶対パス・フォルダの外などで解決できない。`source` は参照を書いた定義ファイル */
  | ({
      kind: 'invalid-reference';
      problem: string | null;
      source: string;
      reference: string;
      reason: ReferenceRejection;
    } & SebSetting)
  /** 定義ファイル (試験・問題・ケース) の中身が読めない形 */
  | { kind: 'invalid-definition'; problem: string | null; path: string; issues: DefinitionIssue[] }
  /** あるはずのファイルを読み出せない */
  | ({ kind: 'unreadable-file'; problem: string | null; path: string; message: string } & SebSetting)
  /** `.seb` から Config Key を計算できない (暗号化されている・壊れている・`.seb` でない) */
  | { kind: 'invalid-seb'; problem: null; setting: 'seb'; path: string; reason: SebFileError }
  /** 試験内で問題の `id` が重なる (`problems` は重なった問題定義のパス、出題順) */
  | { kind: 'duplicate-problem-id'; id: string; problems: string[] }
  /** 試験内で配布ファイル名 (starter の basename) が重なる */
  | { kind: 'duplicate-filename'; filename: string; problems: string[] }
  /** 試験 (`kind: exam`) に教材のある問題がある。`.tcexam` は教材を持たない。`references` は定義に書かれた参照 */
  | { kind: 'materials-in-exam'; problem: string; references: string[] }
  /** 教材のある問題の言語が C / C++ でない (教材を渡して実行できない) */
  | { kind: 'materials-language'; problem: string; language: string }
  /**
   * 教材が配布物の規則に合わない (`reason` は shared の `ClassMaterialIssueCode`)。`path` は教材のファイル
   * (問題ごとの件数の超過では無い。合計の超過では最も大きいもの)
   */
  | { kind: 'invalid-material'; problem: string; path?: string; reason: ClassMaterialIssueCode };

/** 教材を実行に渡せる言語 (code-runtime の `supportsInputFiles` のうち、授業と試験で使える C / C++) */
export const MATERIAL_LANGUAGES: readonly string[] = ['c', 'cpp'];

export type ExamBundleBuildResult =
  | {
      ok: true;
      exam: ExamDefinition;
      problems: ExamBundleProblem[];
      materials: ClassMaterialInput[];
      /** 試験の `seb` が指す `.seb` の Config Key。指定していなければ null */
      sebConfigKey: string | null;
    }
  | { ok: false; issues: WorkspaceIssue[] };

/** 読める試験定義に足りないもの。`empty` = 採用した問題が無い、`no-languages` = 許可言語が無い */
export type ExamGap = 'empty' | 'no-languages';

export function examGaps({ problems, languages }: Pick<ExamDefinition, 'problems' | 'languages'>): ExamGap[] {
  return [
    ...(problems.length === 0 ? ['empty' as const] : []),
    ...(languages.length === 0 ? ['no-languages' as const] : []),
  ];
}

/** 試験定義のパスから、採用問題を出題順に配布物の形へ変換する。 */
export async function buildExamBundleProblems(
  examPath: string,
  reader: WorkspaceReader
): Promise<ExamBundleBuildResult> {
  const issues: WorkspaceIssue[] = [];
  const exam = await readDefinition(reader, examPath, null, parseExamDefinition, issues);
  if (!exam) return { ok: false, issues };

  const paths: string[] = [];
  for (const reference of exam.problems) {
    const resolved = resolveWorkspaceReference(examPath, reference);
    if (!resolved.ok) {
      issues.push({ kind: 'invalid-reference', problem: null, source: examPath, reference, reason: resolved.reason });
      continue;
    }
    paths.push(resolved.path);
  }

  const { problems, materials } = await collectProblems(paths, exam, reader, issues);
  const sebConfigKey = await readSebConfigKey(examPath, exam, reader, issues);
  return issues.length > 0 ? { ok: false, issues } : { ok: true, exam, problems, materials, sebConfigKey };
}

/** 試験の `seb` が指す `.seb` の Config Key。指定が無い・読めないなら null (読めない理由は `issues` に足す) */
async function readSebConfigKey(
  examPath: string,
  { kind, seb: reference }: ExamDefinition,
  reader: WorkspaceReader,
  issues: WorkspaceIssue[]
): Promise<string | null> {
  if (kind !== 'exam' || reference === undefined) return null;
  const setting = 'seb';
  const resolved = resolveWorkspaceReference(examPath, reference);
  if (!resolved.ok) {
    const { reason } = resolved;
    issues.push({ kind: 'invalid-reference', problem: null, setting, source: examPath, reference, reason });
    return null;
  }
  const { path } = resolved;
  if (!(await reader.exists(path))) {
    issues.push({ kind: 'missing-file', problem: null, setting, path });
    return null;
  }
  try {
    const read = await readSebFile(await reader.readBytes(path));
    if (read.ok) return read.configKey;
    issues.push({ kind: 'invalid-seb', problem: null, setting, path, reason: read.error });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    issues.push({ kind: 'unreadable-file', problem: null, setting, path, message });
  }
  return null;
}

/** 問題を順に組み立て、重なりと教材の規則まで調べる。理由は `issues` に足す。 */
async function collectProblems(
  problemPaths: readonly string[],
  exam: ExamDefinition,
  reader: WorkspaceReader,
  issues: WorkspaceIssue[]
): Promise<{ problems: ExamBundleProblem[]; materials: ClassMaterialInput[] }> {
  const problems: ExamBundleProblem[] = [];
  const owners: Owner[] = [];
  const materials: ProblemMaterial[] = [];
  for (const problemPath of problemPaths) {
    const built = await buildProblem(reader, problemPath, exam, issues);
    if (!built) continue;
    problems.push(built.problem);
    owners.push({ problemPath, id: built.problem.problemId, filename: built.problem.starter?.filename });
    materials.push(...built.materials);
  }
  const duplicates = findDuplicates(owners);
  issues.push(...duplicates);
  // 同じ問題を 2 度採用した試験は上の重なりで断るので、教材の規則は問題のパスごとに 1 度だけ見る
  if (duplicates.length === 0) issues.push(...checkMaterials(materials, owners));
  return {
    problems,
    materials: materials.map(({ problemId, name, bytes }) => ({ problemId, path: name, bytes })),
  };
}

/** 読み込んだ教材 1 つ。`name` は配布物の `path` (参照先の basename、NFC)、`path` は教材フォルダの中のパス */
interface ProblemMaterial {
  problemPath: string;
  problemId: string;
  path: string;
  name: string;
  bytes: Uint8Array;
}

/** 教材を配布物の規則 (shared の `checkClassMaterials`) で確かめ、理由を問題と教材のファイルに結び付けて返す */
function checkMaterials(materials: readonly ProblemMaterial[], owners: readonly Owner[]): WorkspaceIssue[] {
  if (materials.length === 0) return [];
  // 問題の id ではなく問題定義のパスで束ねる (理由を問題定義に結び付けるため。id の重なりは別に断っている)
  const found = checkClassMaterials(
    materials.map(({ problemPath, name, bytes }) => ({ problemId: problemPath, path: name, size: bytes.byteLength })),
    owners.map((owner) => owner.problemPath)
  );
  return found.map(({ code, problemId: problem, path: name }) => {
    const source = materials.find((m) => m.problemPath === problem && m.name === name);
    return {
      kind: 'invalid-material',
      problem,
      reason: code,
      ...(source ? { path: source.path } : name !== undefined ? { path: name } : {}),
    };
  });
}

/** 問題 1 つを組み立てる。理由は `issues` に足し、1 件でも足したら null。 */
async function buildProblem(
  reader: WorkspaceReader,
  problemPath: string,
  exam: ExamDefinition,
  issues: WorkspaceIssue[]
): Promise<{ problem: ExamBundleProblem; materials: ProblemMaterial[] } | null> {
  const before = issues.length;
  const definition = await readDefinition(reader, problemPath, problemPath, parseProblemDefinition, issues);
  if (!definition) return null;

  const resolve = (reference: string): string | null => {
    const resolved = resolveWorkspaceReference(problemPath, reference);
    if (resolved.ok) return resolved.path;
    issues.push({
      kind: 'invalid-reference',
      problem: problemPath,
      source: problemPath,
      reference,
      reason: resolved.reason,
    });
    return null;
  };

  const statementPath = resolve(definition.statement);
  const starterPath = definition.starter !== undefined ? resolve(definition.starter) : null;
  const casesPath = definition.cases !== undefined ? resolve(definition.cases) : null;
  // ヒントと解答例は配らないので読まないが、欠けていないかは確かめる
  for (const reference of [...definition.hints, ...definition.solutions]) {
    const path = resolve(reference);
    if (path !== null && !(await reader.exists(path)))
      issues.push({ kind: 'missing-file', problem: problemPath, path });
  }

  const statement = statementPath !== null ? await readFile(reader, statementPath, problemPath, issues) : null;
  const starter = starterPath !== null ? await readFile(reader, starterPath, problemPath, issues) : null;
  const cases =
    casesPath !== null ? await readDefinition(reader, casesPath, problemPath, parseCasesDefinition, issues) : null;

  const references = definition.materials ?? [];
  const starterFilename = starterPath !== null ? workspaceBasename(starterPath) : null;
  const materials: ProblemMaterial[] = [];
  if (references.length > 0 && exam.kind === 'exam') {
    issues.push({ kind: 'materials-in-exam', problem: problemPath, references: [...references] });
  } else if (references.length > 0 && (starterPath === null || starter !== null)) {
    // 初期コードが読めなかったときは言語を決められないので、教材は見ない (理由は上で足してある)
    const language = materialLanguage(starter ?? '', starterFilename, exam);
    if (MATERIAL_LANGUAGES.includes(language)) {
      materials.push(...(await readMaterials(reader, problemPath, definition.id, references, resolve, issues)));
    } else {
      issues.push({ kind: 'materials-language', problem: problemPath, language });
    }
  }
  if (issues.length > before) return null;

  const problem: ExamBundleProblem = { problemId: definition.id, statement: statement! };
  if (starterFilename !== null) {
    problem.starter = { filename: starterFilename, language: extensionToLanguage(starterFilename), content: starter! };
  }
  const examples: ProblemExample[] = (cases ?? [])
    .filter((c) => c.public)
    .map((c) => ({ name: c.name, stdin: c.stdin, stdout: c.stdout }));
  if (examples.length > 0) problem.examples = examples;
  return { problem, materials };
}

/**
 * 教材を渡して実行する言語。editor が配布物の問題を開く言語と同じ決め方: 配られる初期コード (中身が空なら配らない。
 * `buildClassPackage`) の言語、無ければ許可言語の先頭
 */
function materialLanguage(starter: string, starterFilename: string | null, exam: ExamDefinition): string {
  if (starterFilename !== null && starter.length > 0) return extensionToLanguage(starterFilename);
  return exam.languages.map((language) => language.trim()).find((language) => language.length > 0) ?? '';
}

/** 教材の参照を解決して中身をバイト列で読む。無ければ missing-file、読めなければ unreadable-file を足す */
async function readMaterials(
  reader: WorkspaceReader,
  problemPath: string,
  problemId: string,
  references: readonly string[],
  resolve: (reference: string) => string | null,
  issues: WorkspaceIssue[]
): Promise<ProblemMaterial[]> {
  const materials: ProblemMaterial[] = [];
  for (const reference of references) {
    const path = resolve(reference);
    if (path === null) continue;
    if (!(await reader.exists(path))) {
      issues.push({ kind: 'missing-file', problem: problemPath, path });
      continue;
    }
    try {
      const bytes = await reader.readBytes(path);
      materials.push({ problemPath, problemId, path, name: workspaceBasename(path).normalize('NFC'), bytes });
    } catch (error) {
      issues.push({
        kind: 'unreadable-file',
        problem: problemPath,
        path,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return materials;
}

/** ファイルを読む。無ければ missing-file、読めなければ unreadable-file を足して null。 */
async function readFile(
  reader: WorkspaceReader,
  path: string,
  problem: string | null,
  issues: WorkspaceIssue[]
): Promise<string | null> {
  if (!(await reader.exists(path))) {
    issues.push({ kind: 'missing-file', problem, path });
    return null;
  }
  try {
    return await reader.readText(path);
  } catch (error) {
    issues.push({
      kind: 'unreadable-file',
      problem,
      path,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** 定義ファイルを読んで parse する。読めない・形が違うときは理由を足して null。 */
async function readDefinition<T>(
  reader: WorkspaceReader,
  path: string,
  problem: string | null,
  parse: (text: string) => ParseResult<T>,
  issues: WorkspaceIssue[]
): Promise<T | null> {
  const text = await readFile(reader, path, problem, issues);
  if (text === null) return null;
  const parsed = parse(text);
  if (parsed.ok) return parsed.value;
  issues.push({ kind: 'invalid-definition', problem, path, issues: parsed.issues });
  return null;
}

/** 試験内の `id` と配布ファイル名の重なりを出題順で列挙する。 */
function findDuplicates(owners: readonly Owner[]): WorkspaceIssue[] {
  const issues: WorkspaceIssue[] = [];
  for (const [id, problems] of groupBy(owners, (o) => o.id)) {
    if (problems.length > 1) issues.push({ kind: 'duplicate-problem-id', id, problems });
  }
  for (const [filename, problems] of groupBy(owners, (o) => o.filename)) {
    if (problems.length > 1) issues.push({ kind: 'duplicate-filename', filename, problems });
  }
  return issues;
}

/** 採用問題 1 つの、重なりを調べる値。 */
interface Owner {
  problemPath: string;
  id: string;
  filename?: string;
}

function groupBy(owners: readonly Owner[], keyOf: (owner: Owner) => string | undefined): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const owner of owners) {
    const key = keyOf(owner);
    if (key === undefined) continue;
    const list = groups.get(key) ?? [];
    list.push(owner.problemPath);
    groups.set(key, list);
  }
  return groups;
}
