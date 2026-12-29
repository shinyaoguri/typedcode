/**
 * ScreenshotTracker - スクリーンショットイベントの追跡
 * ScreenCaptureServiceとScreenshotStorageServiceを統合し、
 * ハッシュチェーンへのイベント記録を管理
 */

import type {
  ScreenshotCaptureData,
  ScreenshotCaptureType,
  DisplayInfo,
  ScreenShareStartData,
  ScreenShareStopData,
  ScreenShareOptOutData,
  typingProofV2,
} from '@typedcode/shared';
import {
  ScreenCaptureService,
  type CaptureFailureReason,
  type ScreenCaptureOptions,
} from '../services/ScreenCaptureService.js';
import {
  type RecordedCapture,
  ScreenshotStorageService,
  type ScreenshotForExport,
} from '../services/ScreenshotStorageService.js';
import type { SessionStorageService } from '../services/SessionStorageService.js';
import { ScreenShareGuide } from '../ui/components/ScreenShareGuide.js';
import { t } from '../i18n/index.js';
import { ScreenshotTrackerState } from './ScreenshotTrackerState.js';

/** スクリーンショット撮影イベント */
export interface ScreenshotCaptureEvent {
  type: 'screenshotCapture';
  data: ScreenshotCaptureData;
  description: string;
}

/** 画面共有開始イベント */
export interface ScreenShareStartEvent {
  type: 'screenShareStart';
  data: ScreenShareStartData;
  description: string;
}

/** 画面共有停止イベント */
export interface ScreenShareStopEvent {
  type: 'screenShareStop';
  data: ScreenShareStopData;
  description: string;
}

/** 画面共有オプトアウトイベント */
export interface ScreenShareOptOutEvent {
  type: 'screenShareOptOut';
  data: ScreenShareOptOutData;
  description: string;
}

/** スクリーンショットトラッカーイベント（全種類） */
export type ScreenshotTrackerEvent =
  ScreenshotCaptureEvent | ScreenShareStartEvent | ScreenShareStopEvent | ScreenShareOptOutEvent;

/** 共有中の撮影の失敗 (typing-proof@2 だけ。#1143) */
export interface ScreenshotFailedEvent {
  type: 'screenshotFailed';
  data: typingProofV2.ScreenshotFailedDataV2;
  description: string;
}

/** 撮影の失敗のコールバック。記録できる仕様のタブが限られるので、ほかのイベントと分けて渡す */
export type ScreenshotFailureCallback = (event: ScreenshotFailedEvent) => void;

/** スクリーンショットトラッカーコールバック */
export type ScreenshotTrackerCallback = (event: ScreenshotTrackerEvent) => void;

/** ストリーム停止時のコールバック */
export type StreamStoppedCallback = () => void;

/** スクリーンショットトラッカーオプション */
export interface ScreenshotTrackerOptions {
  /** 定期キャプチャ間隔（ミリ秒） */
  periodicIntervalMs?: number;
  /** フォーカス喪失後のキャプチャ遅延（ミリ秒） */
  focusLostDelayMs?: number;
  /** JPEG品質 (0-1) */
  jpegQuality?: number;
}

export class ScreenshotTracker {
  private captureService: ScreenCaptureService;
  private storageService: ScreenshotStorageService;
  private screenShareGuide: ScreenShareGuide;
  private callback: ScreenshotTrackerCallback | null = null;
  private failureCallback: ScreenshotFailureCallback | null = null;
  private streamStoppedCallback: StreamStoppedCallback | null = null;
  private state: ScreenshotTrackerState;
  /** callback を付ける前に共有が始まり、開始のイベントをまだ記録していない (#978) */
  private pendingStartEvent = false;
  /** dispose の回数。保存の途中で破棄されたかを見分ける (#724) */
  private disposals = 0;

  constructor(sessionService: SessionStorageService, options?: ScreenshotTrackerOptions) {
    const captureOptions: ScreenCaptureOptions = {
      periodicIntervalMs: options?.periodicIntervalMs,
      focusLostDelayMs: options?.focusLostDelayMs,
      jpegQuality: options?.jpegQuality,
      onFailure: (captureType, reason) => this.emitFailure(captureType, reason),
    };

    this.captureService = new ScreenCaptureService(captureOptions);
    this.storageService = new ScreenshotStorageService(sessionService);
    this.screenShareGuide = new ScreenShareGuide();
    this.state = new ScreenshotTrackerState();
  }

  /**
   * セッションIDを設定（ScreenshotStorageServiceに委譲）
   */
  setSessionId(sessionId: string): void {
    this.storageService.setSessionId(sessionId);
  }

  // ========================================
  // 静的メソッド
  // ========================================

  /**
   * Screen Capture APIがサポートされているかチェック
   */
  static isSupported(): boolean {
    return ScreenCaptureService.isSupported();
  }

  /**
   * ストレージサービスを取得（LogViewerでのプレビュー用）
   */
  getStorageService(): ScreenshotStorageService {
    return this.storageService;
  }

  // ========================================
  // コールバック設定
  // ========================================

  /**
   * コールバックを設定
   */
  setCallback(callback: ScreenshotTrackerCallback): void {
    this.callback = callback;
  }

  /**
   * 撮影の失敗のコールバックを設定 (#1143)
   */
  setFailureCallback(callback: ScreenshotFailureCallback): void {
    this.failureCallback = callback;
  }

  /**
   * ストリーム停止時のコールバックを設定
   */
  setStreamStoppedCallback(callback: StreamStoppedCallback): void {
    this.streamStoppedCallback = callback;
    // ScreenCaptureServiceにも設定
    this.captureService.setStreamEndedCallback(() => {
      // 停止イベントを発火
      this.emitScreenShareStopEvent('stream_ended');
      this.state.attached = false;
      callback();
    });
  }

  /**
   * キャプチャ保存の有効/無効を設定
   * タブがない場合は無効にして、不要なスクリーンショット保存を防ぐ
   */
  setCaptureEnabled(enabled: boolean): void {
    this.state.captureEnabled = enabled;
    console.log(`[ScreenshotTracker] Capture ${enabled ? 'enabled' : 'disabled'}`);
  }

  // ========================================
  // オプトアウト管理
  // ========================================

  /**
   * callback を付ける前に始まった共有の開始を、いま 1 回だけ記録する (#978)。起動時の opt-out
   * (`emitScreenShareOptOutEvent`) と同じく、起動 (`app/initializeApp.ts`) の Phase 5.5 (callback を付けた後) で呼ぶ。
   * その間に共有が止まっていれば記録しない (停止は callback が無いので記録されず、開始だけが残るのを避ける)。
   */
  emitPendingScreenShareStartEvent(): void {
    if (!this.pendingStartEvent) return;
    this.pendingStartEvent = false;
    if (!this.state.attached) return;
    this.emitScreenShareStartEvent();
  }

  /**
   * 画面共有オプトアウト状態を取得
   */
  isOptedOut(): boolean {
    return this.state.optedOut;
  }

  /**
   * 画面共有オプトアウト状態を設定
   */
  setOptedOut(value: boolean): void {
    this.state.optedOut = value;
    console.log(`[ScreenshotTracker] Opted out: ${value}`);
  }

  /**
   * 画面共有オプトアウトイベントを発火
   */
  emitScreenShareOptOutEvent(): void {
    if (!this.callback) {
      console.warn('[ScreenshotTracker] Cannot emit opt-out event: no callback set');
      return;
    }

    const data: ScreenShareOptOutData = {
      timestamp: this.state.getRelativeTimestamp(),
      reason: 'user_choice',
      acknowledged: true,
    };

    const description = t('events.screenShareOptOut') ?? 'Screen sharing opt-out selected';

    this.callback({
      type: 'screenShareOptOut',
      data,
      description,
    });

    this.state.optedOut = true;
    console.log('[ScreenshotTracker] Screen share opt-out event emitted');
  }

  // ========================================
  // ライフサイクル
  // ========================================

  /** 保存先 (セッション DB) を使えるようにする。セッションごとに sessionId で分かれている */
  private async openStorage(): Promise<boolean> {
    try {
      await this.storageService.initialize();
      const existingCount = await this.storageService.count();
      console.log(`[ScreenshotTracker] Storage initialized, ${existingCount} existing screenshots`);
      return true;
    } catch (error) {
      console.error('[ScreenshotTracker] Failed to initialize storage:', error);
      return false;
    }
  }

  /**
   * 許可を要求してトラッキングを開始
   *
   * 画面の要求 (`getDisplayMedia`) は、呼ばれた同じタスクの中で始める。WebKit は、押した操作から非同期の待ちを
   * 挟んだ要求を拒否する (#1588)。保存先は並行して開き、開けなければ始めた共有を止める。
   * @param requireMonitor trueの場合、画面全体(monitor)のみを許可
   * @returns 結果オブジェクト { success, error?, displaySurface? }
   */
  async requestPermissionAndAttach(requireMonitor = true): Promise<{
    success: boolean;
    error?: string;
    displaySurface?: string;
  }> {
    if (this.state.attached) {
      return { success: true };
    }

    const permission = this.captureService.requestPermission(requireMonitor);
    const storage = this.openStorage();
    const result = await permission;
    if (!result.granted) {
      console.warn('[ScreenshotTracker] Permission not granted:', result.error);
      // エラーダイアログは呼び出し元(ScreenCaptureDialogs)で表示される
      return {
        success: false,
        error: result.error,
        displaySurface: result.displaySurface,
      };
    }
    if (!(await storage)) {
      this.captureService.stopSharing();
      return { success: false, error: 'storage_init_failed' };
    }

    // キャプチャコールバックを設定
    this.captureService.setCallback((imageBlob, imageHash, captureType, displayInfo) => {
      // displayInfoを保存（停止イベント用）
      this.state.currentDisplayInfo = displayInfo;
      this.handleCapture(imageBlob, imageHash, captureType, displayInfo);
    });

    // ストリーム停止コールバックを再設定（requestPermission後に必要）
    if (this.streamStoppedCallback) {
      this.captureService.setStreamEndedCallback(() => {
        // 停止イベントを発火
        this.emitScreenShareStopEvent('stream_ended');
        this.state.attached = false;
        this.streamStoppedCallback?.();
      });
    }

    // 定期キャプチャを開始
    this.captureService.startPeriodicCapture();

    // 再開（resume）かどうかを判定（既にセッションが開始されていた場合）
    const isResume = this.state.initialized;

    // 初期displayInfoを設定（キャプチャ前に開始イベントを発火するため）
    const displayInfo: DisplayInfo = {
      width: window.screen.width,
      height: window.screen.height,
      devicePixelRatio: window.devicePixelRatio,
      displaySurface: result.displaySurface,
    };

    // 状態を更新
    this.state.setShareStarted(result.displaySurface ?? 'unknown', displayInfo);

    // 画面共有開始/再開イベントを発火
    if (isResume) {
      this.emitScreenShareResumedEvent();
    } else {
      this.emitScreenShareStartEvent();
    }

    // Chrome共有ダイアログの「非表示」ボタンを押すよう促すガイドを表示
    this.screenShareGuide.show();

    console.log(`[ScreenshotTracker] ${isResume ? 'Resumed' : 'Attached'} and started`);

    return { success: true, displaySurface: result.displaySurface };
  }

  /**
   * トラッキングを停止
   */
  detach(): void {
    if (!this.state.attached) return;

    this.captureService.stopPeriodicCapture();
    this.state.attached = false;
    console.log('[ScreenshotTracker] Detached');
  }

  // ========================================
  // フォーカスイベント連携
  // ========================================

  /**
   * フォーカス喪失を通知（VisibilityTrackerから呼び出される）
   */
  notifyFocusLost(): void {
    if (this.state.attached) {
      this.captureService.handleFocusLost();
    }
  }

  /**
   * フォーカス復帰を通知
   */
  notifyFocusRegained(): void {
    if (this.state.attached) {
      this.captureService.handleFocusRegained();
    }
  }

  // ========================================
  // 記録の開始時刻
  // ========================================

  /**
   * TypingProofの開始時刻を設定
   * スクリーンショットのタイムスタンプをハッシュチェーンと同じ相対時間で記録するため
   */
  setProofStartTime(startTime: number): void {
    this.state.proofStartTime = startTime;
  }

  // ========================================
  // エクスポート
  // ========================================

  /**
   * 書き出す ZIP に入れる撮影 (`captures` に当たるもの) を、画像と明細の組で取得
   */
  async getScreenshotsForExport(captures: readonly RecordedCapture[]): Promise<ScreenshotForExport[]> {
    return this.storageService.getForExport(captures);
  }

  // ========================================
  // 内部メソッド
  // ========================================

  /**
   * キャプチャ完了時のハンドラ
   */
  private async handleCapture(
    imageBlob: Blob,
    imageHash: string,
    captureType: ScreenshotCaptureType,
    displayInfo: DisplayInfo
  ): Promise<void> {
    // キャプチャ保存が無効の場合はスキップ（タブがない場合など）
    if (!this.state.captureEnabled) {
      console.debug('[ScreenshotTracker] Capture skipped - capture disabled');
      return;
    }

    // チェーンへの記録先（callback）が無いときは保存しない。
    // export ZIP の manifest に入る画像は、必ずチェーン上の screenshotCapture に
    // 裏付けられていなければならない（無いと verifier が tampered と判定する。#503）。
    // 試験ゲート中などタブが無い間は callback が null のまま撮影が走る。
    const callback = this.callback;
    if (!callback) {
      console.debug('[ScreenshotTracker] Capture skipped - no callback (cannot record to chain)');
      return;
    }

    // TypingProofと同じ相対時間を使用（performance.now() - startTime）
    const timestamp = this.state.getRelativeTimestamp();
    const createdAt = Date.now();
    const disposals = this.disposals;

    // ストレージに保存
    try {
      const storageKey = await this.storageService.save({
        imageHash,
        imageBlob,
        captureType,
        timestamp,
        createdAt,
        displayInfo,
        // 使わない項目。1 枚の画像は開いているタブごとに別の番号で記録されるので、1 つの番号では対応を表せない
        // (対応は imageHash で引く)。ZIP の明細の形を変えないために 0 を入れる
        eventSequence: 0,
      });

      // 保存している間に破棄された・記録が止まった (アイドル停止、タブが無くなった) ときは、チェーンに載らないので
      // 画像も残さない (#503 / #724)
      if (disposals !== this.disposals || !this.state.captureEnabled) {
        console.debug('[ScreenshotTracker] Capture dropped - recording stopped while saving');
        await this.storageService.delete(storageKey);
        return;
      }

      // イベントデータを作成
      const eventData: ScreenshotCaptureData = {
        imageHash,
        captureType,
        timestamp,
        displayInfo,
        storageKey,
        fileSizeBytes: imageBlob.size,
      };

      // 説明文を生成
      const description = this.generateDescription(captureType);

      // コールバックを呼び出し
      callback({
        type: 'screenshotCapture',
        data: eventData,
        description,
      });

      console.log(`[ScreenshotTracker] Screenshot recorded: ${captureType}`);
    } catch (error) {
      console.error('[ScreenshotTracker] Failed to save screenshot:', error);
      // 撮れたが残せなかった。画像もチェーンのイベントも無いので、撮れなかったのと同じ
      if (disposals === this.disposals) this.emitFailure(captureType, 'other');
    }
  }

  /**
   * 撮影の失敗を知らせる (#1143)。例外の文面は渡さない。記録が止まっている間 (タブが無い・アイドル停止) は、
   * 撮れても残さないので、失敗も残さない
   */
  private emitFailure(captureType: ScreenshotCaptureType, reason: CaptureFailureReason): void {
    if (!this.state.captureEnabled) return;
    this.failureCallback?.({
      type: 'screenshotFailed',
      data: { captureType, reason },
      description: t('events.screenshotFailed'),
    });
  }

  /**
   * キャプチャタイプに応じた説明文を生成
   */
  private generateDescription(captureType: ScreenshotCaptureType): string {
    switch (captureType) {
      case 'periodic':
        return t('screenCapture.capturedPeriodic') ?? 'Periodic screenshot captured';
      case 'focusLost':
        return t('screenCapture.capturedFocusLost') ?? 'Screenshot captured after focus lost';
      case 'focusRegained':
        return t('screenCapture.capturedFocusRegained') ?? 'Screenshot captured on return to the editor';
      case 'manual':
        return t('screenCapture.capturedManual') ?? 'Manual screenshot captured';
      default:
        return t('screenCapture.captured') ?? 'Screenshot captured';
    }
  }

  /**
   * 画面共有開始イベントを発火
   */
  private emitScreenShareStartEvent(): void {
    if (!this.state.currentDisplayInfo) return;
    // 起動時の選択ダイアログで共有を始めると、記録先の callback (Phase 5) より前にここへ来る。
    // 捨てずに覚えておき、callback を付けた後で `emitPendingScreenShareStartEvent` が記録する (#978)
    if (!this.callback) {
      this.pendingStartEvent = true;
      return;
    }
    this.pendingStartEvent = false;

    const data: ScreenShareStartData = {
      displaySurface: this.state.currentDisplaySurface ?? 'unknown',
      displayInfo: this.state.currentDisplayInfo,
      timestamp: this.state.getShareStartRelativeTimestamp(),
    };

    const description = t('events.screenShareStart') ?? 'Screen sharing started';

    this.callback({
      type: 'screenShareStart',
      data,
      description,
    });

    console.log('[ScreenshotTracker] Screen share start event emitted');
  }

  /**
   * 画面共有再開イベントを発火
   */
  private emitScreenShareResumedEvent(): void {
    if (!this.callback || !this.state.currentDisplayInfo) return;

    const data: ScreenShareStartData = {
      displaySurface: this.state.currentDisplaySurface ?? 'unknown',
      displayInfo: this.state.currentDisplayInfo,
      timestamp: this.state.getShareStartRelativeTimestamp(),
    };

    const description = t('events.screenShareResumed') ?? 'Screen sharing resumed';

    this.callback({
      type: 'screenShareStart', // 既存の型を再利用（データ構造は同じ）
      data,
      description,
    });

    console.log('[ScreenshotTracker] Screen share resumed event emitted');
  }

  /**
   * 画面共有停止イベントを発火
   */
  private emitScreenShareStopEvent(reason: 'user_stopped' | 'stream_ended' | 'error'): void {
    if (!this.callback) return;

    const duration = this.state.getShareDuration();

    const data: ScreenShareStopData = {
      reason,
      timestamp: this.state.getRelativeTimestamp(),
      duration,
    };

    const description = t('events.screenShareStop') ?? 'Screen sharing stopped';

    this.callback({
      type: 'screenShareStop',
      data,
      description,
    });

    // 状態をリセット
    this.state.resetShareState();

    console.log(`[ScreenshotTracker] Screen share stop event emitted: ${reason}, duration: ${duration}ms`);
  }

  // ========================================
  // リソース管理
  // ========================================

  /**
   * ストレージをクリア
   */
  async clearStorage(): Promise<void> {
    await this.storageService.clear();
  }

  /**
   * リソースを解放
   */
  dispose(): void {
    this.disposals++;
    this.detach();
    this.captureService.dispose();
    this.storageService.close();
    this.screenShareGuide.hide();
    this.callback = null;
    this.failureCallback = null;
    this.state.reset();
    console.log('[ScreenshotTracker] Disposed');
  }
}
