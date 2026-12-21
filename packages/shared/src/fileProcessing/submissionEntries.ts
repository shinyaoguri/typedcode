/**
 * 提出物 (ZIP・フォルダ) のファイルの列 (#1254)。
 *
 * proof・同梱ソース・画像の選び方 (`parser.ts` の `readSubmissionProofs` / `readSubmissionSources` /
 * `readScreenshotArtifacts`) は、この形だけを見る。ZIP とフォルダの違いはここで吸収し、選び方を 2 つに書き分けない。
 *
 * 1 つの提出物につき、ZIP の読み込みと `ZipExtractionBudget` は 1 つだけ作って渡す。proof・ソース・画像を別々の予算で
 * 読むと、合計では上限を超える ZIP が、それぞれ単独では収まって通る。
 */

import JSZip from 'jszip';
import {
  MAX_ZIP_ENTRIES,
  MAX_ZIP_TOTAL_UNCOMPRESSED,
  ZipBudgetExceededError,
  ZipEntryLimitExceededError,
  type ZipExtractionBudget,
  type ZipLimits,
  assertZipWithinBudget,
  readZipEntryBytes,
} from './zipBudget.js';

export interface SubmissionEntries {
  /** 全ファイルのパス (フォルダは含まない)。順序は決めない */
  readonly paths: ReadonlySet<string>;
  /**
   * `paths` にあるファイルを、予算に計上しながら読む。返り値は常に専用の `ArrayBuffer` を丸ごと使う
   * (呼び出し側は `.buffer` をそのまま渡してよい)
   */
  read(path: string): Promise<Uint8Array<ArrayBuffer>>;
}

/** ZIP を読み込み、エントリの数と申告サイズの上限を確かめる (展開はしない) */
export async function loadZipWithinLimits(data: ArrayBuffer | Uint8Array, limits?: ZipLimits): Promise<JSZip> {
  const zip = await JSZip.loadAsync(data);
  assertZipWithinBudget(zip, limits);
  return zip;
}

/** 読み込み済みの ZIP のエントリの列。展開はすべて `budget` に計上する (同じエントリの再読は二重計上しない) */
export function zipSubmissionEntries(zip: JSZip, budget: ZipExtractionBudget): SubmissionEntries {
  const files = new Map(Object.entries(zip.files).filter(([, file]) => !file.dir));
  return {
    paths: new Set(files.keys()),
    read: (path) => readZipEntryBytes(files.get(path)!, budget),
  };
}

/**
 * フォルダのファイルの列。上限の数え方は ZIP の申告値の検査 (`assertZipWithinBudget`) と同じで、読まないファイルも数える
 * (同じ提出物を ZIP で渡してもフォルダで渡しても、同じ結論にする)。
 *
 * @throws {ZipEntryLimitExceededError} ファイルの数が上限を超えたとき
 * @throws {ZipBudgetExceededError} バイト数の合計が上限を超えたとき
 */
export function fileSubmissionEntries(
  files: ReadonlyMap<string, Uint8Array>,
  budget: ZipExtractionBudget,
  { maxEntries = MAX_ZIP_ENTRIES, maxTotalBytes = MAX_ZIP_TOTAL_UNCOMPRESSED }: ZipLimits = {}
): SubmissionEntries {
  if (files.size > maxEntries) {
    throw new ZipEntryLimitExceededError(`Submission has too many files (${files.size} > ${maxEntries})`);
  }
  let total = 0;
  for (const bytes of files.values()) total += bytes.length;
  if (total > maxTotalBytes) {
    throw new ZipBudgetExceededError(`Submission size exceeds limit (${maxTotalBytes} bytes)`);
  }
  return {
    paths: new Set(files.keys()),
    read: async (path) => {
      // 写しを返す: 呼び出し側の view は大きな buffer の一部かもしれず、後から書き換えられることもある
      const bytes = new Uint8Array(files.get(path)!);
      budget.charge(path, bytes.length);
      return bytes;
    },
  };
}
