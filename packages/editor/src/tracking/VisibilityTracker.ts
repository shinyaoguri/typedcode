/**
 * VisibilityTracker - タブ可視性とウィンドウフォーカスの追跡
 * ブラウザタブの切り替えやウィンドウフォーカスを検知して記録
 */

import type { VisibilityChangeData, FocusChangeData } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import { BaseTracker } from './BaseTracker.js';

export interface VisibilityTrackerEvent {
  type: 'visibilityChange' | 'focusChange';
  data: VisibilityChangeData | FocusChangeData;
  description: string;
}

export type VisibilityTrackerCallback = (event: VisibilityTrackerEvent) => void | Promise<void>;

export class VisibilityTracker extends BaseTracker<VisibilityTrackerEvent, VisibilityTrackerCallback> {
  private boundHandleVisibilityChange: () => void;
  private boundHandleFocus: () => Promise<void>;
  private boundHandleBlur: () => void;
  private focusLostCallback: (() => void) | null = null;
  private focusRegainedCallback: (() => void) | null = null;
  private focusRecordedCallback: (() => void) | null = null;

  constructor() {
    super();
    this.boundHandleVisibilityChange = this.handleVisibilityChange.bind(this);
    this.boundHandleFocus = this.handleFocus.bind(this);
    this.boundHandleBlur = this.handleBlur.bind(this);
  }

  /**
   * フォーカス喪失時のコールバックを設定
   */
  setFocusLostCallback(callback: () => void): void {
    this.focusLostCallback = callback;
  }

  /**
   * フォーカス復帰時のコールバックを設定。復帰と同時に呼ぶ (記録の完了を待たない)
   */
  setFocusRegainedCallback(callback: () => void): void {
    this.focusRegainedCallback = callback;
  }

  /**
   * 復帰のイベントの記録が完了した後に呼ぶコールバックを設定 (記録済みのイベントを表示し直す側が使う)
   */
  setFocusRecordedCallback(callback: () => void): void {
    this.focusRecordedCallback = callback;
  }

  protected attachListeners(): void {
    document.addEventListener('visibilitychange', this.boundHandleVisibilityChange);
    window.addEventListener('focus', this.boundHandleFocus);
    window.addEventListener('blur', this.boundHandleBlur);
  }

  protected detachListeners(): void {
    document.removeEventListener('visibilitychange', this.boundHandleVisibilityChange);
    window.removeEventListener('focus', this.boundHandleFocus);
    window.removeEventListener('blur', this.boundHandleBlur);
  }

  /**
   * Visibility変更イベントハンドラ
   */
  private handleVisibilityChange(): void {
    const visibilityData: VisibilityChangeData = {
      visible: document.visibilityState === 'visible',
      visibilityState: document.visibilityState,
    };

    this.callback?.({
      type: 'visibilityChange',
      data: visibilityData,
      description: visibilityData.visible ? t('events.tabActive') : t('events.tabInactive'),
    });

    console.log('[TypedCode] Visibility changed:', visibilityData.visibilityState);
  }

  /**
   * フォーカス取得イベントハンドラ
   *
   * focusRegainedCallback は記録の完了 (PoSW の計算) を待たずに呼ぶ (#724)。待つと、その間に次の離脱が来たとき、
   * 遅れて届いた復帰が新しい離脱の撮影を止め、離脱中の画面を「復帰時」として撮ってしまう。
   */
  private async handleFocus(): Promise<void> {
    const focusData: FocusChangeData = {
      focused: true,
    };

    const recorded = this.callback?.({
      type: 'focusChange',
      data: focusData,
      description: t('events.windowFocused'),
    });

    this.focusRegainedCallback?.();

    await recorded;
    this.focusRecordedCallback?.();

    console.log('[TypedCode] Window focused');
  }

  /**
   * フォーカス喪失イベントハンドラ
   */
  private handleBlur(): void {
    const focusData: FocusChangeData = {
      focused: false,
    };

    this.callback?.({
      type: 'focusChange',
      data: focusData,
      description: t('events.windowBlurred'),
    });

    // フォーカス喪失コールバックを呼び出し
    this.focusLostCallback?.();

    console.log('[TypedCode] Window blurred');
  }

  override dispose(): void {
    super.dispose();
    this.focusLostCallback = null;
    this.focusRegainedCallback = null;
    this.focusRecordedCallback = null;
  }
}
