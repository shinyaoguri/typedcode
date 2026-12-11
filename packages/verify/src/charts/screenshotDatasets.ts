/**
 * スクリーンショットの撮影の契機 (`captureType`) ごとの表示 (#724)。
 *
 * 契機の分岐はこの 1 か所に置く: 統合チャートの点・ツールチップ・プレビュー・拡大表示が同じ名前を使う。
 * `captureType` は manifest (未署名の平文) から来るので、既知の値だけを分け、それ以外 (新しい版が足した値・壊れた値) は
 * 「その他」にまとめる。点を落とすと、記録された撮影がチャートから消えて見える。
 */

import type { ChartDataset, Point } from 'chart.js';
import type { ScreenshotCaptureType } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import type { VerifyScreenshot } from '../types.js';

/** スクリーンショットポイントデータ */
export interface ScreenshotPointData extends Point {
  screenshot: VerifyScreenshot;
}

interface CaptureKindView {
  /** プレビュー・拡大表示・ツールチップの名前の訳のキー */
  typeKey: string;
  /** チャートのデータセット名の訳のキー */
  datasetKey: string;
  /** 上部の帯の中の縦位置 (0〜1)。契機ごとに段を分ける */
  y: number;
  fill: string;
  border: string;
  pointStyle: 'circle' | 'rectRot' | 'rectRounded' | 'rect' | 'star';
}

/** 描画順 (後のものが上) */
const KNOWN_KINDS: ReadonlyArray<readonly [ScreenshotCaptureType, CaptureKindView]> = [
  [
    'periodic',
    {
      typeKey: 'screenshot.typePeriodic',
      datasetKey: 'charts.datasets.periodicCapture',
      y: 0.6,
      fill: '#3b82f6',
      border: '#2563eb',
      pointStyle: 'circle',
    },
  ],
  [
    'focusLost',
    {
      typeKey: 'screenshot.typeFocusLost',
      datasetKey: 'charts.datasets.focusLostCapture',
      y: 0.3,
      fill: '#f59e0b',
      border: '#d97706',
      pointStyle: 'rectRot',
    },
  ],
  [
    'focusRegained',
    {
      typeKey: 'screenshot.typeFocusRegained',
      datasetKey: 'charts.datasets.focusRegainedCapture',
      y: 0.1,
      fill: '#14b8a6',
      border: '#0d9488',
      pointStyle: 'rectRounded',
    },
  ],
  [
    'manual',
    {
      typeKey: 'screenshot.typeManual',
      datasetKey: 'charts.datasets.manualCapture',
      y: 0.9,
      fill: '#10b981',
      border: '#059669',
      pointStyle: 'rect',
    },
  ],
];

const OTHER_KIND: CaptureKindView = {
  typeKey: 'screenshot.typeOther',
  datasetKey: 'charts.datasets.otherCapture',
  y: 0.75,
  fill: '#64748b',
  border: '#475569',
  pointStyle: 'star',
};

function viewOf(captureType: unknown): CaptureKindView {
  return KNOWN_KINDS.find(([type]) => type === captureType)?.[1] ?? OTHER_KIND;
}

/** 撮影の契機の表示名。知らない値は「その他」 */
export function captureTypeLabel(captureType: unknown): string {
  return t(viewOf(captureType).typeKey);
}

/** スクリーンショットのデータセットの名前か */
export function isScreenshotDatasetLabel(label: string | undefined): boolean {
  if (!label) return false;
  return (
    [...KNOWN_KINDS.map(([, view]) => view), OTHER_KIND].some((view) => t(view.datasetKey) === label) ||
    // 後方互換のための旧ラベル
    label.startsWith('スクリーンショット')
  );
}

/** 撮影を契機ごとのデータセットに分ける。撮影が無い契機のデータセットは作らない */
export function buildScreenshotDatasets(screenshots: readonly VerifyScreenshot[]): ChartDataset[] {
  return [...KNOWN_KINDS.map(([, view]) => view), OTHER_KIND].flatMap((view) => {
    const shots = screenshots.filter((s) => viewOf(s.captureType) === view);
    if (shots.length === 0) return [];
    return [
      {
        type: 'scatter' as const,
        label: t(view.datasetKey),
        data: shots.map((s) => ({ x: s.timestamp, y: view.y, screenshot: s })) as unknown as Point[],
        backgroundColor: (ctx: { raw: unknown }) => {
          const shot = (ctx.raw as ScreenshotPointData | undefined)?.screenshot;
          if (shot?.missing) return 'rgba(239, 68, 68, 0.3)';
          if (shot && !shot.verified) return 'rgba(251, 191, 36, 0.5)';
          return view.fill;
        },
        borderColor: (ctx: { raw: unknown }) => {
          const shot = (ctx.raw as ScreenshotPointData | undefined)?.screenshot;
          if (shot?.missing) return '#ef4444';
          if (shot && !shot.verified) return '#f59e0b';
          return view.border;
        },
        borderWidth: 2,
        pointRadius: 8,
        pointHoverRadius: 12,
        pointStyle: (ctx: { raw: unknown }) => {
          const shot = (ctx.raw as ScreenshotPointData | undefined)?.screenshot;
          if (shot?.missing) return 'crossRot';
          if (shot && !shot.verified) return 'triangle';
          return view.pointStyle;
        },
        yAxisID: 'yTopMarkers',
        order: 0,
      },
    ];
  });
}
