/**
 * ScreenshotService - スクリーンショットの読み込みとハッシュ検証
 *
 * フォルダから読む (ZIP の画像は検証 Worker が提出物の単位で照合する。#1264 / #1399)。読んだ画像の持ち主はタブの `screenshots` で、ここには残さない
 * (表示用の URL は `screenshotImageUrl.ts`。#1284)
 */

import { checkScreenshotImage } from '@typedcode/shared';
import type { VerifyScreenshot, ScreenshotManifest, ScreenshotManifestEntry } from '../types.js';
import { isNotFound } from './fsaErrors.js';

/** strict の読み込みで、欠損と見ずに呼び出し元へ伝える読み取りの失敗 */
class ScreenshotReadError extends Error {
  constructor(
    filename: string,
    readonly reason: unknown
  ) {
    super(`cannot read screenshot ${filename}`);
  }
}

/**
 * スクリーンショットの読み込み
 */
export class ScreenshotService {
  /**
   * 欠損スクリーンショットエントリを作成
   */
  private createMissingScreenshot(entry: ScreenshotManifestEntry): VerifyScreenshot {
    return {
      id: `ss-${entry.index}`,
      filename: entry.filename,
      imageHash: entry.imageHash,
      captureType: entry.captureType,
      eventSequence: entry.eventSequence,
      timestamp: entry.timestamp,
      imageUrl: null,
      imageBlob: null,
      verified: false,
      missing: true, // 画像ファイルが欠損
      displayInfo: entry.displayInfo,
      fileSizeBytes: entry.fileSizeBytes,
    };
  }

  /**
   * File System Access APIを使用してフォルダからスクリーンショットを読み込む
   */
  async loadFromFolder(
    screenshotsFolderHandle: FileSystemDirectoryHandle,
    manifest: ScreenshotManifest,
    /**
     * 検証済みチェーンが記録した screenshotCapture の imageHash 集合 (フォルダの全 proof 横断)。
     * manifest だけが指す (チェーンに無い) ハッシュを改ざんとして検出するために使う。
     * manifest と画像は未署名なのでセットで差し替え可能 — 改ざん不能なチェーンが唯一の真正記録。
     *
     * **必須引数**: 省略できると `isChainBackedImageHash` が常に true に退化して
     * チェーン裏付け検査が黙って無効化される (#212 の原因)。空集合は「チェーンに記録が無い
     * 旧 proof」として shared 側が対象外扱いにする。
     */
    chainImageHashes: ReadonlySet<string>,
    /** `strict`: 画像が無い (`NotFoundError`) 以外の読み取りの失敗を欠損と見ず投げる (#703) */
    options: { strict?: boolean } = {}
  ): Promise<VerifyScreenshot[]> {
    const screenshots: VerifyScreenshot[] = [];

    console.log('[ScreenshotService] Loading from folder, manifest entries:', manifest.screenshots.length);

    for (const entry of manifest.screenshots) {
      try {
        let blob: Blob;
        try {
          const fileHandle = await screenshotsFolderHandle.getFileHandle(entry.filename);
          const file = await fileHandle.getFile();
          blob = new Blob([await file.arrayBuffer()], { type: file.type });
        } catch (error) {
          if (options.strict && !isNotFound(error)) throw new ScreenshotReadError(entry.filename, error);
          throw error;
        }

        // ハッシュ検証 (チェーン突合を含む。判定は shared の単一実装 #147)
        const { verified, tampered } = await checkScreenshotImage(
          await blob.arrayBuffer(),
          entry.imageHash,
          chainImageHashes
        );
        console.log(`[ScreenshotService] Image ${entry.filename}: verified=${verified}, tampered=${tampered}`);

        const screenshot: VerifyScreenshot = {
          id: `ss-${entry.index}`,
          filename: entry.filename,
          imageHash: entry.imageHash,
          captureType: entry.captureType,
          eventSequence: entry.eventSequence,
          timestamp: entry.timestamp,
          imageUrl: null,
          imageBlob: blob,
          verified,
          missing: false,
          tampered,
          displayInfo: entry.displayInfo,
          fileSizeBytes: entry.fileSizeBytes,
        };

        screenshots.push(screenshot);
      } catch (error) {
        if (error instanceof ScreenshotReadError) throw error.reason;
        // 画像ファイルが見つからない場合
        console.warn(`[ScreenshotService] Image file missing: ${entry.filename}`);
        const screenshot = this.createMissingScreenshot(entry);
        screenshots.push(screenshot);
      }
    }

    console.log(
      '[ScreenshotService] Total loaded from folder:',
      screenshots.length,
      'missing:',
      screenshots.filter((s) => s.missing).length
    );
    return screenshots;
  }
}
