/**
 * スクリーンショットの契機ごとの表示 (#724)。`captureType` は manifest 由来の未信頼の値で、古い proof には無い値
 * (`focusRegained`)、新しい proof には知らない値がありうる。どれでも点が落ちず、名前が取り違わないことを確かめる。
 */

import { describe, expect, it } from 'vitest';
import type { ScreenshotCaptureType } from '@typedcode/shared';
import { t } from '../../i18n/index.js';
import type { VerifyScreenshot } from '../../types.js';
import { buildScreenshotDatasets, captureTypeLabel, isScreenshotDatasetLabel } from '../screenshotDatasets.js';

function shot(captureType: string, timestamp: number): VerifyScreenshot {
  return {
    id: `ss-${timestamp}`,
    captureType: captureType as ScreenshotCaptureType,
    timestamp,
    verified: true,
  } as VerifyScreenshot;
}

const plotted = (shots: VerifyScreenshot[]): Record<string, number[]> =>
  Object.fromEntries(buildScreenshotDatasets(shots).map((d) => [d.label, d.data.map((p) => (p as { x: number }).x)]));

describe('captureTypeLabel (#724)', () => {
  it('names a capture on return as the screen after returning, not as a focus loss', () => {
    expect(captureTypeLabel('focusRegained')).toBe(t('screenshot.typeFocusRegained'));
    expect(captureTypeLabel('focusRegained')).not.toBe(captureTypeLabel('focusLost'));
  });

  it.each(['someFutureTrigger', 'constructor', undefined, 3])('names the unknown trigger %s as other', (type) => {
    expect(captureTypeLabel(type)).toBe(t('screenshot.typeOther'));
  });
});

describe('buildScreenshotDatasets (#724)', () => {
  it('plots every capture exactly once, keeping an unknown trigger under other', () => {
    const shots = ['periodic', 'focusLost', 'focusRegained', 'manual', 'someFutureTrigger'].map(shot);

    expect(plotted(shots)).toEqual({
      [t('charts.datasets.periodicCapture')]: [0],
      [t('charts.datasets.focusLostCapture')]: [1],
      [t('charts.datasets.focusRegainedCapture')]: [2],
      [t('charts.datasets.manualCapture')]: [3],
      [t('charts.datasets.otherCapture')]: [4],
    });
  });

  it('adds no dataset for a trigger that an older proof does not have', () => {
    expect(Object.keys(plotted([shot('periodic', 0), shot('focusLost', 1)]))).toEqual([
      t('charts.datasets.periodicCapture'),
      t('charts.datasets.focusLostCapture'),
    ]);
  });

  it('labels every dataset so that hover and click recognize it as a screenshot', () => {
    const shots = ['periodic', 'focusLost', 'focusRegained', 'manual', 'someFutureTrigger'].map(shot);

    expect(buildScreenshotDatasets(shots).every((d) => isScreenshotDatasetLabel(d.label))).toBe(true);
    expect(isScreenshotDatasetLabel(t('charts.datasets.typingSpeed'))).toBe(false);
  });
});
