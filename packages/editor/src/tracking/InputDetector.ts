/**
 * InputDetector - コピペやドラッグ&ドロップなどの外部入力を検出
 * ブロックはせず、検出して通知・記録する。コピーと切り取りは CopyDetector.ts
 */

import type { DetectedEvent, DetectedEventType, DetectedEventData, OnDetectedCallback } from '@typedcode/shared';
import { t } from '../i18n/index.js';

/** 検出するイベントの種類 (既定は全部) */
export type InputDetectorEventType = 'paste' | 'drop';

const ALL_EVENT_TYPES: readonly InputDetectorEventType[] = ['paste', 'drop'];

export interface InputDetectorOptions {
  /**
   * true を返した種類と target のイベントは通知しない (Monaco の検索・置換ウィジェットの入力欄など、
   * コードの入力でない欄。#732)
   */
  ignoreTarget?: IgnoreTarget;
}

export type IgnoreTarget = (
  eventType: InputDetectorEventType,
  target: EventTarget | null,
  data: DataTransfer | null
) => boolean;

export class InputDetector {
  private element: HTMLElement | null;
  private onDetectedAction: OnDetectedCallback;
  private readonly eventTypes: readonly InputDetectorEventType[];
  private readonly ignoreTarget: IgnoreTarget;

  /**
   * @param domElement - capture で聞く要素。この要素の中が target のイベントだけを拾う
   * @param eventTypes - 拾うイベントの種類 (要素ごとに範囲を分けるときに絞る)
   * @param options - 範囲の中で拾わない target
   */
  constructor(
    domElement: HTMLElement,
    onDetectedAction?: OnDetectedCallback,
    eventTypes: readonly InputDetectorEventType[] = ALL_EVENT_TYPES,
    options: InputDetectorOptions = {}
  ) {
    this.element = domElement;
    this.onDetectedAction = onDetectedAction ?? (() => {});
    this.eventTypes = eventTypes;
    this.ignoreTarget = options.ignoreTarget ?? (() => false);
    this.setupDetectors();
  }

  /**
   * 全ての検出器を設定
   */
  private setupDetectors(): void {
    if (!this.element) return;

    // paste イベントを検出
    if (this.eventTypes.includes('paste')) {
      this.element.addEventListener(
        'paste',
        (e: ClipboardEvent) => {
          if (this.ignoreTarget('paste', e.target, e.clipboardData)) return;
          const clipboardData = e.clipboardData ?? window.clipboardData;
          const pastedText = clipboardData?.getData('text') ?? '';

          this.notifyDetected('paste', t('events.paste', { length: String(pastedText.length) }), {
            text: pastedText,
            length: pastedText.length,
          });
        },
        true
      );
    }

    // drop イベントを検出
    if (this.eventTypes.includes('drop')) {
      this.element.addEventListener(
        'drop',
        (e: DragEvent) => {
          if (this.ignoreTarget('drop', e.target, e.dataTransfer)) return;
          const droppedText = e.dataTransfer?.getData('text') ?? '';

          this.notifyDetected('drop', t('events.drop', { length: String(droppedText.length) }), {
            text: droppedText,
            length: droppedText.length,
          });
        },
        true
      );
    }
  }

  /**
   * 検出されたことを通知
   */
  private notifyDetected(eventType: DetectedEventType, message: string, data: DetectedEventData): void {
    console.log(`[InputDetector] Detected: ${eventType} - ${message}`, data);

    const event: DetectedEvent = {
      type: eventType,
      message,
      data,
      timestamp: Date.now(),
    };

    this.onDetectedAction(event);
  }

  /**
   * 検出器を削除
   */
  destroy(): void {
    this.element = null;
  }
}
