/**
 * 提出物 (ZIP・proof の JSON 単体・フォルダのファイルの列) を 1 回だけ読む (#1254 / ADR-0054 §1)。
 *
 * - ZIP の読み込みも展開の予算も、1 つの入力につき 1 つ。proof・同梱ソース・画像の選び方は shared の `SubmissionEntries` の
 *   関数が持ち、ZIP とフォルダで同じものを通す (ここに選び方を書き起こさない)
 * - 読めなければ、機械用のコードを持つ `SubmissionReadError` で reject する。中断だけは `signal.reason` で reject する
 * - 検証はしない (`submission.ts`)
 */

import {
  MAX_ZIP_ENTRIES,
  MAX_ZIP_TOTAL_UNCOMPRESSED,
  ZipBudgetExceededError,
  ZipEntryLimitExceededError,
  ZipExtractionBudget,
  fileSubmissionEntries,
  loadZipWithinLimits,
  readClassAttachmentFiles,
  readScreenshotArtifacts,
  readSubmissionProofs,
  readSubmissionSources,
  submissionEntryFilter,
  zipSubmissionEntries,
  type ScreenshotArtifacts,
  type SubmissionEntries,
} from '@typedcode/shared';
import { assertLimits } from './context.js';
import type {
  SubmissionFile,
  SubmissionInput,
  SubmissionReadErrorCode,
  SubmissionReadOptions,
  UnreadableFileCode,
} from './types.js';

/**
 * 提出物を読めなかった。`code` が機械用の理由で、`message` は固定の英文。元のエラー (shared の `ZipBudgetExceededError`・
 * JSZip や `JSON.parse` のエラー) があれば `cause` に持つ。`cause` の文は入力の中の文字列を含みうる (未信頼)
 */
export class SubmissionReadError extends Error {
  readonly code: SubmissionReadErrorCode;

  constructor(code: SubmissionReadErrorCode, options?: ErrorOptions) {
    super(`The submission cannot be read: ${code}`, options);
    this.name = 'SubmissionReadError';
    this.code = code;
  }
}

/** 提出物の中の proof 1 件 */
export interface SubmissionProof {
  /** 提出物の中のパス (未信頼)。JSON 単体には付かない */
  readonly path?: string;
  /** JSON.parse した proof。検証前の値で、型を信じない */
  readonly proof: unknown;
}

/** 提出物の中の授業の一覧 (`attachments.json`。ADR-0715 / #1258) 1 つ */
export interface SubmissionClassAttachments {
  /** 提出物の中のパス (未信頼) */
  readonly path: string;
  /** JSON.parse した一覧。検証前の値で、JSON として読めなければ null (形は shared の `checkClassAttachments` が確かめる) */
  readonly manifest: unknown;
}

interface SubmissionContent {
  kind: 'zip' | 'files' | 'json';
  proofs: SubmissionProof[];
  unreadable: Array<{ path: string; code: UnreadableFileCode }>;
  sources: SubmissionFile[];
  classAttachments: SubmissionClassAttachments[];
  screenshots: ScreenshotArtifacts | null;
}

/**
 * 読み終わった提出物。`readSubmission` だけが作る (`verifySubmission` は、ほかで組んだ同じ形の object を受けない:
 * 読めなかった証明を落とした中身を、読んだ提出物として渡せてしまう)。中身は検証前の値。
 */
export class SubmissionContainer {
  readonly #screenshots: ScreenshotArtifacts | null;
  /** 入力の種類。`json` は proof の JSON 単体で、同梱ソースも画像も持てない */
  readonly kind: 'zip' | 'files' | 'json';
  /** 証明として読めたファイル (パスの昇順) */
  readonly proofs: readonly SubmissionProof[];
  /** 証明の名前なのに、証明として読めなかったファイル (パスの昇順) */
  readonly unreadable: ReadonlyArray<{ readonly path: string; readonly code: UnreadableFileCode }>;
  /** 同梱ソースの候補 (パスの昇順)。`bytes` は復号も正規化もしていない生のバイト列 */
  readonly sources: readonly Readonly<SubmissionFile>[];
  /**
   * 授業の一覧 (パスの昇順)。検証には使わない: `.tcclass` の原本との照合 (shared の `checkClassAttachments`) は参考の表示で、
   * 結論を変えない。JSON 単体には無い
   */
  readonly classAttachments: readonly SubmissionClassAttachments[];

  constructor(content: SubmissionContent) {
    this.kind = content.kind;
    this.proofs = Object.freeze(content.proofs.map((proof) => Object.freeze(proof)));
    this.unreadable = Object.freeze(content.unreadable.map((file) => Object.freeze(file)));
    this.sources = Object.freeze(content.sources.map((file) => Object.freeze(file)));
    this.classAttachments = Object.freeze(content.classAttachments.map((file) => Object.freeze(file)));
    this.#screenshots = content.screenshots;
    Object.freeze(this);
  }

  /** `readSubmission` が作ったものか (形ではなく、実体で見分ける) */
  static is(value: unknown): value is SubmissionContainer {
    return typeof value === 'object' && value !== null && #screenshots in value;
  }

  /** 画像の一覧と本体 (`submission.ts` の照合だけが使う。公開の型には出さない) */
  static screenshotsOf(container: SubmissionContainer): ScreenshotArtifacts | null {
    return container.#screenshots;
  }
}

/** ZIP の印 (ローカルヘッダ・空の ZIP の終端・分割 ZIP のどれも `PK` で始まる)。JSON はこの並びで始まらない */
function startsLikeZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

/** フォルダの入力の形を確かめ、パスで引けるようにする。重複を黙って片方に決めない (落とした proof が未検証のまま通る) */
function indexFiles(files: readonly SubmissionFile[]): Map<string, Uint8Array> {
  const byPath = new Map<string, Uint8Array>();
  for (const file of files) {
    if (typeof file?.path !== 'string' || !(file.bytes instanceof Uint8Array)) {
      throw new TypeError('readSubmission: every file must have a path string and bytes as a Uint8Array');
    }
    if (byPath.has(file.path)) throw new TypeError('readSubmission: the file paths must be unique');
    byPath.set(file.path, file.bytes);
  }
  return byPath;
}

/**
 * proof の JSON 単体を読む。受ける条件は verify-cli の `.json` の入力と同じ: `proof` と `typingProofHash` のどちらかが無ければ
 * 証明の形でない。BOM を落とさないのも同じ (`JSON.parse` が拒む)
 */
function readSingleProof(bytes: Uint8Array): SubmissionContainer {
  let proof: unknown;
  try {
    proof = JSON.parse(new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes));
  } catch (cause) {
    throw new SubmissionReadError('invalid-json', { cause });
  }
  const claim = proof as { proof?: unknown; typingProofHash?: unknown } | null;
  if (!claim?.proof || !claim.typingProofHash) throw new SubmissionReadError('not-a-proof');
  return new SubmissionContainer({
    kind: 'json',
    proofs: [{ proof }],
    unreadable: [],
    sources: [],
    classAttachments: [],
    screenshots: null,
  });
}

/** ZIP・フォルダの proof・同梱ソース・画像を、同じファイルの列 (= 同じ予算) から読む */
async function readEntries(kind: 'zip' | 'files', entries: SubmissionEntries): Promise<SubmissionContainer> {
  const { proofs, failures } = await readSubmissionProofs(entries);
  if (proofs.length === 0 && failures.length === 0) throw new SubmissionReadError('no-proof');
  return new SubmissionContainer({
    kind,
    proofs: proofs.map(({ filename, proof }) => ({ path: filename, proof })),
    unreadable: failures.map(({ filename, reason }) => ({ path: filename, code: reason })),
    sources: await readSubmissionSources(entries),
    classAttachments: await readClassAttachmentFiles(entries),
    screenshots: await readScreenshotArtifacts(entries),
  });
}

/** 読み込みの途中のエラーにコードを付ける。上限の超過でも proof の欠けでもなければ、ZIP として壊れている */
function toReadError(cause: unknown): SubmissionReadError {
  if (cause instanceof SubmissionReadError) return cause;
  if (cause instanceof ZipEntryLimitExceededError) return new SubmissionReadError('max-entries-exceeded', { cause });
  if (cause instanceof ZipBudgetExceededError) return new SubmissionReadError('max-total-bytes-exceeded', { cause });
  return new SubmissionReadError('invalid-zip', { cause });
}

/**
 * 表示だけのために読むファイルを、提出物と同じ予算で読む (`legacy-view` の `readSubmissionWithDetail`。#1264)。
 * 予算の超過と中断は提出物ごと読めない扱いにする。それ以外の読み取りの失敗 (壊れたエントリ) はそのファイルだけを飛ばす:
 * 表示だけのファイルは `readSubmission` が読まないので、読めなくても提出物の結論 (`verifySubmission`) は変わらない
 */
async function readShownFiles(
  entries: SubmissionEntries,
  paths: readonly string[],
  include: (path: string) => boolean,
  signal: AbortSignal | undefined
): Promise<SubmissionFile[]> {
  const shown: SubmissionFile[] = [];
  for (const path of paths) {
    if (!include(path)) continue;
    try {
      shown.push({ path, bytes: await entries.read(path) });
    } catch (error) {
      if (error instanceof ZipBudgetExceededError || signal?.aborted) throw error;
    }
  }
  return shown;
}

/** 提出物の読み込みの結果 (`readSubmissionDetail`)。表示だけのファイルを読まないときは、`paths` と `files` は空 */
export type SubmissionReadDetail = {
  /**
   * 提出物として読むファイル (shared の `submissionEntryFilter` を通ったもの) のパス。ZIP はエントリの並び (中央ディレクトリの順)、
   * フォルダは入力の順。JSON 単体と、ファイルの並びまで読めなかった入力は空
   */
  paths: string[];
  /** `include` が選んだファイル (`paths` の順)。本体は復号していない生のバイト列 */
  files: SubmissionFile[];
} & (
  | { status: 'readable'; container: SubmissionContainer }
  /** 読めなかった。証明が 1 件も無い (`no-proof`) ZIP・フォルダでも、`paths` と `files` は読む */
  | { status: 'unreadable'; error: SubmissionReadError }
);

/**
 * 提出物を読む (`readSubmission` の本体)。読めなければ `status: 'unreadable'` を返し、中断と呼び出し側の誤りだけで reject する。
 *
 * `include` を渡すと、proof・同梱ソース・画像を読んだ後で、同じファイルの列 (= 同じ ZIP の読み込みと同じ予算) から、`include` が
 * 選んだファイルも読む (`legacy-view` の `readSubmissionWithDetail`)。渡さなければ `readSubmission` と同じものしか読まない。
 */
export async function readSubmissionDetail(
  input: SubmissionInput,
  options: SubmissionReadOptions = {},
  include?: (path: string) => boolean,
  caller = 'readSubmission'
): Promise<SubmissionReadDetail> {
  const { limits, signal } = options;
  assertLimits(limits, caller);
  const isFiles = Array.isArray(input);
  if (!isFiles && !(input instanceof Uint8Array)) {
    throw new TypeError(`${caller}: the input must be a Uint8Array or an array of files`);
  }
  const files = isFiles ? indexFiles(input) : undefined;
  signal?.throwIfAborted();

  const maxEntries = limits?.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxTotalBytes = limits?.maxTotalBytes ?? MAX_ZIP_TOTAL_UNCOMPRESSED;
  const bytes = input as Uint8Array;
  if (!files && !startsLikeZip(bytes)) {
    // 同期で読み切るので、中断は上で見た 1 回だけ (読んでいる間に変わらない)
    if (bytes.length > maxTotalBytes) {
      return { status: 'unreadable', error: new SubmissionReadError('max-total-bytes-exceeded'), paths: [], files: [] };
    }
    try {
      return { status: 'readable', container: readSingleProof(bytes), paths: [], files: [] };
    } catch (error) {
      return { status: 'unreadable', error: error as SubmissionReadError, paths: [], files: [] };
    }
  }

  const budget = new ZipExtractionBudget(maxTotalBytes);
  try {
    const entries = files
      ? fileSubmissionEntries(files, budget, { maxEntries, maxTotalBytes })
      : zipSubmissionEntries(await loadZipWithinLimits(bytes, { maxEntries, maxTotalBytes }), budget);
    const submission: SubmissionEntries = {
      paths: entries.paths,
      read: async (path) => {
        signal?.throwIfAborted();
        return entries.read(path);
      },
    };
    let read: { container: SubmissionContainer } | { error: SubmissionReadError };
    try {
      read = { container: await readEntries(files ? 'files' : 'zip', submission) };
    } catch (error) {
      // 証明の無い提出物も、表示だけのファイルは読む (同梱ソースを開けるように)
      if (!(include && error instanceof SubmissionReadError)) throw error;
      read = { error };
    }
    const paths = include ? [...submission.paths].filter(submissionEntryFilter(submission.paths)) : [];
    const shown = include ? await readShownFiles(submission, paths, include, signal) : [];
    // 画像の一覧を読むときの失敗は「壊れた一覧」に倒れる (`readScreenshotArtifacts`)。超過と中断はここで拾う
    if (budget.used > budget.limit) throw new SubmissionReadError('max-total-bytes-exceeded');
    signal?.throwIfAborted();
    return 'container' in read
      ? { status: 'readable', container: read.container, paths, files: shown }
      : { status: 'unreadable', error: read.error, paths, files: shown };
  } catch (error) {
    signal?.throwIfAborted();
    return { status: 'unreadable', error: toReadError(error), paths: [], files: [] };
  }
}

/**
 * 提出物を読む。ZIP か JSON かは、拡張子ではなく中身の先頭で見分ける。
 *
 * 読めなければ `SubmissionReadError`、中断されたら `signal.reason` で reject する。ZIP は 1 ファイルごとに中断を見る
 * (フォルダと JSON 単体は中身がもうメモリにあり、途中で次の task へ譲らないので、外からの中断は読み終わった後に効く)。
 * 入力の形が違う・上限が 0 以上の整数でないのは呼び出し側の誤りで、`TypeError` になる。
 */
export async function readSubmission(
  input: SubmissionInput,
  options: SubmissionReadOptions = {}
): Promise<SubmissionContainer> {
  const read = await readSubmissionDetail(input, options);
  if (read.status === 'unreadable') throw read.error;
  return read.container;
}
