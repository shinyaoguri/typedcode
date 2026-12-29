/**
 * ScreenCaptureService - Screen Capture API管理
 * 画面キャプチャの取得、権限管理、ストリーム管理を担当
 */

import type {
  ScreenshotCaptureType,
  DisplayInfo,
  ScreenCapturePermissionState,
  typingProofV2,
} from '@typedcode/shared';
import { DEFAULT_FOCUS_CAPTURE_LIMITS, FocusCaptureLimiter, type FocusCaptureLimits } from './FocusCaptureLimiter.js';

/** 撮影できなかった理由 */
export type CaptureFailureReason = typingProofV2.ScreenshotFailureReasonV2;

/** 共有中の撮影の失敗を受け取るコールバック (#1143)。撮影の重なりは次の 1 回に合流するので、失敗に数えない */
export type CaptureFailureCallback = (captureType: ScreenshotCaptureType, reason: CaptureFailureReason) => void;

/** Screen Captureオプション */
export interface ScreenCaptureOptions {
  /** JPEG品質 (0-1) デフォルト: 0.4 */
  jpegQuality?: number;
  /** 定期キャプチャ間隔（ミリ秒） デフォルト: 30000 (30秒) */
  periodicIntervalMs?: number;
  /** 離脱中の繰り返し撮影を始めるまでの遅延（ミリ秒） デフォルト: 5000 (5秒)。離脱の直後の 1 枚はこれを待たない */
  focusLostDelayMs?: number;
  /** フォーカス喪失中のキャプチャ間隔（ミリ秒） デフォルト: 5000 (5秒) */
  focusLostIntervalMs?: number;
  /** 離脱の直後・復帰時の撮影の上限 (#724)。デフォルト: 最小間隔 2 秒・1 分 12 枚 */
  focusCaptureLimits?: FocusCaptureLimits;
  /** 共有中の撮影が失敗したときに呼ぶ */
  onFailure?: CaptureFailureCallback;
}

/** キャプチャ結果 */
export interface CaptureResult {
  success: boolean;
  imageBlob?: Blob;
  imageHash?: string;
  displayInfo?: DisplayInfo;
  error?: string;
}

/** キャプチャコールバック */
export type ScreenCaptureCallback = (
  imageBlob: Blob,
  imageHash: string,
  captureType: ScreenshotCaptureType,
  displayInfo: DisplayInfo
) => void;

/** ストリーム停止コールバック */
export type StreamEndedCallback = () => void;

type CaptureSettings = Required<Omit<ScreenCaptureOptions, 'onFailure'>>;

/** デフォルト設定 */
const DEFAULT_OPTIONS: CaptureSettings = {
  jpegQuality: 0.1, // 容量削減のため圧縮率を高める
  periodicIntervalMs: 30000, // 30秒
  focusLostDelayMs: 5000, // 5秒後から繰り返しの撮影を開始
  focusLostIntervalMs: 5000, // フォーカス喪失中は5秒ごとに撮影
  focusCaptureLimits: DEFAULT_FOCUS_CAPTURE_LIMITS,
};

// HMRによる複数インスタンス生成を防ぐためのグローバルタイマーID追跡
declare global {
  interface Window {
    __screencapture_timer_id?: number;
  }
}

export class ScreenCaptureService {
  private mediaStream: MediaStream | null = null;
  private videoElement: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;

  private periodicTimer: number | null = null;
  private focusLostTimer: number | null = null;

  private options: CaptureSettings;
  private callback: ScreenCaptureCallback | null = null;
  private onFailure: CaptureFailureCallback | null;
  private streamEndedCallback: StreamEndedCallback | null = null;
  private isCapturing = false;
  /**
   * 共有の世代 (#724)。共有の停止・破棄・やり直しで進める。撮影は非同期なので、始めた世代と違っていれば
   * 結果を捨てる (止めた共有の画像を、記録先が変わった後のチェーンに載せない)
   */
  private generation = 0;
  /** 離脱を通知されてから、まだ復帰していない */
  private isAway = false;
  /** 撮影を待っている離脱・復帰の要求。最後の 1 件だけを持つ (撮影中・上限の待ちの間に来た分は合流する) */
  private pendingFocusCapture: 'focusLost' | 'focusRegained' | null = null;
  /** 上限が明けるのを待つタイマー */
  private focusCaptureTimer: number | null = null;
  /** 撮影中に来た、離脱・復帰の直後以外の要求 (定期・離脱中の繰り返し)。最後の 1 件だけを持つ */
  private mergedCapture: ScreenshotCaptureType | null = null;
  private readonly focusCaptureLimiter: FocusCaptureLimiter;
  private permissionState: ScreenCapturePermissionState = 'prompt';

  constructor(options?: ScreenCaptureOptions) {
    // undefinedの値はデフォルトで上書きしないようにフィルタリング
    this.options = {
      jpegQuality: options?.jpegQuality ?? DEFAULT_OPTIONS.jpegQuality,
      periodicIntervalMs: options?.periodicIntervalMs ?? DEFAULT_OPTIONS.periodicIntervalMs,
      focusLostDelayMs: options?.focusLostDelayMs ?? DEFAULT_OPTIONS.focusLostDelayMs,
      focusLostIntervalMs: options?.focusLostIntervalMs ?? DEFAULT_OPTIONS.focusLostIntervalMs,
      focusCaptureLimits: options?.focusCaptureLimits ?? DEFAULT_OPTIONS.focusCaptureLimits,
    };
    this.onFailure = options?.onFailure ?? null;
    this.focusCaptureLimiter = new FocusCaptureLimiter(this.options.focusCaptureLimits);
    console.log('[ScreenCapture] Initialized with options:', this.options);
  }

  // ========================================
  // 静的メソッド
  // ========================================

  /**
   * Screen Capture APIの利用可否をチェック
   */
  static isSupported(): boolean {
    return !!navigator.mediaDevices?.getDisplayMedia;
  }

  // ========================================
  // 権限管理
  // ========================================

  /**
   * 画面共有の許可を要求
   * ユーザーにディスプレイ選択ダイアログを表示
   * @param requireMonitor trueの場合、画面全体(monitor)のみを許可
   */
  async requestPermission(requireMonitor = true): Promise<{
    granted: boolean;
    error?: string;
    displaySurface?: string;
  }> {
    if (!ScreenCaptureService.isSupported()) {
      this.permissionState = 'unavailable';
      return { granted: false, error: 'Screen Capture API not supported' };
    }

    try {
      // getDisplayMediaを呼び出してユーザーにディスプレイ選択を促す
      this.mediaStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          displaySurface: 'monitor', // 画面全体を推奨
          cursor: 'always', // カーソルも含める
        } as MediaTrackConstraints,
        audio: false,
      });

      // 選択されたdisplaySurfaceを確認
      const track = this.mediaStream.getVideoTracks()[0];
      const settings = track?.getSettings();
      const displaySurface = settings?.displaySurface as string | undefined;

      console.log('[ScreenCapture] Selected displaySurface:', displaySurface, 'settings:', settings);

      // 画面全体(monitor)が必須の場合、それ以外を拒否
      if (requireMonitor && displaySurface !== 'monitor') {
        console.warn('[ScreenCapture] Non-monitor surface selected:', displaySurface);
        this.stopSharing();
        return {
          granted: false,
          error: 'monitor_required',
          displaySurface,
        };
      }

      // 内部のビデオ要素とキャンバスをセットアップ
      await this.setupCaptureElements();

      // ストリーム終了（ユーザーが共有を停止）を監視
      const stream = this.mediaStream;
      track?.addEventListener('ended', () => {
        // 共有をやり直した後に届いた、前の共有の終了では止めない
        if (this.mediaStream === stream) this.handleStreamEnded();
      });

      this.permissionState = 'granted';
      console.log('[ScreenCapture] Permission granted');
      return { granted: true, displaySurface };
    } catch (error) {
      const err = error as Error;
      console.error('[ScreenCapture] Permission request failed:', err.message);

      if (err.name === 'NotAllowedError') {
        this.permissionState = 'denied';
        return { granted: false, error: 'User denied screen capture permission' };
      }

      return { granted: false, error: err.message };
    }
  }

  /** 始めた画面共有を止め、もう一度要求できる状態に戻す (続けられない理由が共有の後で分かったとき) */
  stopSharing(): void {
    this.cleanup();
    this.permissionState = 'prompt';
  }

  /**
   * 現在の許可状態を取得
   */
  getPermissionState(): ScreenCapturePermissionState {
    return this.permissionState;
  }

  // ========================================
  // キャプチャ制御
  // ========================================

  /**
   * コールバックを設定
   */
  setCallback(callback: ScreenCaptureCallback): void {
    this.callback = callback;
  }

  /**
   * ストリーム停止時のコールバックを設定
   */
  setStreamEndedCallback(callback: StreamEndedCallback): void {
    this.streamEndedCallback = callback;
  }

  /**
   * 定期キャプチャを開始
   */
  startPeriodicCapture(): void {
    // 既存のタイマーをクリア（HMRによる多重登録防止）
    if (window.__screencapture_timer_id !== undefined) {
      console.log('[ScreenCapture] Clearing previous global timer:', window.__screencapture_timer_id);
      clearInterval(window.__screencapture_timer_id);
      window.__screencapture_timer_id = undefined;
    }

    if (this.periodicTimer !== null) {
      console.log('[ScreenCapture] Periodic capture already started on this instance, skipping');
      return; // 既に開始済み
    }

    const intervalMs = this.options.periodicIntervalMs;
    console.log(`[ScreenCapture] Starting periodic capture every ${intervalMs}ms (${intervalMs / 1000}s)`);

    // 最初のキャプチャを即座に実行
    this.captureNow('periodic').catch(console.error);

    // 定期的なキャプチャをスケジュール
    this.periodicTimer = window.setInterval(() => {
      console.log('[ScreenCapture] Periodic timer fired');
      this.captureNow('periodic').catch(console.error);
    }, intervalMs);

    // グローバル追跡用
    window.__screencapture_timer_id = this.periodicTimer;
  }

  /**
   * 定期キャプチャを停止
   */
  stopPeriodicCapture(): void {
    if (this.periodicTimer !== null) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
      window.__screencapture_timer_id = undefined;
      console.log('[ScreenCapture] Periodic capture stopped');
    }
  }

  /**
   * 離脱 (ウィンドウのフォーカス喪失) を処理 (#724)
   *
   * 直後に 1 枚要求し、5 秒後からは復帰するまで 5 秒ごとに撮る。直後の 1 枚は、まだ元の画面が写っていることがある
   * (OS の切り替えとフレームの更新の前に撮る)。離脱先の画面が写っているとは限らない。
   */
  handleFocusLost(): void {
    if (!this.isSharing()) return;
    this.clearFocusLostTimer();
    this.isAway = true;

    // 上限の外: 枚数は間隔で決まる。往復の連打で上限を使い切っても、長い離脱の撮影は止めない
    this.focusLostTimer = window.setTimeout(() => {
      this.captureWhileAway();
      this.focusLostTimer = window.setInterval(() => this.captureWhileAway(), this.options.focusLostIntervalMs);
    }, this.options.focusLostDelayMs);

    this.requestFocusCapture('focusLost');
  }

  /**
   * 復帰を処理 (#724)。離脱中の繰り返しを止め、戻ったときの画面を 1 枚要求する。
   * 写るのは編集画面に戻ったときの画面で、離脱中に見ていた画面ではない。
   */
  handleFocusRegained(): void {
    this.clearFocusLostTimer();
    // 共有を始める前からの離脱・離脱の通知が無い復帰では撮らない (共有開始時の撮影がある)
    if (!this.isAway) return;
    this.isAway = false;
    // 撮影中に合流していた離脱中の 1 枚は、戻った後には撮らない (復帰時の撮影が続く)
    if (this.mergedCapture === 'focusLost') this.mergedCapture = null;
    this.requestFocusCapture('focusRegained');
  }

  /** 離脱が続いている間の 1 枚。上限を待っている離脱の直後の要求は、この 1 枚が兼ねる */
  private captureWhileAway(): void {
    this.pendingFocusCapture = null;
    this.clearFocusCaptureTimer();
    this.captureNow('focusLost').catch(console.error);
  }

  /**
   * 離脱の直後・復帰時の撮影を要求する (#724)。すぐ撮れないとき (撮影中・上限) は捨てずに待たせ、その間に来た要求は
   * 最後の種類へ畳む。捨てると、上限の間に終わった短い往復が 1 枚も残らないため。待たせるのは常に 1 件なので溜まらない。
   */
  private requestFocusCapture(captureType: 'focusLost' | 'focusRegained'): void {
    this.pendingFocusCapture = captureType;
    this.flushFocusCapture();
  }

  private flushFocusCapture(): void {
    const captureType = this.pendingFocusCapture;
    // 撮影中なら、終わったときに drainAfterCapture がもう一度呼ぶ
    if (captureType === null || this.isCapturing) return;

    this.clearFocusCaptureTimer();
    const now = performance.now();
    const delayMs = this.focusCaptureLimiter.delayUntilAllowed(now);
    if (delayMs > 0) {
      this.focusCaptureTimer = window.setTimeout(() => {
        this.focusCaptureTimer = null;
        this.flushFocusCapture();
      }, Math.ceil(delayMs));
      return;
    }

    this.pendingFocusCapture = null;
    this.focusCaptureLimiter.record(now);
    this.captureNow(captureType).catch(console.error);
  }

  /** 撮影が終わった後、その間に来た要求を撮る。離脱・復帰の要求がすぐ撮れるなら、定期撮影の分はその 1 枚が兼ねる */
  private drainAfterCapture(): void {
    const merged = this.mergedCapture;
    this.mergedCapture = null;
    this.flushFocusCapture();
    if (merged !== null && !this.isCapturing) {
      this.captureNow(merged).catch(console.error);
    }
  }

  /**
   * 即座にスクリーンショットを撮影。撮影中なら、終わった後の 1 回に合流する
   */
  async captureNow(captureType: ScreenshotCaptureType): Promise<CaptureResult> {
    if (!this.isSharing()) {
      return { success: false, error: 'Not initialized or permission not granted' };
    }

    if (this.isCapturing) {
      this.mergedCapture = captureType;
      return { success: false, error: 'Capture already in progress' };
    }

    this.isCapturing = true;
    const generation = this.generation;
    // どの段で失敗したか。共有が途中で終わったときは、どの段で失敗していても共有の終了が理由
    let failedStage: CaptureFailureReason = 'frame-unavailable';
    const reportFailure = (): void => {
      this.onFailure?.(captureType, generation === this.generation ? failedStage : 'share-ended');
    };

    try {
      const displayInfo = this.drawFrame();
      if (!displayInfo) {
        reportFailure();
        return { success: false, error: 'Failed to capture frame' };
      }

      failedStage = 'encode-failed';
      const blob = await this.encodeFrame();
      if (!blob) {
        reportFailure();
        return { success: false, error: 'Failed to encode frame' };
      }

      failedStage = 'other';
      const imageHash = await this.computeImageHash(blob);

      if (generation !== this.generation) {
        console.log(`[ScreenCapture] Discarded (${captureType}): the share ended while capturing`);
        reportFailure();
        return { success: false, error: 'Screen share ended while capturing' };
      }

      // コールバックを呼び出し
      if (this.callback) {
        this.callback(blob, imageHash, captureType, displayInfo);
      }

      console.log(`[ScreenCapture] Captured (${captureType}): ${imageHash.substring(0, 16)}...`);

      return {
        success: true,
        imageBlob: blob,
        imageHash,
        displayInfo,
      };
    } catch (error) {
      const err = error as Error;
      console.error('[ScreenCapture] Capture failed:', err.message);
      reportFailure();
      return { success: false, error: err.message };
    } finally {
      // 世代が進んでいれば、撮影中の印は次の共有のもの。前の共有の撮影が終わっても触らない
      if (generation === this.generation) {
        this.isCapturing = false;
        this.drainAfterCapture();
      }
    }
  }

  // ========================================
  // 内部メソッド
  // ========================================

  /** 共有中か (撮影できるストリームがあるか) */
  private isSharing(): boolean {
    return this.mediaStream !== null && this.permissionState === 'granted';
  }

  private clearFocusLostTimer(): void {
    if (this.focusLostTimer === null) return;
    // setTimeout または setInterval どちらも clearInterval でクリア可能
    clearInterval(this.focusLostTimer);
    this.focusLostTimer = null;
  }

  private clearFocusCaptureTimer(): void {
    if (this.focusCaptureTimer === null) return;
    clearTimeout(this.focusCaptureTimer);
    this.focusCaptureTimer = null;
  }

  /**
   * キャプチャ用のDOM要素をセットアップ
   */
  private async setupCaptureElements(): Promise<void> {
    // ビデオ要素を作成
    this.videoElement = document.createElement('video');
    this.videoElement.srcObject = this.mediaStream;
    this.videoElement.muted = true;
    this.videoElement.playsInline = true;

    // メタデータが読み込まれるまで待機
    await new Promise<void>((resolve, reject) => {
      const video = this.videoElement!;
      video.onloadedmetadata = () => {
        video
          .play()
          .then(() => resolve())
          .catch(reject);
      };
      video.onerror = () => reject(new Error('Video element error'));
    });

    // キャンバスを作成
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');

    console.log('[ScreenCapture] Capture elements setup complete');
  }

  /**
   * MediaStreamの現在のフレームをキャンバスに描画。フレームを取れなければ null
   */
  private drawFrame(): DisplayInfo | null {
    if (!this.mediaStream || !this.videoElement || !this.canvas || !this.ctx) {
      return null;
    }

    const track = this.mediaStream.getVideoTracks()[0];
    if (!track) return null;

    const settings = track.getSettings();
    const width = settings.width ?? this.videoElement.videoWidth;
    const height = settings.height ?? this.videoElement.videoHeight;

    if (width === 0 || height === 0) {
      console.warn('[ScreenCapture] Invalid video dimensions');
      return null;
    }

    // キャンバスサイズを調整
    this.canvas.width = width;
    this.canvas.height = height;

    // 現在のフレームをキャンバスに描画
    this.ctx.drawImage(this.videoElement, 0, 0, width, height);

    return {
      width,
      height,
      devicePixelRatio: window.devicePixelRatio,
      displaySurface: settings.displaySurface as string | undefined,
    };
  }

  /**
   * キャンバスに描画したフレームをJPEGに変換。変換できなければ null
   */
  private encodeFrame(): Promise<Blob | null> {
    return new Promise((resolve) => {
      this.canvas!.toBlob((blob) => resolve(blob), 'image/jpeg', this.options.jpegQuality);
    });
  }

  /**
   * Blobのハッシュを計算
   */
  private async computeImageHash(blob: Blob): Promise<string> {
    const buffer = await blob.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * ストリーム終了時のハンドラ
   */
  private handleStreamEnded(): void {
    console.log('[ScreenCapture] Stream ended by user');
    this.permissionState = 'denied';
    this.stopPeriodicCapture();
    this.cleanup();

    // コールバックを呼び出してUIに通知
    if (this.streamEndedCallback) {
      this.streamEndedCallback();
    }
  }

  /**
   * リソースをクリーンアップ。共有の世代を進め、走っている撮影・待っている要求・離脱のタイマーを無効にする
   * (上限の数え方は共有をまたいで引き継ぐ)
   */
  private cleanup(): void {
    this.generation++;
    this.isCapturing = false;
    this.isAway = false;
    this.pendingFocusCapture = null;
    this.mergedCapture = null;
    this.clearFocusLostTimer();
    this.clearFocusCaptureTimer();

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) track.stop();
      this.mediaStream = null;
    }

    if (this.videoElement) {
      this.videoElement.srcObject = null;
      this.videoElement = null;
    }

    this.canvas = null;
    this.ctx = null;
  }

  /**
   * リソースを解放
   */
  dispose(): void {
    this.stopPeriodicCapture();
    this.cleanup();
    this.callback = null;
    this.onFailure = null;
    this.permissionState = 'prompt';

    console.log('[ScreenCapture] Service disposed');
  }
}
