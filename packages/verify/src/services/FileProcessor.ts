/**
 * FileProcessor - ファイル処理サービス（ファサード）
 *
 * JSON とプレーンテキストの読み込みと解析を統一的に処理します (JSON は JsonFileProcessor に委譲)。
 * ZIP はここでは読みません (検証 Worker の `readSubmission` が読む。#1264 / #1399)。
 */

import type { ProofFile } from '../types.js';
import { JsonFileProcessor } from './JsonFileProcessor.js';
import { getLanguageFromExtension } from './fileUtils.js';
import { t } from '../i18n/index.js';

// 再エクスポート（利用側の互換性のため）
export { JsonFileProcessor } from './JsonFileProcessor.js';
export * from './fileUtils.js';

// ============================================================================
// 型定義
// ============================================================================

/** ファイルの種類 */
export type FileType = 'proof' | 'plaintext' | 'image';

/** 解析済みファイルデータ */
export interface ParsedFileData {
  /** ファイル名 */
  filename: string;
  /** ファイルの種類 */
  type: FileType;
  /** 言語（proof の場合は検証言語、plaintext の場合はファイル拡張子から推測） */
  language: string;
  /** 生データ（文字列、画像の場合は空） */
  rawData: string;
  /**
   * 生のバイト列 (提出物の照合用, #293 / #1281)。`rawData` は UTF-8 復号の結果で BOM が落ちるので、フォルダを提出物として
   * 読むときはこれを渡す。無ければ `rawData` の再符号化で代える。
   */
  rawBytes?: Uint8Array;
  /** 解析済みデータ（proof の場合のみ） */
  proofData?: ProofFile;
  /** フォルダ内の相対パス */
  relativePath?: string;
  /** 画像Blob（image の場合のみ） */
  imageBlob?: Blob;
}

/** ファイル処理結果 */
export interface FileProcessResult {
  /** 成功したかどうか */
  success: boolean;
  /** 処理モード */
  mode: 'single' | 'multi';
  /** 解析済みファイル一覧 */
  files: ParsedFileData[];
  /** エラーメッセージ（失敗時） */
  error?: string;
}

/** 処理進捗コールバック */
export interface FileProcessCallbacks {
  /** ファイル読み込み開始 */
  onReadStart?: (filename: string) => void;
  /** ファイル読み込み完了 */
  onReadComplete?: (filename: string, sizeKb: number) => void;
  /** JSON解析完了 */
  onParseComplete?: (filename: string, eventCount: number) => void;
  /** エラー発生 */
  onError?: (filename: string, error: string) => void;
}

// ============================================================================
// FileProcessor クラス
// ============================================================================

/**
 * ファイル処理サービス（ファサード）
 *
 * JSON の処理を専用クラスに委譲し、統一的なインターフェースを提供
 */
export class FileProcessor {
  private callbacks: FileProcessCallbacks;
  private jsonProcessor: JsonFileProcessor;

  constructor(callbacks: FileProcessCallbacks = {}) {
    this.callbacks = callbacks;
    this.jsonProcessor = new JsonFileProcessor(callbacks);
  }

  /**
   * ファイルを処理（JSON かどうかは拡張子で決める）
   *
   * @param path 提出物の中のパス (フォルダのファイル)。省くとファイル名
   */
  async process(file: File, forceMultiMode: boolean = false, path: string = file.name): Promise<FileProcessResult> {
    if (file.name.endsWith('.json')) {
      return this.jsonProcessor.process(file, forceMultiMode, path);
    } else {
      // JSON でない場合はプレーンテキストとして処理
      return this.processPlaintext(file);
    }
  }

  /**
   * FileSystemFileHandle からファイルを処理
   */
  async processFromHandle(handle: FileSystemFileHandle, relativePath: string): Promise<FileProcessResult> {
    const file = await handle.getFile();
    const result = await this.process(file, true, relativePath);

    // 相対パスを追加
    if (result.success) {
      result.files = result.files.map((f) => ({
        ...f,
        relativePath,
      }));
    }

    return result;
  }

  /**
   * プレーンテキストファイルを処理
   */
  async processPlaintext(file: File, relativePath?: string): Promise<FileProcessResult> {
    this.callbacks.onReadStart?.(file.name);

    try {
      // バイト列も残す (#293): `file.text()` は BOM を落とすので、提出物の照合はバイト列で行う。
      const bytes = new Uint8Array(await file.arrayBuffer());
      const text = new TextDecoder('utf-8').decode(bytes);
      const sizeKb = text.length / 1024;
      this.callbacks.onReadComplete?.(file.name, sizeKb);

      const language = getLanguageFromExtension(file.name);

      return {
        success: true,
        mode: 'single',
        files: [
          {
            filename: file.name,
            type: 'plaintext',
            language,
            rawData: text,
            rawBytes: bytes,
            relativePath,
          },
        ],
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.callbacks.onError?.(file.name, errorMessage);
      return {
        success: false,
        mode: 'single',
        files: [],
        error: t('errors.fileLoadFailed', { message: errorMessage }),
      };
    }
  }
}
