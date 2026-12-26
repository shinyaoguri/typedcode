/**
 * JsonFileProcessor - JSON ファイル処理サービス
 *
 * JSON ファイルの読み込みと解析を担当
 */

import { isInAttachmentFolder, isProofExportFilename, isProofFile, normalizeProofLanguage } from '@typedcode/shared';
import type { ProofFile } from '../types.js';
import type { ParsedFileData, FileProcessResult, FileProcessCallbacks } from './FileProcessor.js';
import { t } from '../i18n/index.js';

/**
 * JSON テキストを proof / 読めない proof / 通常の JSON に分ける。フォルダのファイルのタブの種類を決める。規則は、提出物の proof を
 * 選ぶ verifier の `readSubmission` と同じ (食い違うと、照合にあるのにタブが無い proof が出る。#1281)。
 *
 * - 添付のフォルダ (`screenshots/`・`outputs/`) の中の JSON は proof と見なさない
 * - proof の構造 (`isProofFile`) があれば proof (`proofData` 付き)
 * - proof の名前 (`*_proof.json` / `*_proof_N.json`, shared の `isProofExportFilename`) なのに proof として
 *   読めない (JSON 破損・proof 構造なし) ものは `type: 'proof'` のまま proofData 無しで返す (#292)。
 *   取り込み側 (`FileController.addProof`) が error のタブ/行にする。通常の JSON として
 *   success で並べると、壊れたタブが未検証のまま見落とされる
 * - それ以外は通常の JSON (plaintext)
 *
 * @param path 提出物の中のパス。省くと `filename`
 */
export function classifyJsonText(content: string, filename: string, path: string = filename): ParsedFileData {
  if (isInAttachmentFolder(path)) return { filename, type: 'plaintext', language: 'json', rawData: content };
  let proofData: ProofFile | undefined;
  try {
    const parsed: unknown = JSON.parse(content);
    if (isProofFile(parsed)) proofData = parsed as ProofFile;
  } catch {
    // パース失敗: proof の名前でなければ通常の JSON として扱う (proof の名前なら下で読めない proof として返す)
  }

  if (proofData) {
    return {
      filename,
      type: 'proof',
      language: normalizeProofLanguage(proofData.language),
      rawData: content,
      proofData,
    };
  }
  if (isProofExportFilename(path)) {
    return { filename, type: 'proof', language: 'unknown', rawData: content };
  }
  return { filename, type: 'plaintext', language: 'json', rawData: content };
}

/**
 * JSON ファイル処理クラス
 */
export class JsonFileProcessor {
  constructor(private callbacks: FileProcessCallbacks = {}) {}

  /**
   * JSON ファイルを処理
   */
  async process(file: File, forceMultiMode: boolean = false, path: string = file.name): Promise<FileProcessResult> {
    this.callbacks.onReadStart?.(file.name);

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const text = new TextDecoder('utf-8').decode(bytes);
      const sizeKb = text.length / 1024;
      this.callbacks.onReadComplete?.(file.name, sizeKb);

      const parsed = { ...classifyJsonText(text, file.name, path), rawBytes: bytes };
      if (parsed.proofData) {
        this.callbacks.onParseComplete?.(file.name, parsed.proofData.proof?.events?.length ?? 0);
      }
      return {
        success: true,
        mode: forceMultiMode ? 'multi' : 'single',
        files: [parsed],
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.callbacks.onError?.(file.name, errorMessage);
      return {
        success: false,
        mode: forceMultiMode ? 'multi' : 'single',
        files: [],
        error: t('errors.fileLoadFailed', { message: errorMessage }),
      };
    }
  }
}
