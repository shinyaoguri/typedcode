/**
 * ChartUtils - チャート共通ユーティリティ
 *
 * キャンバス初期化や共通の描画関数を提供します。
 */

import { t } from '../i18n/index.js';

// ============================================================================
// 型定義
// ============================================================================

/** キャンバス初期化結果 */
export interface CanvasContext {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  dpr: number;
}

// ============================================================================
// ChartUtils クラス
// ============================================================================

/**
 * チャートユーティリティ
 */
export class ChartUtils {
  /**
   * キャンバスを初期化（デバイスピクセル比を考慮）
   */
  static initCanvas(canvas: HTMLCanvasElement): CanvasContext | null {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const dpr = window.devicePixelRatio ?? 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    ctx.scale(dpr, dpr);

    return { ctx, width: rect.width, height: rect.height, dpr };
  }

  /**
   * 時間をフォーマット（mm:ss.ms）
   */
  static formatTime(ms: number): string {
    const totalSeconds = ms / 1000;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = Math.floor(totalSeconds % 60);
    const milliseconds = Math.floor((ms % 1000) / 10);
    return `${minutes}:${String(seconds).padStart(2, '0')}.${String(milliseconds).padStart(2, '0')}`;
  }

  /**
   * 時間を短いフォーマットに（秒.ms）
   */
  static formatTimeShort(ms: number): string {
    return t('charts.secondsShort', { seconds: (ms / 1000).toFixed(2) });
  }

  /**
   * 値を範囲内にクランプ
   */
  static clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
  }
}
