/**
 * 作問画面 (`/author`) の状態 (#796 / ADR-0051、docs/system-spec.md §4.10)。DOM・Monaco に触れない。
 *
 * 開いた教材フォルダについて、次の 3 つを持つ:
 * - **索引**: ファイル一覧、問題定義 (`*.problem.yaml`) の parse 結果と参照先の解決、試験定義 (`*.exam.yaml`) の一覧と
 *   parse 結果、Safe Exam Browser の設定ファイル (`.seb`。ADR-1605) の値と Config Key。読めないものは理由つきで残す
 *   (一覧から黙って消さない)。`refresh()` で読み直す
 * - **試験の変換** (#797): 学生プレビュー (`previewExam`。開いている文書の未保存の内容を重ねる) と書き出し
 *   (`buildExamBundle`。保存済みの内容だけ。未保存の文書があれば作らない)。どちらもフォルダに書かない
 * - **文書**: 開いているファイルごとの「保存済みのテキスト・今のテキスト・未保存か」。保存は `MaterialFolder` の結果
 *   (`saved` / `conflict` / `failed`) をそのまま返し、競合・失敗では手元の編集を残す
 * - **問題の操作**: 問題を作る、要素 (初期コード・ヒント・解答例・ケース) を新しいファイルで足す、既存のファイルを割り当てる。
 *   問題定義の書き戻しは「ディスクの今の定義を読む → 差分を当てる → その場で保存」で行い、未保存の編集として溜めない。
 *   その定義を文書として開いていて未保存の編集があるときは、書かずに `definition-dirty` を返す
 * - **ファイルの操作** (#1508): 改名・移動・削除・要素の取り外しと、その取り消し。手順と失敗したときの戻し方は
 *   `fileOperations.ts`。動いた・消えた文書は `moved` / `removed` の変更で知らせ、画面がタブを付け替える
 *
 * パスは教材フォルダの根からの相対 POSIX パス。macOS や同期フォルダでは `listFiles` が濁点を分解した形 (NFD) で
 * 返すことがあるので、**参照と一覧の突き合わせは NFC にそろえて比べ**、ファイルに書く綴りとフォルダの API に渡すパスは
 * 一覧の綴りのまま保つ。
 *
 * 索引と書き出しの読み込みは、文書として開いているファイルならディスクでなく文書の保存済みのテキストを使う。
 * `MaterialFolder.readText` は読んだときの `lastModified` を覚え直すので、開いている文書のファイルを裏で読み直すと、
 * その後の保存で外部の変更を競合として検出できなくなるため。代わりに `refresh()` が、索引を作る前に開いている文書を
 * フォルダに合わせる (#1510): 未編集の文書は、外で変わっていれば新しい内容に入れ替える。未保存の編集がある文書は
 * 触らず、保存のときに競合として選ばせる。消えたファイルの文書は内容を残し、`missing` の印を付ける。
 */

import type { ClassMaterialInput, ExamBundleProblem } from '@typedcode/shared';
import type { SebDict } from '../seb/plist.js';
import { readSebFile, type SebFileError } from '../seb/sebFile.js';
import {
  createCasesDefinitionText,
  createExamDefinitionText,
  createProblemDefinitionText,
  type DefinitionIssue,
  type ExamDefinition,
  parseExamDefinition,
  parseProblemDefinition,
  type ProblemDefinition,
  type ProblemDefinitionPatch,
  updateProblemDefinitionText,
} from './definitions.js';
import {
  type DefinitionEdit,
  type FileMove,
  type ReplaceTextResult,
  WorkspaceFileOperations,
  writeFailure,
} from './fileOperations.js';
import {
  buildExamBundleProblems,
  type ExamBundleBuildResult,
  examGaps,
  type ExamGap,
  type WorkspaceIssue,
} from './examBundle.js';
import type {
  FolderCreateResult,
  FolderFileChange,
  FolderListing,
  FolderRemoveResult,
  FolderWriteResult,
  WriteTextOptions,
} from './materialFolder.js';
import {
  joinPath,
  type NameRejection,
  nameRejection,
  outermostPaths,
  parentPath,
  problemIdFromPath,
  type ReferenceRejection,
  relativeWorkspaceReference,
  resolveWorkspaceReference,
  workspaceBasename,
} from './paths.js';
import { planCopy } from './copyInto.js';
import type { WorkspaceReader } from './reader.js';
import { entryFiles } from './references.js';
import { decodeText } from './textFile.js';
import type { TextReplacement } from './textSearch.js';

/** 作問画面が使うフォルダの操作 (`MaterialFolder` が満たす)。 */
export interface WorkspaceFolder extends WorkspaceReader {
  readonly name: string;
  list(): Promise<FolderListing>;
  changeSinceRead(path: string): Promise<FolderFileChange>;
  writeText(path: string, text: string, options?: WriteTextOptions): Promise<FolderWriteResult>;
  createFile(path: string, content?: string | Uint8Array): Promise<FolderWriteResult>;
  removeFile(path: string): Promise<FolderRemoveResult>;
  replaceFile(path: string, content: Uint8Array): Promise<FolderWriteResult>;
  createFolder(path: string): Promise<FolderCreateResult>;
  removeEmptyFolder(path: string): Promise<FolderRemoveResult>;
}

export const PROBLEM_DEFINITION_SUFFIX = '.problem.yaml';
export const EXAM_DEFINITION_SUFFIX = '.exam.yaml';
/** Safe Exam Browser の設定ファイル。教員が持ち込むので、大文字の拡張子も受ける */
export const SEB_FILE_SUFFIX = '.seb';

export function isSebPath(path: string): boolean {
  return path.toLowerCase().endsWith(SEB_FILE_SUFFIX);
}

/** 問題定義が参照するファイルの役割。`material` は教材ファイル (ADR-0715 / #1256) */
export type ProblemPartRole = 'statement' | 'starter' | 'hint' | 'solution' | 'cases' | 'material';
/** 後から足せる役割 (本文は問題を作るときに決まる)。 */
export type AddableRole = Exclude<ProblemPartRole, 'statement'>;
export const ADDABLE_ROLES: readonly AddableRole[] = ['starter', 'hint', 'solution', 'cases', 'material'];

/** 問題定義の参照 1 つ。 */
export interface ProblemPart {
  readonly role: ProblemPartRole;
  /** 定義ファイルに書かれたままの参照 */
  readonly reference: string;
  /** 根からの相対パス。在れば一覧の綴り。参照が解決できなければ null */
  readonly path: string | null;
  readonly exists: boolean;
  /** 参照を解決できなかった理由 (`path` が null のとき) */
  readonly rejection?: ReferenceRejection;
}

export type IndexedProblem =
  | {
      readonly status: 'ok';
      readonly path: string;
      readonly definition: ProblemDefinition;
      /** 本文・初期コード・ヒント・解答例・ケース・教材の順 */
      readonly parts: readonly ProblemPart[];
    }
  | { readonly status: 'invalid'; readonly path: string; readonly issues: readonly DefinitionIssue[] }
  | { readonly status: 'unreadable'; readonly path: string; readonly message: string };

/** 問題の表示名 (問題定義の `title`、無ければ `id`)。読めない定義はファイル名 */
export function problemName(problem: IndexedProblem): string {
  return problem.status === 'ok'
    ? (problem.definition.title ?? problem.definition.id)
    : workspaceBasename(problem.path);
}

/** 試験定義 1 つ (索引)。読めない定義は理由つきで残す。 */
export type IndexedExam =
  | { readonly status: 'ok'; readonly path: string; readonly definition: ExamDefinition }
  | { readonly status: 'invalid'; readonly path: string; readonly issues: readonly DefinitionIssue[] }
  | { readonly status: 'unreadable'; readonly path: string; readonly message: string };

/** Safe Exam Browser の設定ファイル 1 つ (索引)。読めないものは理由つきで残す */
export type IndexedSeb =
  | { readonly status: 'ok'; readonly path: string; readonly settings: SebDict; readonly configKey: string }
  | { readonly status: 'invalid'; readonly path: string; readonly error: SebFileError }
  | { readonly status: 'unreadable'; readonly path: string; readonly message: string };

function examFromText(path: string, text: string): IndexedExam {
  const parsed = parseExamDefinition(text);
  return parsed.ok
    ? { status: 'ok', path, definition: parsed.value }
    : { status: 'invalid', path, issues: parsed.issues };
}

export interface WorkspaceIndex {
  /** すべてのファイル (一覧の綴り・パス順) */
  readonly files: readonly string[];
  /** すべてのフォルダ (空のものも。パス順) */
  readonly folders: readonly string[];
  /** 問題定義 (パス順) */
  readonly problems: readonly IndexedProblem[];
  /** 試験定義のパス (パス順) */
  readonly exams: readonly string[];
  /** 試験定義の parse 結果 (`exams` と同じ順。開いている文書は保存済みのテキストで読む) */
  readonly examDefinitions: readonly IndexedExam[];
  /** `.seb` と、試験定義が `seb` で指しているファイル (パス順。ADR-1605) */
  readonly sebFiles: readonly IndexedSeb[];
}

export interface WorkspaceDocument {
  readonly path: string;
  /** 最後に読んだ / 保存したテキスト */
  readonly savedText: string;
  /** 今のテキスト */
  readonly text: string;
  readonly dirty: boolean;
  /** 最後にフォルダを読み直したとき、ファイルが消えていた (#1510) */
  readonly missing: boolean;
}

/** UTF-8 のテキストではないファイルを開こうとした */
export class NotTextError extends Error {
  constructor(path: string) {
    super(`Not a UTF-8 text file: ${path}`);
    this.name = 'NotTextError';
  }
}

export type OpenDocumentResult =
  | { readonly ok: true; readonly document: WorkspaceDocument }
  | { readonly ok: false; readonly path: string; readonly cause: unknown };

/** 問題の操作が失敗した理由。 */
export type WorkspaceOpError =
  /** 新しい名前として使えない (`paths.ts` の `nameRejection`) */
  | { readonly kind: 'invalid-name'; readonly name: string; readonly rejection: NameRejection }
  /** 作ろうとしたファイルが既に在る */
  | { readonly kind: 'exists'; readonly path: string }
  /** 問題定義が索引に無い */
  | { readonly kind: 'unknown-problem'; readonly path: string }
  /** 問題定義を文書として開いていて未保存の編集がある (先に保存か読み直しを) */
  | { readonly kind: 'definition-dirty'; readonly path: string }
  /** 問題定義が読めない形 */
  | { readonly kind: 'definition-invalid'; readonly path: string; readonly issues: readonly DefinitionIssue[] }
  /** 初期コード・ケースが既にある、または同じファイルが既にその役割に入っている */
  | { readonly kind: 'already-assigned'; readonly role: AddableRole; readonly path: string }
  /** 要素が問題定義に無い、または外せない (本文) */
  | { readonly kind: 'unknown-part'; readonly reference: string }
  /** 割り当てるファイルがフォルダに無い */
  | { readonly kind: 'missing-file'; readonly path: string }
  | { readonly kind: 'read-failed'; readonly path: string; readonly cause: unknown }
  /** 未保存の編集があるファイルが、画面の外でも変わっている (先に保存して、どちらを残すか選ぶ) */
  | { readonly kind: 'changed-outside'; readonly path: string }
  /** 新しい名前では作れたが、古いファイルを消せなかった */
  | { readonly kind: 'old-remains'; readonly path: string; readonly to: string; readonly cause: unknown }
  | { readonly kind: 'delete-failed'; readonly path: string; readonly cause: unknown }
  /** 中のファイルは動かした・消したが、一覧に出ないファイルが残っていて、フォルダを消せなかった */
  | { readonly kind: 'folder-remains'; readonly path: string; readonly cause: unknown }
  | { readonly kind: 'create-folder-failed'; readonly path: string; readonly cause: unknown }
  /** フォルダを、それ自身の中へ動かそうとした */
  | { readonly kind: 'move-into-itself'; readonly path: string }
  | { readonly kind: 'nothing-to-undo' }
  /** 消したファイルは戻したが、定義が後から変わっていて、参照を戻せなかった */
  | { readonly kind: 'undo-reference'; readonly path: string }
  /** 置き換えの後に中身が変わったファイルは戻さなかった (ほかは戻した) */
  | { readonly kind: 'undo-changed'; readonly paths: readonly string[] }
  /** 書き込みが競合・失敗した (結果をそのまま持つ) */
  | {
      readonly kind: 'write-failed';
      readonly result: Exclude<FolderWriteResult, { status: 'saved' }>;
    };

export type WorkspaceOpResult =
  /** `edited` は、文字の置き換えを取り消したときの、戻したファイルの数 */
  | { readonly ok: true; readonly path: string; readonly edited?: number }
  | { readonly ok: false; readonly error: WorkspaceOpError };

/** 試験定義から書き出し用の問題列を作った結果。 */
export type ExamExportResult =
  /** 未保存の文書がある (書き出さない) */
  | { readonly status: 'dirty'; readonly paths: readonly string[] }
  /** 試験定義がフォルダに無い */
  | { readonly status: 'unknown-exam'; readonly path: string }
  /** 欠損・重複・読めない定義がある */
  | { readonly status: 'invalid'; readonly issues: readonly WorkspaceIssue[] }
  /** 採用した問題か許可言語が 1 つも無い */
  | { readonly status: ExamGap }
  | {
      readonly status: 'ok';
      readonly exam: ExamDefinition;
      readonly problems: ExamBundleProblem[];
      /** 教材 (授業の配布物だけ。#1256)。無ければ空 */
      readonly materials: ClassMaterialInput[];
      /** 試験の `seb` が指す `.seb` の Config Key。指定していなければ null */
      readonly sebConfigKey: string | null;
    };

export type WorkspaceChange =
  | { readonly kind: 'index' }
  /** 文書のテキスト・保存済みのテキストが変わった (開いた・閉じたも含む) */
  | { readonly kind: 'document'; readonly path: string }
  /** ファイルの名前・場所を画面から変えた (#1508)。開いていないファイルでも知らせる */
  | { readonly kind: 'moved'; readonly from: string; readonly to: string }
  /** ファイルを画面から消した (#1508)。開いていないファイルでも知らせる */
  | { readonly kind: 'removed'; readonly path: string };

interface DocumentRecord {
  path: string;
  savedText: string;
  text: string;
  missing: boolean;
}

/** 索引の中身を決めるもの (一覧・定義のテキスト・`.seb` の Config Key・読めなかった理由) が同じか */
function sameIndexSource(
  a: { index: WorkspaceIndex; texts: ReadonlyMap<string, string> },
  b: { index: WorkspaceIndex; texts: ReadonlyMap<string, string> }
): boolean {
  const unreadable = ({ problems, examDefinitions }: WorkspaceIndex): string =>
    JSON.stringify(
      [...problems, ...examDefinitions].flatMap((entry) =>
        entry.status === 'unreadable' ? [[entry.path, entry.message]] : []
      )
    );
  const seb = ({ sebFiles }: WorkspaceIndex): string =>
    JSON.stringify(sebFiles.map(({ path, ...file }) => [path, file.status === 'ok' ? file.configKey : file]));
  const same = (x: readonly string[], y: readonly string[]): boolean =>
    x.length === y.length && x.every((path, i) => path === y[i]);
  return (
    same(a.index.files, b.index.files) &&
    same(a.index.folders, b.index.folders) &&
    a.texts.size === b.texts.size &&
    [...a.texts].every(([path, text]) => b.texts.get(path) === text) &&
    unreadable(a.index) === unreadable(b.index) &&
    seb(a.index) === seb(b.index)
  );
}

function nfc(path: string): string {
  return path.normalize('NFC');
}

/** 同じ名前とみなすかを比べる綴り (大文字と小文字を区別しないフォルダがあるため) */
function nameKey(path: string): string {
  return nfc(path).toLowerCase();
}

function snapshot(record: DocumentRecord): WorkspaceDocument {
  return {
    path: record.path,
    savedText: record.savedText,
    text: record.text,
    dirty: record.text !== record.savedText,
    missing: record.missing,
  };
}

/** 1 つの問題に何個でも持てる役割と、問題定義のキー */
const LIST_KEYS = { hint: 'hints', solution: 'solutions', material: 'materials' } as const;

function without(name: string, ...suffixes: readonly string[]): string {
  const suffix = suffixes.find((end) => end !== '' && name.endsWith(end));
  return suffix === undefined ? name : name.slice(0, -suffix.length);
}

/** 入力された名前から決めた、作る・変える先のパス */
type NamedPath =
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly error: WorkspaceOpError };

/** 中身が索引に載るファイルか */
function isIndexedPath(path: string): boolean {
  return path.endsWith(PROBLEM_DEFINITION_SUFFIX) || path.endsWith(EXAM_DEFINITION_SUFFIX) || isSebPath(path);
}

function fail(error: WorkspaceOpError): WorkspaceOpResult {
  return { ok: false, error };
}

/** 役割の参照から `reference` を外すか、`next` に差し替える差分。外せない (本文)・見つからないなら null */
function referencePatch(
  definition: ProblemDefinition,
  { role, reference }: PartReference,
  next?: string
): ProblemDefinitionPatch | null {
  switch (role) {
    case 'statement':
      return definition.statement === reference && next !== undefined ? { statement: next } : null;
    case 'starter':
    case 'cases':
      return definition[role] === reference ? { [role]: next } : null;
    default: {
      const key = LIST_KEYS[role];
      const current = definition[key] ?? [];
      const at = current.indexOf(reference);
      return at === -1
        ? null
        : { [key]: current.flatMap((item, i) => (i !== at ? [item] : next === undefined ? [] : [next])) };
    }
  }
}

/** 要素を新しいファイルで作るときの中身。ケースは空のケースファイル、それ以外は空 */
function newPartContent(role: ProblemPartRole): string {
  const cases = role === 'cases' ? createCasesDefinitionText([]) : null;
  return cases?.ok ? cases.text : '';
}

/** 索引で読む `.seb` (パス順) */
function sebPaths(
  files: readonly string[],
  exams: readonly IndexedExam[],
  listed: ReadonlyMap<string, string>
): string[] {
  const referenced = exams.flatMap((exam) => {
    if (exam.status !== 'ok' || exam.definition.seb === undefined) return [];
    const resolved = resolveWorkspaceReference(exam.path, exam.definition.seb);
    return resolved.ok ? [listed.get(nfc(resolved.path))] : [];
  });
  return files.filter((path) => isSebPath(path) || referenced.includes(path));
}

export class AuthorWorkspace {
  /** NFC にそろえたパス → 一覧の綴り */
  private listed = new Map<string, string>();
  private currentIndex: WorkspaceIndex = {
    files: [],
    folders: [],
    problems: [],
    exams: [],
    examDefinitions: [],
    sebFiles: [],
  };
  private refreshGeneration = 0;
  /** 一覧の綴り → 今の索引を作るときに読んだ問題定義・試験定義のテキスト */
  private definitionTexts = new Map<string, string>();
  /** 一覧の綴り → 文書 */
  private readonly docs = new Map<string, DocumentRecord>();
  private readonly listeners = new Set<(change: WorkspaceChange) => void>();
  private readonly files: WorkspaceFileOperations;

  constructor(private readonly folder: WorkspaceFolder) {
    this.files = new WorkspaceFileOperations({
      folder,
      index: () => this.currentIndex,
      refresh: () => this.refresh(),
      listedPath: (path) => this.listedPath(path),
      definitionText: (path) => this.definitionText(path),
      document: (path) => this.document(path),
      definitionWritten: (path, text) => this.adoptSavedText(path, text),
      setText: (path, text) => void this.setText(path, text),
      documentMoved: (from, to, text) => this.moveDocument(from, to, text),
      documentRemoved: (path) => {
        this.docs.delete(path);
        this.emit({ kind: 'removed', path });
      },
    });
  }

  get folderName(): string {
    return this.folder.name;
  }

  get index(): WorkspaceIndex {
    return this.currentIndex;
  }

  /** 変更を聞く。返り値で外す */
  onChange(listener: (change: WorkspaceChange) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(change: WorkspaceChange): void {
    for (const listener of this.listeners) listener(change);
  }

  /** パスを一覧の綴りにする (NFC で照合)。一覧に無ければ undefined */
  listedPath(path: string): string | undefined {
    return this.listed.get(nfc(path));
  }

  /** 一覧に在れば一覧の綴り、無ければ渡された綴り */
  private actual(path: string): string {
    return this.listedPath(path) ?? path;
  }

  // ==========================================================================
  // 索引
  // ==========================================================================

  /**
   * フォルダを読み直して、開いている文書と索引を合わせる。何も変わっていなければ知らせない (ウィンドウに戻るたびに
   * 呼ばれるので、画面を無駄に描き直さない。#1510)
   */
  async refresh(): Promise<WorkspaceIndex> {
    const generation = ++this.refreshGeneration;
    const { files, folders } = await this.folder.list();
    await this.syncDocuments();
    const listed = new Map(files.map((file) => [nfc(file), file] as const));
    const texts = new Map<string, string>();
    const problems: IndexedProblem[] = [];
    for (const path of files) {
      if (!path.endsWith(PROBLEM_DEFINITION_SUFFIX)) continue;
      problems.push(await this.indexProblem(path, listed, texts));
    }
    const exams = files.filter((path) => path.endsWith(EXAM_DEFINITION_SUFFIX));
    const examDefinitions: IndexedExam[] = [];
    for (const path of exams) examDefinitions.push(await this.indexExam(path, texts));
    const sebFiles: IndexedSeb[] = [];
    for (const path of sebPaths(files, examDefinitions, listed)) sebFiles.push(await this.indexSeb(path));
    // 後から始まった読み直しが先に終わっていれば、古い結果で上書きしない
    if (generation === this.refreshGeneration) {
      const index: WorkspaceIndex = { files, folders, problems, exams, examDefinitions, sebFiles };
      const same = sameIndexSource({ index: this.currentIndex, texts: this.definitionTexts }, { index, texts });
      this.listed = listed;
      this.definitionTexts = texts;
      this.currentIndex = index;
      if (!same) this.emit({ kind: 'index' });
    }
    return this.currentIndex;
  }

  /** 開いている文書を、フォルダの今の内容に合わせる (ファイルの冒頭の説明。#1510) */
  private async syncDocuments(): Promise<void> {
    for (const record of [...this.docs.values()]) {
      const before = record.savedText;
      let change: FolderFileChange;
      try {
        change = await this.folder.changeSinceRead(record.path);
      } catch {
        continue; // 読めない理由は、開く・保存するときに出る
      }
      // 調べている間に閉じた・保存した文書には触らない
      if (this.docs.get(record.path) !== record || record.savedText !== before) continue;
      let changed = record.missing !== (change.status === 'deleted');
      record.missing = change.status === 'deleted';
      if (change.status === 'modified' && record.text === record.savedText) {
        change.accept();
        changed ||= record.savedText !== change.text;
        record.savedText = change.text;
        record.text = change.text;
      }
      if (changed) this.emit({ kind: 'document', path: record.path });
    }
  }

  /** 問題定義 (一覧の綴りでも NFC でもよい) */
  problem(path: string): IndexedProblem | undefined {
    const key = nfc(path);
    return this.currentIndex.problems.find((problem) => nfc(problem.path) === key);
  }

  /** 試験定義 (一覧の綴りでも NFC でもよい) */
  exam(path: string): IndexedExam | undefined {
    const key = nfc(path);
    return this.currentIndex.examDefinitions.find((exam) => nfc(exam.path) === key);
  }

  /** 試験定義の今の内容。文書として開いていれば、未保存の編集を含む今のテキストを読む */
  currentExam(path: string): IndexedExam | undefined {
    const doc = this.document(path);
    return doc ? examFromText(doc.path, doc.text) : this.exam(path);
  }

  /**
   * 今の索引を作るときに読んだ、問題定義・試験定義のテキスト (保存済みの内容)。索引と同じ版の定義を、フォルダを読み直さずに
   * 比べる・渡すための口 (#1444)。読めなかった定義・定義でないファイルは undefined
   */
  definitionText(path: string): string | undefined {
    return this.definitionTexts.get(this.actual(path));
  }

  private async indexExam(path: string, texts: Map<string, string>): Promise<IndexedExam> {
    let text: string;
    try {
      text = await this.readForIndex(path);
      texts.set(path, text);
    } catch (error) {
      return { status: 'unreadable', path, message: error instanceof Error ? error.message : String(error) };
    }
    return examFromText(path, text);
  }

  private async indexSeb(path: string): Promise<IndexedSeb> {
    try {
      const read = await readSebFile(await this.folder.readBytes(path));
      if (!read.ok) return { status: 'invalid', path, error: read.error };
      return { status: 'ok', path, settings: read.settings, configKey: read.configKey };
    } catch (error) {
      return { status: 'unreadable', path, message: error instanceof Error ? error.message : String(error) };
    }
  }

  private async indexProblem(
    path: string,
    listed: ReadonlyMap<string, string>,
    texts: Map<string, string>
  ): Promise<IndexedProblem> {
    let text: string;
    try {
      text = await this.readForIndex(path);
      texts.set(path, text);
    } catch (error) {
      return { status: 'unreadable', path, message: error instanceof Error ? error.message : String(error) };
    }
    const parsed = parseProblemDefinition(text);
    if (!parsed.ok) return { status: 'invalid', path, issues: parsed.issues };
    const definition = parsed.value;
    const part = (role: ProblemPartRole, reference: string): ProblemPart => {
      const resolved = resolveWorkspaceReference(path, reference);
      if (!resolved.ok) return { role, reference, path: null, exists: false, rejection: resolved.reason };
      const found = listed.get(nfc(resolved.path));
      return { role, reference, path: found ?? resolved.path, exists: found !== undefined };
    };
    const parts: ProblemPart[] = [part('statement', definition.statement)];
    if (definition.starter !== undefined) parts.push(part('starter', definition.starter));
    for (const hint of definition.hints) parts.push(part('hint', hint));
    for (const solution of definition.solutions) parts.push(part('solution', solution));
    if (definition.cases !== undefined) parts.push(part('cases', definition.cases));
    for (const material of definition.materials ?? []) parts.push(part('material', material));
    return { status: 'ok', path, definition, parts };
  }

  /** 索引・書き出し用の読み込み。開いている文書は保存済みのテキストを返す (ファイルの冒頭の説明) */
  private async readForIndex(path: string): Promise<string> {
    const doc = this.docs.get(path);
    if (doc) return doc.savedText;
    return this.folder.readText(path);
  }

  /**
   * 書き出しが読む口 (保存済みの内容だけ)。照合は NFC、在るかは索引で答える。教材 (バイト列) はフォルダのファイルを
   * そのまま読む (書き出しは未保存の文書があれば作らないので、保存済みの内容と同じ)
   */
  reader(): WorkspaceReader {
    return {
      readText: (path) => this.readForIndex(this.actual(path)),
      readBytes: (path) => this.folder.readBytes(this.actual(path)),
      exists: async (path) => this.listedPath(path) !== undefined,
    };
  }

  /**
   * ファイルの今の中身をバイト列で (教材を実行・検証に渡す口。#1256)。未保存の編集がある文書は今のテキストを UTF-8 に
   * したもの、それ以外はフォルダのファイルのバイト列 (テキストとして開いていても、保存済みなら手を加えない)
   */
  readCurrentBytes(path: string): Promise<Uint8Array> {
    return this.previewReader().readBytes(path);
  }

  /** ファイルの今のテキスト (検索が読む口。#1512)。テキストでないファイルは null。開いていないファイルも「読んだ」ことにしない */
  async searchableText(path: string): Promise<string | null> {
    const doc = this.docs.get(this.actual(path));
    return doc ? doc.text : decodeText(await this.readCurrentBytes(path));
  }

  /**
   * ファイルの今のテキスト (教員用の検証が読む口。#799)。開いている文書は今のテキスト (未保存を含む) を返し、
   * フォルダを読み直さない。開いていなければフォルダから読む
   */
  readCurrentText(path: string): Promise<string> {
    return this.previewReader().readText(path);
  }

  /**
   * 学生プレビューが読む口。開いている文書は**未保存の内容** (今のテキスト) を返し、それ以外はファイルを読む。
   * 在るかは索引と開いている文書で答える (索引は `refresh()` の時点のもの)。
   */
  previewReader(): WorkspaceReader {
    return {
      readText: async (path) => {
        const actual = this.actual(path);
        const doc = this.docs.get(actual);
        return doc ? doc.text : this.folder.readText(actual);
      },
      readBytes: async (path) => {
        const actual = this.actual(path);
        const doc = this.docs.get(actual);
        return doc && doc.text !== doc.savedText ? new TextEncoder().encode(doc.text) : this.folder.readBytes(actual);
      },
      exists: async (path) => this.listedPath(path) !== undefined || this.docs.has(this.actual(path)),
    };
  }

  /** 学生プレビュー用: 試験定義の採用問題を、開いている文書の未保存の内容を重ねて変換する */
  previewExam(examPath: string): Promise<ExamBundleBuildResult> {
    return buildExamBundleProblems(this.actual(examPath), this.previewReader());
  }

  /**
   * 書き出し用: 試験定義の採用問題を出題順に配布物の問題列にする。**保存済みの内容だけ**を対象にし、未保存の文書が
   * あれば作らない。索引を読み直してから作る。フォルダには何も書かない。
   */
  async buildExamBundle(examPath: string): Promise<ExamExportResult> {
    const dirty = this.dirtyPaths();
    if (dirty.length > 0) return { status: 'dirty', paths: dirty };
    await this.refresh();
    const path = this.listedPath(examPath);
    if (path === undefined || !path.endsWith(EXAM_DEFINITION_SUFFIX)) return { status: 'unknown-exam', path: examPath };
    const result = await buildExamBundleProblems(path, this.reader());
    if (!result.ok) return { status: 'invalid', issues: result.issues };
    const gap = examGaps(result.exam)[0];
    if (gap) return { status: gap };
    const { exam, problems, materials, sebConfigKey } = result;
    return { status: 'ok', exam, problems, materials, sebConfigKey };
  }

  // ==========================================================================
  // 文書
  // ==========================================================================

  /** ファイルを文書として開く (開いていればそれを返す) */
  async open(path: string): Promise<OpenDocumentResult> {
    const actual = this.actual(path);
    const existing = this.docs.get(actual);
    if (existing) return { ok: true, document: snapshot(existing) };
    let text: string;
    try {
      text = await this.folder.readText(actual);
      if (/[\0\uFFFD]/.test(text)) await this.requireText(actual);
    } catch (cause) {
      return { ok: false, path: actual, cause };
    }
    // 読んでいる間に別の呼び出しが開いていたら、そちらを使う
    const raced = this.docs.get(actual);
    if (raced) return { ok: true, document: snapshot(raced) };
    const record: DocumentRecord = { path: actual, savedText: text, text, missing: false };
    this.docs.set(actual, record);
    this.emit({ kind: 'document', path: actual });
    return { ok: true, document: snapshot(record) };
  }

  /** 画像や別の文字コードのファイルを文字として開くと、保存したときに中身が壊れるので断る (#1509) */
  private async requireText(path: string): Promise<void> {
    if (decodeText(await this.folder.readBytes(path)) === null) throw new NotTextError(path);
  }

  document(path: string): WorkspaceDocument | undefined {
    const record = this.docs.get(this.actual(path));
    return record ? snapshot(record) : undefined;
  }

  documents(): WorkspaceDocument[] {
    return [...this.docs.values()].map(snapshot);
  }

  /** 文書の今のテキストを変える (開いていなければ何もしない) */
  setText(path: string, text: string): WorkspaceDocument | undefined {
    const record = this.docs.get(this.actual(path));
    if (!record) return undefined;
    if (record.text !== text) {
      record.text = text;
      this.emit({ kind: 'document', path: record.path });
    }
    return snapshot(record);
  }

  dirtyPaths(): string[] {
    return [...this.docs.values()].filter((doc) => doc.text !== doc.savedText).map((doc) => doc.path);
  }

  dirtyCount(): number {
    return this.dirtyPaths().length;
  }

  /**
   * 文書を保存する。外部で変わった・消えたファイルは `overwrite` が無ければ書かずに `conflict` を返す。
   * 競合・失敗では今のテキストを残す (未保存のまま)。
   */
  async save(path: string, options: WriteTextOptions = {}): Promise<FolderWriteResult> {
    const record = this.docs.get(this.actual(path));
    if (!record) return { status: 'failed', path, cause: new Error(`not open: ${path}`) };
    // 書いている間に打たれた分は未保存として残す
    const text = record.text;
    const result = await this.folder.writeText(record.path, text, options);
    if (result.status === 'saved') {
      record.savedText = text;
      // 消えていたファイルを書き直したら、一覧にも戻す
      const restored = record.missing;
      record.missing = false;
      this.emit({ kind: 'document', path: record.path });
      if (restored || isIndexedPath(record.path)) await this.refresh();
    }
    return result;
  }

  /** 未保存の文書をすべて保存する (競合・失敗は文書ごとに返し、続く文書も試す) */
  async saveAll(): Promise<FolderWriteResult[]> {
    const results: FolderWriteResult[] = [];
    for (const path of this.dirtyPaths()) results.push(await this.save(path));
    return results;
  }

  /** 手元の編集を捨ててディスクから読み直す */
  async reload(path: string): Promise<OpenDocumentResult> {
    const record = this.docs.get(this.actual(path));
    if (!record) return this.open(path);
    let text: string;
    try {
      text = await this.folder.readText(record.path);
    } catch (cause) {
      return { ok: false, path: record.path, cause };
    }
    record.savedText = text;
    record.text = text;
    record.missing = false;
    this.emit({ kind: 'document', path: record.path });
    if (isIndexedPath(record.path)) await this.refresh();
    return { ok: true, document: snapshot(record) };
  }

  /** 文書を閉じる (未保存の編集は捨てる。確かめるのは呼び出し側) */
  close(path: string): void {
    const actual = this.actual(path);
    if (this.docs.delete(actual)) this.emit({ kind: 'document', path: actual });
  }

  // ==========================================================================
  // 名前の検査 (#1511)。今の索引で決まるので、打っている間にも呼べる
  // ==========================================================================

  /** 新しい問題の、問題定義のパス。本文のファイル名 (`.md`) で打たれても同じ問題にする */
  newProblemPath(name: string): NamedPath {
    const stem = without(name.trim(), PROBLEM_DEFINITION_SUFFIX, '.md');
    const path = `${stem}${PROBLEM_DEFINITION_SUFFIX}`;
    return this.checkName(name, stem, path, [`${stem}.md`, path]);
  }

  newExamPath(name: string): NamedPath {
    const stem = without(name.trim(), EXAM_DEFINITION_SUFFIX);
    const path = `${stem}${EXAM_DEFINITION_SUFFIX}`;
    return this.checkName(name, stem, path, [path]);
  }

  /** 要素の新しいファイル。`name` は問題定義からの相対パス (先頭の `../` は、フォルダの中に収まれば使える) */
  newPartPath(problemPath: string, name: string): NamedPath {
    const typed = name.trim();
    const resolved = resolveWorkspaceReference(problemPath, typed);
    const checked = typed.replace(/^(\.\.\/)+/, '');
    if (!resolved.ok) {
      const rejection = nameRejection(checked) ?? { reason: 'outside' };
      return { ok: false, error: { kind: 'invalid-name', name, rejection } };
    }
    return this.checkName(name, checked, resolved.path, [resolved.path]);
  }

  /** 同じフォルダの中で名前を変えた先。今と同じ名前なら、そのまま使える */
  renamedPath(path: string, name: string): NamedPath {
    const suffix = [PROBLEM_DEFINITION_SUFFIX, EXAM_DEFINITION_SUFFIX].find((end) => path.endsWith(end)) ?? '';
    const stem = without(name.trim(), suffix);
    if (stem.includes('/')) {
      return { ok: false, error: { kind: 'invalid-name', name, rejection: { reason: 'slash' } } };
    }
    const to = `${path.slice(0, path.lastIndexOf('/') + 1)}${stem}${suffix}`;
    return this.checkName(name, stem, to, nfc(to) === nfc(path) ? [] : [to]);
  }

  /** `folder` (根は空文字) の中の、新しいファイル・フォルダのパス。`name` は `a/b` のように途中のフォルダを含めてよい */
  newEntryPath(folder: string, name: string): NamedPath {
    const path = joinPath(folder, name.trim());
    return this.checkName(name, name.trim(), path, [path]);
  }

  /** `typed` (打たれた名前のうち、新しく付ける所) が使え、`files` がまだ無ければ `path` を返す */
  private checkName(name: string, typed: string, path: string, files: readonly string[]): NamedPath {
    const rejection = nameRejection(this.newSegments(typed));
    if (rejection) return { ok: false, error: { kind: 'invalid-name', name, rejection } };
    const found = files.map((file) => this.taken(file)).find((file) => file !== undefined);
    return found === undefined ? { ok: true, path } : { ok: false, error: { kind: 'exists', path: found } };
  }

  /** 既に在るフォルダの名前は確かめない (教員が持ち込んだフォルダの中にも作れるように) */
  private newSegments(typed: string): string {
    const parent = this.currentIndex.folders
      .filter((folder) => typed.startsWith(`${folder}/`))
      .reduce((longest, folder) => (folder.length > longest.length ? folder : longest), '');
    return parent === '' ? typed : typed.slice(parent.length + 1);
  }

  /** 同じ名前のファイルかフォルダ。大文字と小文字だけが違う名前も同じとみなす (Windows と Mac では同じファイルになる) */
  private taken(path: string): string | undefined {
    const key = nameKey(path);
    const { files, folders } = this.currentIndex;
    return [...files, ...folders].find((entry) => nameKey(entry) === key);
  }

  // ==========================================================================
  // 問題の操作
  // ==========================================================================

  /**
   * 問題を作る。`name` はファイル名の語幹 (`a/b` のようにサブフォルダを含めてよい)。`<name>.md` (見出し 1 行の本文) と
   * `<name>.problem.yaml` を作る。どちらかが既に在れば何も作らない。
   */
  async createProblem(name: string): Promise<WorkspaceOpResult> {
    await this.refresh();
    const named = this.newProblemPath(name);
    if (!named.ok) return named;
    const definitionPath = named.path;
    const stem = definitionPath.slice(0, -PROBLEM_DEFINITION_SUFFIX.length);
    const statementPath = `${stem}.md`;
    const base = workspaceBasename(stem);
    const definition = createProblemDefinitionText({
      id: problemIdFromPath(definitionPath),
      statement: `${base}.md`,
      hints: [],
      solutions: [],
    });
    if (!definition.ok) return fail({ kind: 'definition-invalid', path: definitionPath, issues: definition.issues });

    const statement = await this.folder.createFile(statementPath, `# ${base}\n`);
    const statementError = writeFailure(statement);
    if (statementError) return fail(statementError);
    const created = await this.folder.createFile(definitionPath, definition.text);
    const createdError = writeFailure(created);
    await this.refresh();
    if (createdError) return fail(createdError);
    return { ok: true, path: definitionPath };
  }

  /**
   * 試験定義を作る。`name` はファイル名の語幹 (サブフォルダを含めてよい)。`<name>.exam.yaml` を、examId = 名前の語幹・
   * 種類 `exam`・許可言語 `c`・問題なしで作る。既に在れば何も作らない。
   */
  async createExam(name: string): Promise<WorkspaceOpResult> {
    await this.refresh();
    const named = this.newExamPath(name);
    if (!named.ok) return named;
    const { path } = named;
    const definition = createExamDefinitionText({
      examId: workspaceBasename(path).slice(0, -EXAM_DEFINITION_SUFFIX.length),
      kind: 'exam',
      languages: ['c'],
      problems: [],
    });
    if (!definition.ok) return fail({ kind: 'definition-invalid', path, issues: definition.issues });
    const created = await this.folder.createFile(path, definition.text);
    const error = writeFailure(created);
    await this.refresh();
    if (error) return fail(error);
    return { ok: true, path };
  }

  /**
   * 問題に要素を新しいファイルで足す。`name` は問題定義のあるフォルダからの相対パス。ケースは空のケースファイル、
   * それ以外は空のファイルを作り、問題定義を書き戻して保存する。初期コードとケースは 1 つまで。
   */
  async addPart(problemPath: string, role: AddableRole, name: string): Promise<WorkspaceOpResult> {
    const context = await this.definitionContext(problemPath);
    if (!context.ok) return context;
    const capacity = this.checkCapacity(context.value, role);
    if (capacity) return fail(capacity);

    const named = this.newPartPath(context.value.path, name);
    if (!named.ok) return named;
    const target = named.path;

    const created = await this.folder.createFile(target, newPartContent(role));
    const createdError = writeFailure(created);
    if (createdError) return fail(createdError);

    const reference = relativeWorkspaceReference(context.value.path, target);
    const written = await this.writeDefinition(context.value, role, reference);
    if (!written.ok) {
      await this.refresh();
      return written;
    }
    return { ok: true, path: target };
  }

  /** フォルダに在るファイルを問題の要素に割り当てる (問題定義から見た相対パスを書く) */
  async assignPart(problemPath: string, role: AddableRole, targetPath: string): Promise<WorkspaceOpResult> {
    const context = await this.definitionContext(problemPath);
    if (!context.ok) return context;
    const target = this.listedPath(targetPath);
    if (target === undefined) return fail({ kind: 'missing-file', path: targetPath });
    const capacity = this.checkCapacity(context.value, role);
    if (capacity) return fail(capacity);
    if (role === 'hint' || role === 'solution' || role === 'material') {
      const current = context.value.definition[LIST_KEYS[role]] ?? [];
      const already = current.some((reference) => {
        const resolved = resolveWorkspaceReference(context.value.path, reference);
        return resolved.ok && nfc(resolved.path) === nfc(target);
      });
      if (already) return fail({ kind: 'already-assigned', role, path: target });
    }
    const reference = relativeWorkspaceReference(context.value.path, target);
    const written = await this.writeDefinition(context.value, role, reference);
    return written.ok ? { ok: true, path: target } : written;
  }

  /** 問題の表示名を変える。空なら `title` を消す (一覧には `id` が出る)。`id` は変えない (ADR-0051 の決定 3) */
  async setTitle(problemPath: string, title: string): Promise<WorkspaceOpResult> {
    const context = await this.definitionContext(problemPath);
    if (!context.ok) return context;
    return this.writePatch(context.value, { title: title.trim() || undefined });
  }

  // ==========================================================================
  // ファイルの操作 (#1508)
  // ==========================================================================

  /**
   * 同じフォルダの中でファイルの名前を変え、参照している定義も直す。定義ファイルの接尾辞が無ければ足す (外れると一覧から
   * 消えるため)
   */
  async renameFile(path: string, name: string): Promise<WorkspaceOpResult> {
    const named = this.renamedPath(path, name);
    return named.ok ? this.moveFiles([{ from: path, to: named.path }]) : named;
  }

  moveFiles(moves: readonly FileMove[], folders: readonly FileMove[] = []): Promise<WorkspaceOpResult> {
    return this.files.move(moves, folders);
  }

  /** フォルダの名前を変える。中のファイルを参照している定義も直す */
  async renameFolder(path: string, name: string): Promise<WorkspaceOpResult> {
    const named = this.renamedPath(path, name);
    return named.ok ? this.moveFiles(this.movesUnder(path, named.path), [{ from: path, to: named.path }]) : named;
  }

  /**
   * ファイル・フォルダを別のフォルダ (根は空文字) へ動かす (#1509)。問題定義は、同じフォルダにあってその問題だけが使っている
   * ファイルと一緒に動く。もうそのフォルダに在るものは動かさず、1 つでも動かせないものがあれば何も動かさない
   */
  async moveInto(paths: readonly string[], folder: string): Promise<WorkspaceOpResult> {
    await this.refresh();
    const moves = new Map<string, FileMove>();
    const folders: FileMove[] = [];
    for (const path of outermostPaths(paths)) {
      if (folder === parentPath(path)) continue;
      const isFolder = this.currentIndex.folders.includes(path);
      if (isFolder && `${folder}/`.startsWith(`${path}/`)) return fail({ kind: 'move-into-itself', path });
      const to = joinPath(folder, workspaceBasename(path));
      if (isFolder) folders.push({ from: path, to });
      const entry = isFolder
        ? this.movesUnder(path, to)
        : entryFiles(this.currentIndex, path).map((from) => ({ from, to: joinPath(folder, workspaceBasename(from)) }));
      for (const move of entry) moves.set(move.from, move);
    }
    // 既に在るものだけでなく、動かすものどうしの名前も重ならないか
    const names = new Set<string>();
    for (const { to } of [...folders, ...moves.values()]) {
      if (parentPath(to) !== folder) continue;
      const found = this.taken(to) ?? (names.has(nameKey(to)) ? to : undefined);
      if (found !== undefined) return fail({ kind: 'exists', path: found });
      names.add(nameKey(to));
    }
    if (moves.size === 0 && folders.length === 0) return { ok: true, path: paths[0] ?? '' };
    return this.moveFiles([...moves.values()], folders);
  }

  /** フォルダの中のファイルの、新しい場所 */
  private movesUnder(from: string, to: string): FileMove[] {
    return this.currentIndex.files
      .filter((file) => file.startsWith(`${from}/`))
      .map((file) => ({ from: file, to: `${to}${file.slice(from.length)}` }));
  }

  /**
   * ファイル・フォルダを `folder` に複製する (#1509)。名前が重なれば VS Code と同じく ` copy` を付ける。問題と試験の `id` は、
   * フォルダの中のほかの定義と重ならない値にする。複数なら順に複製し、失敗したら、そこで止める
   */
  async copyInto(paths: readonly string[], folder: string): Promise<WorkspaceOpResult> {
    await this.refresh();
    const { currentIndex } = this;
    // 問題と一緒に複製されるファイルを、もう 1 度複製しない
    const sources = outermostPaths(paths).filter(
      (path, _, all) => !all.some((other) => other !== path && entryFiles(currentIndex, other).includes(path))
    );
    let first: WorkspaceOpResult | undefined;
    for (const path of sources) {
      const plan = planCopy({
        index: this.currentIndex,
        definitionText: (file) => this.definitionText(file),
        isTaken: (file) => this.taken(file) !== undefined,
        path,
        folder,
      });
      const result = plan.ok ? await this.files.copy(plan.files, plan.folders, plan.path) : fail(plan.error);
      if (!result.ok) return result;
      first ??= result;
    }
    return first ?? { ok: true, path: folder };
  }

  /** 新しいファイルを作る。問題定義・試験定義の名前なら、その問題・試験を作る */
  async createFileIn(folder: string, name: string): Promise<WorkspaceOpResult> {
    await this.refresh();
    const named = this.newEntryPath(folder, name);
    if (!named.ok) return named;
    const { path } = named;
    if (path.endsWith(PROBLEM_DEFINITION_SUFFIX)) return this.createProblem(path);
    if (path.endsWith(EXAM_DEFINITION_SUFFIX)) return this.createExam(path);
    const error = writeFailure(
      await this.folder.createFile(path, newPartContent(path.endsWith('.cases.yaml') ? 'cases' : 'material'))
    );
    await this.refresh();
    return error ? fail(error) : { ok: true, path };
  }

  async createFolderIn(folder: string, name: string): Promise<WorkspaceOpResult> {
    await this.refresh();
    const named = this.newEntryPath(folder, name);
    if (!named.ok) return named;
    const created = await this.folder.createFolder(named.path);
    await this.refresh();
    if (created.status === 'failed') {
      return fail({ kind: 'create-folder-failed', path: named.path, cause: created.cause });
    }
    return { ok: true, path: named.path };
  }

  /** 取り込むと置き換わる、既に在るファイル */
  importConflicts(folder: string, names: readonly string[]): string[] {
    return names.flatMap((name) => this.listedPath(joinPath(folder, name)) ?? []);
  }

  /**
   * 画面の外から落としたファイルをフォルダにコピーする (#1509)。既に在るファイルは置き換える (確かめるのは呼び出し側)。
   * 使えない名前が 1 つでもあれば、何も書かない
   */
  async importFiles(
    folder: string,
    files: readonly { readonly path: string; readonly content: Uint8Array }[]
  ): Promise<WorkspaceOpResult> {
    await this.refresh();
    for (const { path } of files) {
      const rejection = this.listedPath(joinPath(folder, path)) === undefined ? nameRejection(path) : null;
      if (rejection) return fail({ kind: 'invalid-name', name: path, rejection });
    }
    let error: WorkspaceOpError | null = null;
    for (const { path, content } of files) {
      const target = joinPath(folder, path);
      const existing = this.listedPath(target);
      error = writeFailure(
        existing === undefined
          ? await this.folder.createFile(target, content)
          : await this.folder.replaceFile(existing, content)
      );
      if (error) break;
    }
    await this.refresh();
    return error ? fail(error) : { ok: true, path: joinPath(folder, files[0]?.path ?? '') };
  }

  /**
   * ファイルと、フォルダ (中のファイルごと) を消す。`parts` は、問題から参照も外す要素 (その問題も一緒に消すなら何もしない)。
   * 他の定義の参照はそのまま残り、欠損として出る。`parts` だけを渡すと、ファイルを残して問題から外す (本文は外せない)
   */
  async deleteEntries(
    files: readonly string[],
    parts: readonly PartReference[] = [],
    folders: readonly string[] = []
  ): Promise<WorkspaceOpResult> {
    await this.refresh();
    const roots = outermostPaths(folders);
    const inside = this.currentIndex.files.filter((file) => roots.some((root) => file.startsWith(`${root}/`)));
    const paths = [...new Set([...inside, ...files])];
    const edits = await this.detachEdits(parts.filter(({ problem }) => !paths.includes(problem)));
    return edits.ok ? this.files.remove(paths, edits.value, roots) : edits;
  }

  /** 要素の参照先を、フォルダに在る別のファイルに替える */
  async replacePart(part: PartReference, targetPath: string): Promise<WorkspaceOpResult> {
    const context = await this.definitionContext(part.problem);
    if (!context.ok) return context;
    const target = this.listedPath(targetPath);
    if (target === undefined) return fail({ kind: 'missing-file', path: targetPath });
    const next = relativeWorkspaceReference(context.value.path, target);
    const patch = referencePatch(context.value.definition, part, next);
    if (!patch) return fail({ kind: 'unknown-part', reference: part.reference });
    const written = await this.writePatch(context.value, patch);
    return written.ok ? { ok: true, path: target } : written;
  }

  /** 参照先の無い要素のファイルを、参照の綴りのまま作る */
  async createMissingPart(part: PartReference): Promise<WorkspaceOpResult> {
    const resolved = resolveWorkspaceReference(part.problem, part.reference);
    const outside = { reason: 'outside' as const };
    if (!resolved.ok) return fail({ kind: 'invalid-name', name: part.reference, rejection: outside });
    // 問題定義のあるフォルダの名前は、既に在るものなので見ない
    const rejection = nameRejection(relativeWorkspaceReference(part.problem, resolved.path).replace(/^(\.\.\/)+/, ''));
    if (rejection) return fail({ kind: 'invalid-name', name: part.reference, rejection });
    const error = writeFailure(await this.folder.createFile(resolved.path, newPartContent(part.role)));
    await this.refresh();
    return error ? fail(error) : { ok: true, path: resolved.path };
  }

  /** ファイルの中の文字を置き換える (#1577)。未保存の編集がある文書は、開いている文書だけを直して保存しない */
  replaceText(paths: readonly string[], edit: (text: string) => TextReplacement): Promise<ReplaceTextResult> {
    return this.files.replaceText(paths, edit);
  }

  /** 取り消せる操作 (名前の変更・移動・削除・取り外し・置き換え) があるか */
  get canUndo(): boolean {
    return this.files.canUndo;
  }

  undo(): Promise<WorkspaceOpResult> {
    return this.files.undo();
  }

  /** 要素を外した後の問題定義。同じ問題の要素が複数あれば、1 つの書き換えにまとめる */
  private async detachEdits(
    parts: readonly PartReference[]
  ): Promise<{ ok: true; value: DefinitionEdit[] } | { ok: false; error: WorkspaceOpError }> {
    const edits: DefinitionEdit[] = [];
    for (const problem of new Set(parts.map((part) => part.problem))) {
      const context = await this.definitionContext(problem);
      if (!context.ok) return context;
      const { path, text } = context.value;
      let { definition } = context.value;
      let after = text;
      for (const part of parts.filter((other) => other.problem === problem)) {
        const patch = referencePatch(definition, part);
        if (!patch) return { ok: false, error: { kind: 'unknown-part', reference: part.reference } };
        const updated = updateProblemDefinitionText(after, patch);
        if (!updated.ok) return { ok: false, error: { kind: 'definition-invalid', path, issues: updated.issues } };
        after = updated.text;
        definition = { ...definition, ...patch } as ProblemDefinition;
      }
      edits.push({ path, before: text, after });
    }
    return { ok: true, value: edits };
  }

  private moveDocument(from: string, to: string, text: string | undefined): void {
    const record = this.docs.get(from);
    if (record) {
      this.docs.delete(from);
      record.path = to;
      this.docs.set(to, record);
    }
    this.emit({ kind: 'moved', from, to });
    if (text !== undefined) this.adoptSavedText(to, text);
  }

  /** 定義をフォルダに書いたあと、開いている文書を合わせる。書いている間に打たれた分は、未保存として残す */
  private adoptSavedText(path: string, text: string): void {
    const record = this.docs.get(path);
    if (!record) return;
    if (record.text === record.savedText) record.text = text;
    record.savedText = text;
    this.emit({ kind: 'document', path });
  }

  private checkCapacity(context: DefinitionContext, role: AddableRole): WorkspaceOpError | null {
    if (role === 'starter' && context.definition.starter !== undefined) {
      return { kind: 'already-assigned', role, path: context.path };
    }
    if (role === 'cases' && context.definition.cases !== undefined) {
      return { kind: 'already-assigned', role, path: context.path };
    }
    return null;
  }

  /** ディスクの今の問題定義を読む。文書として開いていて未保存なら止める */
  private async definitionContext(
    problemPath: string
  ): Promise<{ ok: true; value: DefinitionContext } | { ok: false; error: WorkspaceOpError }> {
    const path = this.listedPath(problemPath);
    if (path === undefined || !path.endsWith(PROBLEM_DEFINITION_SUFFIX)) {
      return { ok: false, error: { kind: 'unknown-problem', path: problemPath } };
    }
    if (this.isDirty(path)) return { ok: false, error: { kind: 'definition-dirty', path } };
    let text: string;
    try {
      text = await this.folder.readText(path);
    } catch (cause) {
      return { ok: false, error: { kind: 'read-failed', path, cause } };
    }
    const parsed = parseProblemDefinition(text);
    if (!parsed.ok) return { ok: false, error: { kind: 'definition-invalid', path, issues: parsed.issues } };
    return { ok: true, value: { path, text, definition: parsed.value } };
  }

  private isDirty(path: string): boolean {
    const record = this.docs.get(path);
    return record !== undefined && record.text !== record.savedText;
  }

  /** 問題定義に参照を 1 つ足して保存する */
  private writeDefinition(
    context: DefinitionContext,
    role: AddableRole,
    reference: string
  ): Promise<WorkspaceOpResult> {
    const { definition } = context;
    const patch: ProblemDefinitionPatch =
      role === 'starter' || role === 'cases'
        ? { [role]: reference }
        : { [LIST_KEYS[role]]: [...(definition[LIST_KEYS[role]] ?? []), reference] };
    return this.writePatch(context, patch);
  }

  /** 問題定義に差分を当てて保存する。開いている定義の文書も新しい内容に合わせる */
  private async writePatch(context: DefinitionContext, patch: ProblemDefinitionPatch): Promise<WorkspaceOpResult> {
    const updated = updateProblemDefinitionText(context.text, patch);
    if (!updated.ok) return fail({ kind: 'definition-invalid', path: context.path, issues: updated.issues });
    // 読んでから書くまでの間に定義の文書が編集されていたら書かない
    if (this.isDirty(context.path)) return fail({ kind: 'definition-dirty', path: context.path });
    const result = await this.folder.writeText(context.path, updated.text);
    const error = writeFailure(result);
    if (error) return fail(error);
    this.adoptSavedText(context.path, updated.text);
    await this.refresh();
    return { ok: true, path: context.path };
  }
}

/** 問題の要素 1 つ (問題定義に書かれた参照) */
export interface PartReference {
  /** 問題定義のパス */
  readonly problem: string;
  readonly role: ProblemPartRole;
  /** 定義ファイルに書かれたままの参照 */
  readonly reference: string;
}

interface DefinitionContext {
  /** 一覧の綴り */
  readonly path: string;
  readonly text: string;
  readonly definition: ProblemDefinition;
}
