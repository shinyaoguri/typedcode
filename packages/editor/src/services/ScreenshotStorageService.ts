/**
 * ScreenshotStorageService - SessionStorageServiceへの委譲ラッパー
 * スクリーンショット画像のCRUD操作とエクスポート機能を提供
 *
 * 注: スクリーンショットはセッションDBに統合されています
 */

import type { StoredScreenshot } from '@typedcode/shared';
import type { SessionStorageService } from './SessionStorageService.js';

/** ZIP の `screenshots/manifest.json` の 1 件 */
export interface ScreenshotManifestEntry
  extends Pick<
    StoredScreenshot,
    'imageHash' | 'captureType' | 'eventSequence' | 'timestamp' | 'createdAt' | 'displayInfo'
  > {
  index: number;
  filename: string;
  fileSizeBytes: number;
}

/** ZIP に入れる撮影 1 枚。画像と明細を組で持つ */
export interface ScreenshotForExport {
  entry: ScreenshotManifestEntry;
  imageBlob: Blob;
}

/** 証明に残っている撮影 1 回の記録のうち、端末の画像を引くのに使うもの */
export interface RecordedCapture {
  imageHash: string;
  /** 端末の画像の主キー。記録に無ければ undefined */
  storageKey: string | undefined;
}

export class ScreenshotStorageService {
  private sessionService: SessionStorageService;
  private sessionId: string | null = null;

  constructor(sessionService: SessionStorageService) {
    this.sessionService = sessionService;
  }

  /**
   * セッションIDを設定
   */
  setSessionId(sessionId: string): void {
    this.sessionId = sessionId;
    console.log('[ScreenshotStorage] Session ID set:', sessionId);
  }

  /**
   * 現在のセッションIDを取得
   */
  getSessionId(): string | null {
    return this.sessionId;
  }

  /**
   * 初期化（SessionStorageServiceは既に初期化済みのため何もしない）
   */
  async initialize(): Promise<void> {
    // SessionStorageServiceは既に初期化されているはず
    console.log('[ScreenshotStorage] Initialized (delegating to SessionStorageService)');
  }

  /**
   * スクリーンショットを保存
   * @returns 保存されたレコードのID
   */
  async save(screenshot: Omit<StoredScreenshot, 'id'>): Promise<string> {
    if (!this.sessionId) {
      throw new Error('Session ID not set');
    }

    const id = crypto.randomUUID();
    await this.sessionService.saveScreenshot({
      id,
      sessionId: this.sessionId,
      ...screenshot,
    });

    return id;
  }

  /**
   * IDでスクリーンショットを取得
   */
  async getById(id: string): Promise<StoredScreenshot | null> {
    const screenshot = await this.sessionService.getScreenshotById(id);
    return screenshot;
  }

  /**
   * 全スクリーンショットを取得（タイムスタンプ順）
   */
  async getAll(): Promise<StoredScreenshot[]> {
    if (!this.sessionId) {
      return [];
    }
    return this.sessionService.getScreenshotsBySession(this.sessionId);
  }

  /**
   * 特定のイベントシーケンス以降のスクリーンショットを取得
   */
  async getByEventSequenceRange(startSequence: number, endSequence?: number): Promise<StoredScreenshot[]> {
    const all = await this.getAll();
    return all.filter((s) => {
      if (s.eventSequence < startSequence) return false;
      if (endSequence !== undefined && s.eventSequence > endSequence) return false;
      return true;
    });
  }

  /**
   * スクリーンショットを削除
   */
  async delete(id: string): Promise<void> {
    await this.sessionService.deleteScreenshot(id);
  }

  /**
   * 全スクリーンショットを削除
   */
  async clear(): Promise<void> {
    if (!this.sessionId) {
      return;
    }
    await this.sessionService.clearScreenshotsBySession(this.sessionId);
  }

  /**
   * 古いスクリーンショットを削除（容量管理）
   * @param maxCount 保持する最大件数
   * @returns 削除された件数
   */
  async pruneOld(maxCount: number): Promise<number> {
    const all = await this.getAll();
    if (all.length <= maxCount) {
      return 0;
    }

    // タイムスタンプでソート（古い順）
    const sorted = all.sort((a, b) => a.timestamp - b.timestamp);
    const toDelete = sorted.slice(0, all.length - maxCount);

    for (const screenshot of toDelete) {
      await this.delete(screenshot.id);
    }

    console.log(`[ScreenshotStorage] Pruned ${toDelete.length} old screenshots`);
    return toDelete.length;
  }

  /**
   * スクリーンショット数を取得
   */
  async count(): Promise<number> {
    return this.sessionService.getScreenshotCount(this.sessionId ?? undefined);
  }

  /**
   * 書き出す ZIP に入れる撮影を、画像と明細の組で、撮影の時刻の順に取得する (#1181 / #1215)。
   *
   * 返すのは `captures` (書き出した証明が記録した撮影) に当たるものだけ。端末には閉じたタブだけが記録した画像も残っている
   * ので、全部を渡すと裏付けの無い画像が ZIP に入る。前のセッションの画像も要る (開き直したタブが記録している) ので、
   * 今のセッションでは絞らない。画像と明細を別々に読むと、その間に保存された撮影で食い違うので、読み取った同じ行から
   * 両方を作る。端末の画像は消さない。
   */
  async getForExport(captures: readonly RecordedCapture[]): Promise<ScreenshotForExport[]> {
    const screenshots = await this.findRecorded(captures);
    // `timestamp` はタブの記録の開始からの相対で、セッションをまたぐと比べられない
    screenshots.sort((a, b) => a.createdAt - b.createdAt);

    const sameName = new Map<string, number>();
    return screenshots.map((screenshot, index) => {
      // ファイル名: screenshot_000000_TIMESTAMP.jpg (eventSequence はいつも 0)
      const timestamp = new Date(screenshot.createdAt).toISOString().replace(/[:.]/g, '-');
      const base = `screenshot_${screenshot.eventSequence.toString().padStart(6, '0')}_${timestamp}`;
      // 時計が戻ると別のセッションの撮影と同じ時刻になりうる。ZIP の中で上書きすると、明細と画像が食い違う
      const nth = (sameName.get(base) ?? 0) + 1;
      sameName.set(base, nth);
      return {
        imageBlob: screenshot.imageBlob,
        entry: {
          index,
          filename: nth === 1 ? `${base}.jpg` : `${base}_${nth}.jpg`,
          imageHash: screenshot.imageHash,
          captureType: screenshot.captureType,
          eventSequence: screenshot.eventSequence,
          timestamp: screenshot.timestamp,
          createdAt: screenshot.createdAt,
          displayInfo: screenshot.displayInfo,
          fileSizeBytes: screenshot.imageBlob.size,
        },
      };
    });
  }

  /**
   * 記録に当たる端末の画像。主キーで引き、ハッシュが記録と違うものは入れない。
   * キーの無い記録は、今のセッションの中からハッシュで引く
   */
  private async findRecorded(captures: readonly RecordedCapture[]): Promise<StoredScreenshot[]> {
    const hashByKey = new Map<string, string>();
    const hashesWithoutKey = new Set<string>();
    for (const { imageHash, storageKey } of captures) {
      if (storageKey) hashByKey.set(storageKey, imageHash);
      else hashesWithoutKey.add(imageHash);
    }

    const found: StoredScreenshot[] = [];
    if (hashByKey.size > 0) {
      const stored = await this.sessionService.getScreenshotsByIds([...hashByKey.keys()]);
      found.push(...stored.filter((screenshot) => screenshot.imageHash === hashByKey.get(screenshot.id)));
    }
    if (hashesWithoutKey.size > 0) {
      const foundIds = new Set(found.map((screenshot) => screenshot.id));
      const current = await this.getAll();
      found.push(...current.filter(({ id, imageHash }) => hashesWithoutKey.has(imageHash) && !foundIds.has(id)));
    }
    return found;
  }

  /**
   * データベース接続を閉じる（何もしない - SessionStorageServiceが管理）
   */
  close(): void {
    // SessionStorageServiceが管理するため何もしない
    console.log('[ScreenshotStorage] Close called (no-op, managed by SessionStorageService)');
  }
}
