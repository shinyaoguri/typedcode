/**
 * ScreenshotLightbox - スクリーンショットライトボックスUI
 *
 * スクリーンショットをクリックした時にフルスクリーンで表示するライトボックス。
 * 前後ナビゲーション、キーボードショートカット対応。
 *
 * role・名前・フォーカスの移動と閉じ込めと復帰・Escape は app-ui の `attachDialogA11y` が担う (#1340)。画像を送るキーだけを
 * ここで聞く。閉じる経路はすべて `close` を通り、document のリスナーはそこで解放される。
 */

import { attachDialogA11y, type DialogA11yHandle } from '@typedcode/app-ui/dialog-a11y';
import type { VerifyScreenshot } from '../types.js';
import { screenshotImageUrl } from '../services/screenshotImageUrl.js';
import { captureTypeLabel } from '../charts/screenshotDatasets.js';
import { t } from '../i18n/index.js';

/** ライトボックス設定 */
export interface LightboxOptions {
  /** 閉じる時のコールバック */
  onClose?: () => void;
  /** ナビゲート時のコールバック */
  onNavigate?: (screenshot: VerifyScreenshot) => void;
}

/**
 * 解像度の表示文字列。displayInfo は manifest 由来で欠けうる (旧形式・破損) ので、
 * 数値の width / height が揃わないときは `undefined x undefined` を出さず '-' にする (#281)。
 */
export function formatScreenshotResolution(displayInfo: unknown): string {
  if (typeof displayInfo !== 'object' || displayInfo === null) return '-';
  const { width, height } = displayInfo as { width?: unknown; height?: unknown };
  if (typeof width !== 'number' || typeof height !== 'number') return '-';
  if (!Number.isFinite(width) || !Number.isFinite(height)) return '-';
  return `${width} x ${height}`;
}

/**
 * スクリーンショットライトボックス
 */
export class ScreenshotLightbox {
  private overlay: HTMLElement;
  private dialogEl: HTMLElement;
  private titleEl: HTMLElement;
  private imageEl: HTMLImageElement;
  private prevButton: HTMLButtonElement;
  private nextButton: HTMLButtonElement;
  private closeButton: HTMLButtonElement;
  private counterEl: HTMLElement;
  private typeEl: HTMLElement;
  private timeEl: HTMLElement;
  private resolutionEl: HTMLElement;
  private verifiedEl: HTMLElement;

  private screenshots: VerifyScreenshot[] = [];
  /** 表示中の答案を検査したか。していなければ、どの画像も検証済みと出さない */
  private evaluated = true;
  private currentIndex: number = 0;
  private options: LightboxOptions;
  /** 開いている間だけ持つ */
  private a11y: DialogA11yHandle | null = null;
  private boundKeyHandler: (e: KeyboardEvent) => void;

  constructor(options: LightboxOptions) {
    this.options = options;
    this.overlay = this.createDOM();

    // 要素を取得
    this.dialogEl = this.overlay.querySelector('.lightbox-container')!;
    this.titleEl = this.overlay.querySelector('.lightbox-title')!;
    this.imageEl = this.overlay.querySelector('.lightbox-image')!;
    this.prevButton = this.overlay.querySelector('.lightbox-prev')!;
    this.nextButton = this.overlay.querySelector('.lightbox-next')!;
    this.closeButton = this.overlay.querySelector('.lightbox-close')!;
    this.counterEl = this.overlay.querySelector('#lb-counter')!;
    this.typeEl = this.overlay.querySelector('#lb-type')!;
    this.timeEl = this.overlay.querySelector('#lb-time')!;
    this.resolutionEl = this.overlay.querySelector('#lb-resolution')!;
    this.verifiedEl = this.overlay.querySelector('#lb-verified')!;

    this.boundKeyHandler = this.handleKeyDown.bind(this);
    this.setupEventListeners();
  }

  /**
   * DOM要素を作成
   */
  private createDOM(): HTMLElement {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay lightbox-overlay hidden';
    overlay.innerHTML = `
      <div class="modal-dialog lightbox-container">
        <div class="modal-header">
          <h2 class="lightbox-title">${t('lightbox.title')}</h2>
          <span class="lightbox-counter" id="lb-counter">1 / 1</span>
          <button class="icon-btn lightbox-prev" title="${t('lightbox.prev')}" aria-label="${t('lightbox.prev')}">
            <i class="codicon codicon-chevron-left" aria-hidden="true"></i>
          </button>
          <button class="icon-btn lightbox-next" title="${t('lightbox.next')}" aria-label="${t('lightbox.next')}">
            <i class="codicon codicon-chevron-right" aria-hidden="true"></i>
          </button>
          <button class="icon-btn lightbox-close" title="${t('lightbox.close')}" aria-label="${t('lightbox.close')}">
            <i class="codicon codicon-close" aria-hidden="true"></i>
          </button>
        </div>

        <div class="modal-body lightbox-image-wrapper">
          <img class="lightbox-image" src="" alt="${t('lightbox.alt')}">
          <div class="lightbox-loading">
            <i class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></i>
          </div>
        </div>

        <div class="lightbox-info">
          <div class="lightbox-info-row">
            <span class="lightbox-info-label">${t('lightbox.type')}:</span>
            <span class="lightbox-info-value" id="lb-type"></span>
          </div>
          <div class="lightbox-info-row">
            <span class="lightbox-info-label">${t('lightbox.time')}:</span>
            <span class="lightbox-info-value" id="lb-time"></span>
          </div>
          <div class="lightbox-info-row">
            <span class="lightbox-info-label">${t('lightbox.resolution')}:</span>
            <span class="lightbox-info-value" id="lb-resolution"></span>
          </div>
          <div class="lightbox-info-row">
            <span class="lightbox-info-label">${t('lightbox.hashVerification')}:</span>
            <span class="lightbox-info-value" id="lb-verified"></span>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);
    return overlay;
  }

  /**
   * イベントリスナーを設定
   */
  private setupEventListeners(): void {
    this.closeButton.addEventListener('click', () => this.close());
    this.prevButton.addEventListener('click', () => this.navigate(-1));
    this.nextButton.addEventListener('click', () => this.navigate(1));

    // オーバーレイクリックで閉じる
    this.overlay.addEventListener('click', (e) => {
      if (e.target === this.overlay) {
        this.close();
      }
    });

    // 画像ロード完了時
    this.imageEl.addEventListener('load', () => {
      this.overlay.classList.remove('loading');
    });

    this.imageEl.addEventListener('error', () => {
      this.overlay.classList.remove('loading');
    });
  }

  /**
   * 画像を送るキー (Escape と Tab は `attachDialogA11y` が聞く)
   */
  private handleKeyDown(e: KeyboardEvent): void {
    switch (e.key) {
      case 'ArrowLeft':
        e.preventDefault();
        this.navigate(-1);
        break;
      case 'ArrowRight':
        e.preventDefault();
        this.navigate(1);
        break;
      case 'Home':
        e.preventDefault();
        this.goToFirst();
        break;
      case 'End':
        e.preventDefault();
        this.goToLast();
        break;
    }
  }

  /**
   * スクリーンショット一覧を設定
   */
  setScreenshots(screenshots: VerifyScreenshot[], evaluated = true): void {
    this.screenshots = screenshots;
    this.evaluated = evaluated;
  }

  /**
   * ライトボックスを開く
   */
  open(screenshot: VerifyScreenshot): void {
    const index = this.screenshots.indexOf(screenshot);
    if (index === -1) {
      console.warn('Screenshot not found in list:', screenshot.id);
      return;
    }

    this.currentIndex = index;
    this.overlay.classList.remove('hidden');
    document.body.style.overflow = 'hidden';

    // キーボードイベントを登録
    document.addEventListener('keydown', this.boundKeyHandler);

    this.showCurrentScreenshot();

    // 開いたまま別の画像を開いたときは、最初に開いた要素を戻り先に保つ。グラフも画像の一覧も、タブが `aria-controls` で
    // 指すパネルの中にある。閉じるメニューではないので、戻り先をタブに読み替えさせない (#1442)
    const opener = document.activeElement;
    this.a11y ??= attachDialogA11y(this.dialogEl, {
      returnFocusTo: opener instanceof HTMLElement && opener !== document.body ? opener : null,
      labelledBy: this.titleEl,
      initialFocus: this.closeButton,
      onRequestClose: () => this.close(),
    });
  }

  /**
   * ライトボックスを閉じる (開いていなければ何もしない)
   */
  close(): void {
    if (!this.a11y) return;
    this.overlay.classList.add('hidden');
    document.body.style.overflow = '';

    // キーボードイベントを解除
    document.removeEventListener('keydown', this.boundKeyHandler);
    this.a11y.close();
    this.a11y = null;

    this.options.onClose?.();
  }

  /**
   * 開いていれば閉じ、一覧と出していた画像を手放す (表示中のタブが替わったとき。#1284)
   */
  clear(): void {
    this.close();
    this.screenshots = [];
    this.imageEl.removeAttribute('src');
  }

  /**
   * 前/次に移動
   */
  private navigate(direction: -1 | 1): void {
    const newIndex = this.currentIndex + direction;
    if (newIndex < 0 || newIndex >= this.screenshots.length) return;

    this.currentIndex = newIndex;
    this.showCurrentScreenshot();

    const current = this.screenshots[this.currentIndex];
    if (current) {
      this.options.onNavigate?.(current);
    }
  }

  /**
   * 最初に移動
   */
  private goToFirst(): void {
    if (this.currentIndex === 0) return;
    this.currentIndex = 0;
    this.showCurrentScreenshot();

    const current = this.screenshots[this.currentIndex];
    if (current) {
      this.options.onNavigate?.(current);
    }
  }

  /**
   * 最後に移動
   */
  private goToLast(): void {
    if (this.currentIndex === this.screenshots.length - 1) return;
    this.currentIndex = this.screenshots.length - 1;
    this.showCurrentScreenshot();

    const current = this.screenshots[this.currentIndex];
    if (current) {
      this.options.onNavigate?.(current);
    }
  }

  /**
   * 現在のスクリーンショットを表示
   */
  private showCurrentScreenshot(): void {
    const screenshot = this.screenshots[this.currentIndex];
    if (!screenshot) return;

    // ローディング状態
    this.overlay.classList.add('loading');

    // 画像を読み込み
    const imageUrl = screenshotImageUrl(screenshot);
    if (imageUrl) {
      this.imageEl.src = imageUrl;
      this.imageEl.style.display = 'block';
    } else {
      this.imageEl.style.display = 'none';
      this.overlay.classList.remove('loading');
    }

    // 情報を更新
    this.typeEl.textContent = captureTypeLabel(screenshot.captureType);
    this.timeEl.textContent = this.formatTime(screenshot.timestamp);
    this.resolutionEl.textContent = formatScreenshotResolution(screenshot.displayInfo);

    // 検証状態
    if (this.evaluated && screenshot.verified) {
      this.verifiedEl.textContent = t('lightbox.verified');
      this.verifiedEl.className = 'lightbox-info-value verified';
    } else {
      this.verifiedEl.textContent = t('lightbox.unverified');
      this.verifiedEl.className = 'lightbox-info-value unverified';
    }

    // カウンター
    this.counterEl.textContent = `${this.currentIndex + 1} / ${this.screenshots.length}`;

    // ナビゲーションボタンの状態
    this.setNavigation(this.currentIndex > 0, this.currentIndex < this.screenshots.length - 1);
  }

  /**
   * 前 / 次のボタンを使えるようにするか決める。押しているボタンが端で使えなくなると、フォーカスが背後のページへ抜けるので、
   * 残っているほうのボタンへ移す
   */
  private setNavigation(canGoPrev: boolean, canGoNext: boolean): void {
    const focused = document.activeElement;
    this.prevButton.disabled = !canGoPrev;
    this.nextButton.disabled = !canGoNext;
    if (focused === this.prevButton && !canGoPrev) (canGoNext ? this.nextButton : this.closeButton).focus();
    if (focused === this.nextButton && !canGoNext) (canGoPrev ? this.prevButton : this.closeButton).focus();
  }

  /**
   * 時間をフォーマット
   */
  private formatTime(ms: number): string {
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  }

  /**
   * クリーンアップ
   */
  destroy(): void {
    this.close();
    this.overlay.remove();
  }
}
