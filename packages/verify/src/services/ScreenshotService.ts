/**
 * ScreenshotService - スクリーンショットの読み込みとハッシュ検証
 *
 * フォルダとフォルダの中の ZIP から読む。読んだ画像の持ち主はタブの `screenshots` で、ここには残さない
 * (表示用の URL は `screenshotImageUrl.ts`。#1284)
 */

import type JSZip from 'jszip';
import { checkScreenshotImage, readZipEntryBytes } from '@typedcode/shared';
import type { ZipExtractionBudget } from '@typedcode/shared';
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
   * ZIPファイルからスクリーンショットを読み込む
   * 画像ファイルが欠損している場合も、マニフェストエントリを保持（verified=false, missing=true）
   */
  async loadFromZip(
    zip: JSZip,
    manifest: ScreenshotManifest,
    /**
     * 検証済みチェーンが記録した screenshotCapture の imageHash 集合 (全 proof 横断)。
     * manifest だけが指す (チェーンに無い) ハッシュを改ざんとして検出するために使う。
     * manifest と画像は未署名なのでセットで差し替え可能 — 改ざん不能なチェーンが唯一の真正記録。
     *
     * **必須引数**: 省略できると `isChainBackedImageHash` が常に true に退化して
     * チェーン裏付け検査が黙って無効化される (#212 の原因)。空集合は「チェーンに記録が無い
     * 旧 proof」として shared 側が対象外扱いにする。
     */
    chainImageHashes: ReadonlySet<string>,
    /**
     * ZIP 1 個ぶんの展開予算 (#234)。申告 uncompressedSize は詐称できるので、実バイトを
     * 計上するこの予算だけが展開量の歯止めになる。`ZipFileProcessor` が作った同じ
     * インスタンスを渡すこと (extractFiles と合算され、同じエントリは二重計上されない)。
     */
    budget: ZipExtractionBudget
  ): Promise<VerifyScreenshot[]> {
    const screenshots: VerifyScreenshot[] = [];

    console.log('[ScreenshotService] Loading from ZIP, manifest entries:', manifest.screenshots.length);

    for (const entry of manifest.screenshots) {
      console.log('[ScreenshotService] Processing entry:', {
        index: entry.index,
        filename: entry.filename,
        timestamp: entry.timestamp,
      });
      const imagePath = `screenshots/${entry.filename}`;
      const imageFile = zip.file(imagePath);

      if (imageFile) {
        try {
          const blob = new Blob([await readZipEntryBytes(imageFile, budget)]);

          // ハッシュ検証: 画像とハッシュが一致しても、そのハッシュがチェーンに無ければ
          // manifest+画像が揃って差し替えられた疑い (manifest は未署名・チェーンは改ざん不能)。
          // 判定は shared の単一実装 (#147: verify-cli と結論を揃える)。
          const { verified, tampered } = await checkScreenshotImage(
            await blob.arrayBuffer(),
            entry.imageHash,
            chainImageHashes
          );
          console.log(`[ScreenshotService] Image ${entry.filename}: verified=${verified}, tampered=${tampered}`);

          // ユニークIDとしてマニフェストのindexを使用（eventSequenceは重複の可能性あり）
          const screenshot: VerifyScreenshot = {
            id: `ss-${entry.index}`,
            filename: entry.filename,
            imageHash: entry.imageHash,
            captureType: entry.captureType,
            eventSequence: entry.eventSequence,
            timestamp: entry.timestamp,
            imageUrl: null, // 遅延読み込み
            imageBlob: blob,
            verified,
            missing: false,
            tampered,
            displayInfo: entry.displayInfo,
            fileSizeBytes: entry.fileSizeBytes,
          };

          screenshots.push(screenshot);
        } catch (error) {
          // 画像読み込みエラー（破損など）の場合
          console.warn(`[ScreenshotService] Failed to load image ${entry.filename}:`, error);
          const screenshot = this.createMissingScreenshot(entry);
          screenshots.push(screenshot);
        }
      } else {
        // 画像ファイルが欠損している場合もエントリを作成
        console.warn(`[ScreenshotService] Image file missing: ${entry.filename}`);
        const screenshot = this.createMissingScreenshot(entry);
        screenshots.push(screenshot);
      }
    }

    console.log(
      '[ScreenshotService] Total loaded:',
      screenshots.length,
      'missing:',
      screenshots.filter((s) => s.missing).length
    );
    return screenshots;
  }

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
    /** loadFromZip と同じ (必須)。検証済みチェーンが記録した imageHash 集合。 */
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

        // ハッシュ検証 (チェーン突合は loadFromZip と同じ。判定は shared の単一実装 #147)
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
