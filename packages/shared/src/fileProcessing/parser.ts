/**
 * File parser utilities
 * Platform-agnostic functions for parsing ZIP and JSON files
 */

import JSZip from 'jszip';
import { arrayBufferToHex } from '../verification.js';
import type {
  ParsedFileData,
  ProofFileCore,
  ZipParseResult,
  FileParseCallbacks,
  ScreenshotManifest,
  ScreenshotManifestEntry,
} from './types.js';
import { getLanguageFromExtension, isBinaryFile } from './languageDetection.js';
// zip 爆弾ガードと展開予算の実体は `zipBudget.ts` (#149 / #234)
import { ZipExtractionBudget, assertZipWithinBudget, readZipEntryBytes, readZipEntryText } from './zipBudget.js';
import { parseProofName } from './exportNaming.js';
import { loadZipWithinLimits, zipSubmissionEntries, type SubmissionEntries } from './submissionEntries.js';
import {
  isAppleDoubleFile,
  isInAttachmentFolder,
  isSubmissionSourceEntry,
  submissionEntryFilter,
  type SubmissionSourceInput,
} from './submissionSources.js';
import { CLASS_ATTACHMENTS_FILENAME, type ClassAttachmentsFileInput } from '../exam/classAttachments.js';

// ============================================================================
// Type guards
// ============================================================================

/**
 * Check if data is a valid proof file
 */
export function isProofFile(data: unknown): data is ProofFileCore {
  if (!data || typeof data !== 'object') return false;
  const obj = data as Record<string, unknown>;
  return 'proof' in obj && obj.proof !== null && typeof obj.proof === 'object';
}

// ============================================================================
// JSON parsing
// ============================================================================

/**
 * Parse JSON string as proof file
 * @param content - JSON string content
 * @param filename - Filename for language detection
 * @returns Parsed file data or null if not a valid proof file
 */
export function parseJsonString(content: string, filename: string): ParsedFileData | null {
  try {
    const parsed = JSON.parse(content) as unknown;

    if (isProofFile(parsed)) {
      return {
        filename,
        type: 'proof',
        language: parsed.language ?? 'unknown',
        rawData: content,
        proofData: parsed,
      };
    }

    // Not a proof file - return as plaintext JSON
    return {
      filename,
      type: 'plaintext',
      language: 'json',
      rawData: content,
    };
  } catch {
    // Parse error - return null
    return null;
  }
}

// ============================================================================
// ZIP parsing
// ============================================================================

/** UTF-8 のテキストに復号する (先頭の BOM は落とす。`readZipEntryText` と同じ) */
function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

/**
 * Parse ZIP buffer
 * @param buffer - ZIP file as ArrayBuffer
 * @param zipFilename - Original ZIP filename
 * @param callbacks - Optional progress callbacks
 * @param budget - 展開の実バイト予算 (既定 256 MiB。ZIP 1 個につき 1 つ)
 * @returns ZIP parse result
 */
export async function parseZipBuffer(
  buffer: ArrayBuffer,
  zipFilename: string,
  callbacks?: FileParseCallbacks,
  budget: ZipExtractionBudget = new ZipExtractionBudget()
): Promise<ZipParseResult> {
  try {
    const zip = await JSZip.loadAsync(buffer);
    assertZipWithinBudget(zip);

    // Use ZIP filename as root folder name
    const rootFolderName = zipFilename.replace(/\.zip$/i, '');

    // Collect folder hierarchy
    const folderPathsSet = new Set<string>();

    // Extract all files
    const files: ParsedFileData[] = [];

    for (const [path, zipEntry] of Object.entries(zip.files)) {
      if (zipEntry.dir) {
        // Record directory entry
        folderPathsSet.add(path.replace(/\/$/, ''));
        continue;
      }

      const filename = path.split('/').pop() ?? path;

      // Extract folder hierarchy from path
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++) {
        folderPathsSet.add(parts.slice(0, i).join('/'));
      }

      // Skip files in screenshots/ folder (processed separately)
      if (path.startsWith('screenshots/')) continue;

      // Skip binary files (text files only)
      if (isBinaryFile(filename)) continue;

      const content = await readZipEntryText(zipEntry, budget);

      // For JSON files, check if it's a proof file
      if (filename.endsWith('.json')) {
        const parsed = parseJsonString(content, filename);
        if (parsed) {
          files.push({
            ...parsed,
            relativePath: path,
          });
        }
      } else {
        // Non-JSON files (C, TypeScript, Python, etc.)
        const language = getLanguageFromExtension(filename);
        files.push({
          filename,
          type: 'plaintext',
          language,
          rawData: content,
          relativePath: path,
        });
      }
    }

    callbacks?.onZipExtract?.(zipFilename, files.length);

    // Load screenshots
    const { screenshotManifest, screenshotBlobs } = await loadScreenshotsFromZip(zip, budget, callbacks);

    if (files.length === 0 && (!screenshotManifest || screenshotManifest.screenshots.length === 0)) {
      return {
        success: false,
        files: [],
        error: 'ZIP contains no files.',
      };
    }

    // Calculate startTimestamp from first proof file
    let startTimestamp: number | undefined;
    const firstProof = files.find((f) => f.proofData);
    if (firstProof?.proofData) {
      const exportedAt = firstProof.proofData.metadata?.timestamp;
      const events = firstProof.proofData.proof?.events as { timestamp?: number }[] | undefined;
      if (exportedAt && events && events.length > 0) {
        const totalTime = events[events.length - 1]?.timestamp ?? 0;
        const exportTimestamp = new Date(exportedAt).getTime();
        startTimestamp = exportTimestamp - totalTime;
      }
    }

    return {
      success: true,
      files,
      rootFolderName,
      folderPaths: Array.from(folderPathsSet),
      screenshotManifest,
      screenshotBlobs,
      startTimestamp,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    callbacks?.onError?.(zipFilename, errorMessage);
    return {
      success: false,
      files: [],
      error: `Failed to read ZIP file: ${errorMessage}`,
    };
  }
}

/**
 * Load screenshots from ZIP file
 */
async function loadScreenshotsFromZip(
  zip: JSZip,
  budget: ZipExtractionBudget,
  callbacks?: FileParseCallbacks
): Promise<{
  screenshotManifest: ScreenshotManifest | undefined;
  screenshotBlobs: Map<string, ArrayBuffer> | undefined;
  verifiedCount: number;
}> {
  // Look for screenshots/manifest.json
  const manifestFile = zip.file('screenshots/manifest.json');
  if (!manifestFile) {
    return { screenshotManifest: undefined, screenshotBlobs: undefined, verifiedCount: 0 };
  }

  try {
    const manifestText = await readZipEntryText(manifestFile, budget);
    const parsed = JSON.parse(manifestText);

    // Support both new format (object with version/screenshots) and legacy format (array)
    let manifest: ScreenshotManifest;
    if (Array.isArray(parsed)) {
      // Legacy format: array only
      manifest = {
        version: '1.0',
        exportedAt: new Date().toISOString(),
        totalScreenshots: parsed.length,
        screenshots: parsed as ScreenshotManifestEntry[],
      };
    } else {
      // New format: object
      manifest = parsed as ScreenshotManifest;
    }

    if (!manifest.screenshots || manifest.screenshots.length === 0) {
      return { screenshotManifest: manifest, screenshotBlobs: undefined, verifiedCount: 0 };
    }

    // Load screenshot binary data
    const screenshotBlobs = new Map<string, ArrayBuffer>();
    let verifiedCount = 0;

    for (const entry of manifest.screenshots) {
      const screenshotPath = `screenshots/${entry.filename}`;
      const screenshotFile = zip.file(screenshotPath);

      if (!screenshotFile) {
        continue;
      }

      const arrayBuffer = (await readZipEntryBytes(screenshotFile, budget)).buffer;

      // Verify hash
      const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
      const computedHash = arrayBufferToHex(hashBuffer);

      if (computedHash === entry.imageHash) {
        verifiedCount++;
        screenshotBlobs.set(entry.filename, arrayBuffer);
      }
    }

    callbacks?.onScreenshotLoad?.(manifest.screenshots.length, verifiedCount);

    return { screenshotManifest: manifest, screenshotBlobs, verifiedCount };
  } catch (error) {
    console.error('[parseZipBuffer] Failed to load screenshots:', error);
    return { screenshotManifest: undefined, screenshotBlobs: undefined, verifiedCount: 0 };
  }
}

/** `readScreenshotArtifacts` の結果 */
export interface ScreenshotArtifacts {
  entries: Array<{ filename: string; imageHash: string }>;
  images: Map<string, ArrayBuffer>;
}

const SCREENSHOT_MANIFEST = 'screenshots/manifest.json';

/**
 * 提出物から `screenshots/manifest.json` の entry 群と画像バイト列を取り出す (#147)。
 *
 * ここでは**検証しない** — 判定 (ハッシュ突合・チェーン裏付け) は
 * `screenshotVerification.ts` の `summarizeScreenshotArtifacts` に委譲する。
 * - manifest 自体が無い → null (スクショ無しセッション / 旧 export / JSON 単体)
 * - manifest が壊れている / 形式不正 → `entries: []` (チェーンに記録があれば
 *   chainOnly として浮くように、「無かった」と同一視しない)
 *
 * **manifest を読むときの失敗は、予算の超過も中断も `entries: []` になる。** 予算を他の読み取りと共有する呼び出し側は、
 * 読み終わった後に `budget.used > budget.limit` と中断を自分で確かめること。
 */
export async function readScreenshotArtifacts(submission: SubmissionEntries): Promise<ScreenshotArtifacts | null> {
  if (!submission.paths.has(SCREENSHOT_MANIFEST)) return null;

  let rawEntries: unknown = [];
  try {
    const parsed: unknown = JSON.parse(decodeUtf8(await submission.read(SCREENSHOT_MANIFEST)));
    rawEntries = Array.isArray(parsed) ? parsed : ((parsed as { screenshots?: unknown } | null)?.screenshots ?? []);
  } catch {
    rawEntries = [];
  }

  const entries: Array<{ filename: string; imageHash: string }> = [];
  if (Array.isArray(rawEntries)) {
    for (const e of rawEntries) {
      const filename = (e as { filename?: unknown } | null)?.filename;
      const imageHash = (e as { imageHash?: unknown } | null)?.imageHash;
      if (typeof filename === 'string' && typeof imageHash === 'string') {
        entries.push({ filename, imageHash });
      }
    }
  }

  const images = new Map<string, ArrayBuffer>();
  for (const entry of entries) {
    const path = `screenshots/${entry.filename}`;
    if (!submission.paths.has(path)) continue;
    images.set(entry.filename, (await submission.read(path)).buffer);
  }

  return { entries, images };
}

/** ZIP 1 つを読み込んで `readScreenshotArtifacts` に渡す (ZIP も予算も、この呼び出しのために新しく作る) */
export async function extractScreenshotArtifactsFromZip(
  buffer: ArrayBuffer,
  budget: ZipExtractionBudget = new ZipExtractionBudget()
): Promise<ScreenshotArtifacts | null> {
  return readScreenshotArtifacts(zipSubmissionEntries(await loadZipWithinLimits(buffer), budget));
}

/**
 * 提出物のソース候補 (`isSubmissionSourceEntry`) を**生のバイト列**で取り出す (#293)。
 *
 * 照合 (`matchSubmissionSources`) はバイト単位なので、テキストへ復号して返さない
 * (UTF-8 の復号は BOM を落とす)。展開は必ず予算経由。パス昇順で決定的に返す。
 */
export async function readSubmissionSources(submission: SubmissionEntries): Promise<SubmissionSourceInput[]> {
  const isSubmissionEntry = submissionEntryFilter(submission.paths);
  const paths = [...submission.paths].filter((path) => isSubmissionEntry(path) && isSubmissionSourceEntry(path));
  const sources: SubmissionSourceInput[] = [];
  for (const path of paths.sort()) {
    const bytes = await submission.read(path);
    if (!isAppleDoubleFile(path, bytes)) sources.push({ path, bytes });
  }
  return sources;
}

/**
 * 提出物の中の授業の一覧 (`attachments.json`。ADR-0715 / #1258) を、どのフォルダのものも読む (パスの昇順)。
 *
 * JSON として読めないものは `manifest: null` にする (照合で「読めない一覧」になる)。形はここでは確かめない
 * (`checkClassAttachments` が確かめる)。`screenshots/` と生成物 (`outputs/`) の中にある同じ名前のファイルは一覧ではない
 * (プログラムが `output/attachments.json` を書きうる)。展開は必ず予算経由
 */
export async function readClassAttachmentFiles(submission: SubmissionEntries): Promise<ClassAttachmentsFileInput[]> {
  const isSubmissionEntry = submissionEntryFilter(submission.paths);
  const paths = [...submission.paths].filter(
    (path) =>
      (path === CLASS_ATTACHMENTS_FILENAME || path.endsWith(`/${CLASS_ATTACHMENTS_FILENAME}`)) &&
      isSubmissionEntry(path) &&
      !isInAttachmentFolder(path)
  );
  const files: ClassAttachmentsFileInput[] = [];
  for (const path of paths.sort()) {
    let manifest: unknown = null;
    try {
      manifest = JSON.parse(decodeUtf8(await submission.read(path)));
    } catch (error) {
      // 予算の超過は提出物の全体の失敗 (読み手が拾う)。JSON の誤りだけを「読めない一覧」にする
      if (!(error instanceof SyntaxError)) throw error;
    }
    files.push({ path, manifest });
  }
  return files;
}

/** ZIP 1 つを読み込んで `readSubmissionSources` に渡す (ZIP も予算も、この呼び出しのために新しく作る) */
export async function extractSubmissionSourcesFromZip(
  buffer: ArrayBuffer,
  budget: ZipExtractionBudget = new ZipExtractionBudget()
): Promise<SubmissionSourceInput[]> {
  return readSubmissionSources(zipSubmissionEntries(await loadZipWithinLimits(buffer), budget));
}

/**
 * Extract first proof file from ZIP buffer
 * Simplified function for CLI use
 * @param buffer - ZIP file as ArrayBuffer
 * @param budget - 展開の実バイト予算 (既定 256 MiB)
 * @returns Proof file data
 */
export async function extractFirstProofFromZip(
  buffer: ArrayBuffer,
  budget: ZipExtractionBudget = new ZipExtractionBudget()
): Promise<ProofFileCore> {
  const zip = await JSZip.loadAsync(buffer);
  assertZipWithinBudget(zip);

  const jsonFiles = Object.keys(zip.files).filter((name) => name.endsWith('.json') && !zip.files[name]?.dir);

  if (jsonFiles.length === 0) {
    throw new Error('No JSON proof file found in ZIP');
  }

  const jsonFileName = jsonFiles[0]!;
  const jsonFile = zip.files[jsonFileName];

  if (!jsonFile) {
    throw new Error(`Cannot read file: ${jsonFileName}`);
  }

  const jsonContent = await readZipEntryText(jsonFile, budget);

  try {
    const proof = JSON.parse(jsonContent) as ProofFileCore;

    if (!proof.proof || !proof.typingProofHash) {
      throw new Error('Invalid proof file structure');
    }

    return proof;
  } catch (e) {
    if (e instanceof SyntaxError) {
      throw new Error(`Invalid JSON in ${jsonFileName}: ${e.message}`);
    }
    throw e;
  }
}

/**
 * editor が書き出す proof ファイル名か (`<name>_proof.json`、重複時は `<name>_proof_<N>.json`)。
 *
 * 命名の出どころは editor の `ProofExporter` (単体 export と複数タブ export の両方)。構造 (`isProofFile`)
 * では proof と判定できない壊れたファイルを「proof になるはずだったもの」と見分ける唯一の手がかりで、
 * ZIP 抽出 (`extractAllProofsFromZip`) と verify Web の読込が同じ判定を共有する (#292)。
 * パス区切りより前は見ない (`sub/main_proof.json` も対象)。
 */
export function isProofExportFilename(path: string): boolean {
  return parseProofName(path.slice(path.lastIndexOf('/') + 1)) !== null;
}

/** proof として読めなかった理由。 */
export type ProofExtractionFailureReason =
  /** JSON として壊れている */
  | 'invalid-json'
  /** JSON としては正しいが proof の構造 (`proof` オブジェクト) を持たない */
  | 'not-a-proof';

/** `*_proof.json` の名前なのに proof として読めなかったファイル。 */
export interface ProofExtractionFailure {
  filename: string;
  reason: ProofExtractionFailureReason;
}

export interface ProofExtractionResult {
  proofs: Array<{ filename: string; proof: ProofFileCore }>;
  failures: ProofExtractionFailure[];
}

/**
 * 提出物の **すべて** の proof JSON を構造で選別して返す (verify-cli の offline grader 用)。
 *
 * exam/class モードはタブ毎に独立した `<name>_proof.json` を N 個出力するため、grader は
 * 全件を検証しなければならない。最初の 1 件だけ見る `extractFirstProofFromZip` では、
 * 残りのタブ (AI 貼付・偽造され得る) が未検証のまま exit 0 で通ってしまう。
 *
 * - proof 判定は **構造** (`isProofFile`) で行う (ファイル名順や位置に依存しない。
 *   `screenshots/manifest.json` のような非 proof JSON が先頭に来ても誤選択しない)。
 * - **ただし proof の命名 (`isProofExportFilename`) に当たるのに proof として読めないファイルは
 *   黙って捨てず `failures` に集める** (#292)。壊れた `*_proof.json` を無視すると、そのタブが
 *   未検証のまま全体が PASS になる。命名に当たらない JSON (設定・manifest など) は従来どおり無視する。
 * - 添付のフォルダ (`screenshots/` と授業の生成物 `outputs/`。どの深さでも。`isInAttachmentFolder`) の中と、先頭がドットで
 *   提出物でないもの (`submissionEntryFilter` / `isAppleDoubleFile`。#1182) は除外する。生成物はプログラムが書いた
 *   ファイルで、proof の写しや `*_proof.json` という名前のファイルもありうる (#1258。proof にも読めない proof にも数えない)。
 * - ファイル名昇順で決定的に返す (`failures` も同じ順)。
 * - 展開は必ず予算経由。予算超過は従来どおり throw する (全体エラー)。
 */
export async function readSubmissionProofs(submission: SubmissionEntries): Promise<ProofExtractionResult> {
  const jsonNames = [...submission.paths]
    .filter((name) => name.endsWith('.json') && !isInAttachmentFolder(name))
    .filter(submissionEntryFilter(submission.paths))
    .sort();

  const proofs: ProofExtractionResult['proofs'] = [];
  const failures: ProofExtractionFailure[] = [];
  for (const name of jsonNames) {
    const content = decodeUtf8(await submission.read(name));
    if (isAppleDoubleFile(name, content)) continue;
    const expectedProof = isProofExportFilename(name);
    let parsed: unknown;
    try {
      parsed = JSON.parse(content);
    } catch {
      // proof の名前なら失敗として報告する。そうでない非 JSON は proof ではないので無視。
      if (expectedProof) failures.push({ filename: name, reason: 'invalid-json' });
      continue;
    }
    if (isProofFile(parsed)) {
      proofs.push({ filename: name, proof: parsed as ProofFileCore });
    } else if (expectedProof) {
      failures.push({ filename: name, reason: 'not-a-proof' });
    }
  }
  return { proofs, failures };
}

/** ZIP 1 つを読み込んで `readSubmissionProofs` に渡す (ZIP も予算も、この呼び出しのために新しく作る) */
export async function extractAllProofsFromZip(
  buffer: ArrayBuffer,
  budget: ZipExtractionBudget = new ZipExtractionBudget()
): Promise<ProofExtractionResult> {
  return readSubmissionProofs(zipSubmissionEntries(await loadZipWithinLimits(buffer), budget));
}
