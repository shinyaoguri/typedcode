/**
 * submissionReading - 提出物 (ZIP・JSON 単体・フォルダのファイルの一覧) を verifier で 1 回だけ読み、一覧とタブの表示に要るものを
 * 取り出す (#1264 / #1281)。
 *
 * 検証 Web の Worker (`workers/verificationWorkerCore.ts`) が呼ぶ。読み込みは `@typedcode/verifier/legacy-view` の
 * `readSubmissionWithDetail` で、verify-cli と同じ `readSubmission` の 1 回の読み込み・1 つの展開予算に、表示だけのファイル
 * (問題文・画像・manifest など) も載せる。返す `container` は Worker に残して proof ごとの検証 (`verifySubmissionFileWithDetail`)
 * に使い、`reading` (構造化複製できる値だけ) をメインスレッドへ送る。
 *
 * 同梱ソースの照合と画像の照合は verifier が出す (`checkSubmissionWithDetail`)。ここでは結論を作らない
 * (verify/AGENTS.md の不変条件: shared・verifier の検証ロジックを再実装しない)。
 *
 * ZIP と JSON 単体の形式は拡張子で決める (切り替え前の Web と verify-cli と同じ)。中身の形式が拡張子と違えば、verify-cli と同じ文言で読めない扱いにする。
 */

import { MAX_ZIP_TOTAL_UNCOMPRESSED, loadZipWithinLimits } from '@typedcode/shared';
import type { ScreenshotEntryCheck, SubmissionReport } from '@typedcode/shared';
import type {
  SubmissionClassAttachments,
  SubmissionContainer,
  SubmissionInput,
  SubmissionReadErrorCode,
  SubmissionReadLimits,
  UnreadableFileCode,
} from '@typedcode/verifier';
import {
  checkSubmissionWithDetail,
  readSubmissionWithDetail,
  screenshotArtifactsOf,
  type SubmissionReadDetail,
} from '@typedcode/verifier/legacy-view';
import { isBinaryFile, isImageFile } from './fileUtils.js';

/** 提出物の形式。ZIP と JSON 単体は拡張子で決める。`files` はフォルダに直接あるファイルの一覧 (#1281) */
export type SubmissionFormat = 'zip' | 'json' | 'files';

/** 表示のために読んだファイル。本体は復号していないバイト列 (同梱ソースの照合と同じくバイト単位で扱えるように) */
export interface SubmissionReadingFile {
  path: string;
  bytes: Uint8Array;
}

/** 読めた提出物。`proofs`・`unreadable` は verifier の `container` の写しで、proof の行はこれで決める */
export interface ReadableSubmissionReading {
  status: 'readable';
  kind: SubmissionFormat;
  /** `container.proofs` のパス (同じ順。`SubmissionRef.index` はこの位置)。JSON 単体には `path` が無い */
  proofs: Array<{ path?: string }>;
  /** 証明の名前なのに証明として読めないファイル (`container.unreadable`) */
  unreadable: Array<{ path: string; code: UnreadableFileCode }>;
  /** 提出物として読むファイルのパス (ZIP のエントリの順)。JSON 単体は空 */
  paths: string[];
  /** 表示するファイル (`isShownPath` が選んだもの。`paths` の順)。フォルダは画像の一覧 (manifest) だけ (本体はメインスレッドが持つ) */
  files: SubmissionReadingFile[];
  /** 同梱ソースの照合 (verifier)。JSON 単体には無い */
  report?: SubmissionReport;
  /** 授業の一覧 (`attachments.json`。verifier の `container.classAttachments`。#1258)。JSON 単体は空 */
  classAttachments: SubmissionClassAttachments[];
  /**
   * 画像の照合 (verifier の画像ごとの判定。manifest の順) と、照合した画像の本体 (`filename` → バイト列)。JSON 単体には無い。
   * 画像の一覧 (manifest) が無ければ `checks` は空
   */
  screenshots?: { checks: ScreenshotEntryCheck[]; images: Array<{ filename: string; bytes: Uint8Array }> };
}

/** 読めなかった提出物。証明が 1 件も無い ZIP (`no-proof`) も、表示するファイルは読む */
export interface UnreadableSubmissionReading {
  status: 'unreadable';
  code: SubmissionReadErrorCode;
  /** 読めなかった理由の文言 (元のエラーの文言。verify-cli と同じ) */
  message: string;
  paths: string[];
  files: SubmissionReadingFile[];
}

export type SubmissionReading = ReadableSubmissionReading | UnreadableSubmissionReading;

export interface SubmissionReadingOptions {
  format: SubmissionFormat;
  /** 読むときの上限 (テストから注入)。既定は verifier の既定 (verify-cli と同じ) */
  limits?: SubmissionReadLimits;
}

export interface SubmissionInputRead {
  reading: SubmissionReading;
  /** 読めた提出物の container (Worker に残す)。読めなければ無い */
  container?: SubmissionContainer;
  /** `reading` を postMessage するときに移せるバッファ (どれも container とは別の写し) */
  transfer: ArrayBuffer[];
}

/**
 * 一覧とタブに出すファイルか。`screenshots/` の下は manifest と画像だけ、それ以外は画像と、バイナリでないファイル (proof の
 * JSON を含む)。隠しファイルなどの除外は、ここに来る前に verifier が提出物のファイルを選ぶところ (shared の
 * `submissionEntryFilter`) で済んでいる
 */
export function isShownPath(path: string): boolean {
  const filename = path.split('/').pop() ?? path;
  if (path.startsWith('screenshots/')) return filename === 'manifest.json' || isImageFile(filename);
  return isImageFile(filename) || !isBinaryFile(filename);
}

/** 画像の一覧 (表示の欄を取る。`screenshotsOfReading`) */
export const SCREENSHOT_MANIFEST_PATH = 'screenshots/manifest.json';

function startsLikeZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 拡張子は `.zip` なのに ZIP の印で始まらない入力の理由。verifier は中身で見分けて JSON として読むので、切り替え前の Web と
 * verify-cli と同じく JSZip で読んだときの失敗の文言を出す (verify-cli の `notZipError` と同じ)
 */
async function notZipMessage(bytes: Uint8Array, limits: SubmissionReadLimits | undefined): Promise<string> {
  try {
    await loadZipWithinLimits(bytes, limits);
  } catch (error) {
    return messageOf(error);
  }
  // 先頭にデータを足した ZIP (自己解凍形式など) は JSZip なら読めるが、verifier は ZIP と見なさない
  return 'Unsupported ZIP: the file does not start with a ZIP entry';
}

/** 拡張子は `.json` なのに ZIP の印で始まる入力の理由 (`JSON.parse` の失敗の文言。verify-cli の `notJsonError` と同じ) */
function notJsonMessage(bytes: Uint8Array): string {
  try {
    JSON.parse(new TextDecoder('utf-8').decode(bytes));
  } catch (error) {
    return messageOf(error);
  }
  // `PK` で始まる文字列は JSON ではないので、ここへは来ない
  return 'Invalid proof file structure';
}

/**
 * 読めなかった提出物の文言。verify-cli の `readErrorMessage` と同じ: 元のエラー (JSZip・`JSON.parse`・shared の上限) があれば
 * その文言、無ければ固定の文言
 */
function readErrorMessage(
  error: Extract<SubmissionReadDetail, { status: 'unreadable' }>['error'],
  format: SubmissionFormat,
  limits: SubmissionReadLimits | undefined
): string {
  switch (error.code) {
    case 'no-proof':
      return 'No proof file found in ZIP';
    case 'not-a-proof':
      return 'Invalid proof file structure';
    default:
      if (error.cause instanceof Error) return error.cause.message;
      if (error.code === 'max-total-bytes-exceeded') {
        const limit = limits?.maxTotalBytes ?? MAX_ZIP_TOTAL_UNCOMPRESSED;
        if (format === 'zip') return `ZIP extraction exceeds budget (${limit} bytes)`;
        return `${format === 'files' ? 'Submission' : 'Proof file'} size exceeds limit (${limit} bytes)`;
      }
      return error.message;
  }
}

function unreadable(code: SubmissionReadErrorCode, message: string): SubmissionInputRead {
  return { reading: { status: 'unreadable', code, message, paths: [], files: [] }, transfer: [] };
}

/**
 * 提出物を読む。読めなかった提出物も reject せず `status: 'unreadable'` で返す (reject するのは読み込みそのものの例外だけ)。
 * ZIP は 1 回だけ読み込み、proof・同梱ソース・画像・表示だけのファイルを 1 つの展開予算で読む (verifier の不変条件 7)。
 * フォルダは、読み終えたファイルの一覧 (`SubmissionFile[]`) で受ける
 */
export async function readSubmissionInput(
  input: SubmissionInput,
  options: SubmissionReadingOptions
): Promise<SubmissionInputRead> {
  const { format, limits } = options;
  if (input instanceof Uint8Array) {
    if (format === 'zip' && !startsLikeZip(input)) return unreadable('invalid-zip', await notZipMessage(input, limits));
    if (format === 'json' && startsLikeZip(input)) return unreadable('invalid-json', notJsonMessage(input));
  }

  const include = format === 'files' ? (path: string) => path === SCREENSHOT_MANIFEST_PATH : isShownPath;
  const read = await readSubmissionWithDetail(input, { limits, include });
  const transfer = read.files.map((file) => file.bytes.buffer as ArrayBuffer);
  if (read.status === 'unreadable') {
    const message = readErrorMessage(read.error, format, limits);
    return {
      reading: { status: 'unreadable', code: read.error.code, message, paths: read.paths, files: read.files },
      transfer,
    };
  }

  const { container } = read;
  const { report, screenshots } = await checkSubmissionWithDetail(container);
  const artifacts = screenshotArtifactsOf(container);
  // 画像の本体は container が持ち続ける (検証の間は照合の値が要る) ので、写しを送る
  const images = [...(artifacts?.images ?? [])].map(([filename, buffer]) => ({
    filename,
    bytes: new Uint8Array(buffer.slice(0)),
  }));
  transfer.push(...images.map((image) => image.bytes.buffer as ArrayBuffer));
  return {
    reading: {
      status: 'readable',
      kind: container.kind,
      proofs: container.proofs.map(({ path }) => (path === undefined ? {} : { path })),
      unreadable: container.unreadable.map(({ path, code }) => ({ path, code })),
      paths: read.paths,
      files: read.files,
      classAttachments: container.classAttachments.map(({ path, manifest }) => ({ path, manifest })),
      ...(report ? { report } : {}),
      ...(screenshots ? { screenshots: { checks: screenshots.checks, images } } : {}),
    },
    container,
    transfer,
  };
}
