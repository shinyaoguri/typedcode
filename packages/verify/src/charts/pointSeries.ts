/**
 * 統合グラフの点の系列の定義 (#1353)。どの種類のイベントを、どの高さ・色・形で描くかをこの一覧だけで決める。
 *
 * 種類を足すときは 1 件足す。並びは凡例の順なので、間に挟まるスクリーンショットの系列 (`screenshotDatasets.ts`) の
 * 前と後の 2 つに分けてある。点でない系列 (速度の線) は IntegratedChart が作る。
 */

import type { ChartDataset, Point, PointStyle } from 'chart.js';
import type { EventType } from '@typedcode/shared';
import { t } from '../i18n/index.js';
import type { IntegratedChartCache } from '../types.js';

/** 軸・重なりの順・色・形・大きさ。そのまま Chart.js の系列に渡す */
interface PointSeriesStyle {
  yAxisID: 'ySpeed' | 'yKeystroke' | 'yEvents' | 'yTopMarkers';
  /** 小さいほど上に描く */
  order: number;
  backgroundColor: string;
  borderColor?: string;
  borderWidth?: number;
  pointRadius: number;
  pointHoverRadius: number;
  pointStyle?: PointStyle;
}

interface PointSeriesDefinition {
  /** 表示の切り替えに使うイベントの種類 */
  eventType: EventType;
  label: () => string;
  points: (cache: IntegratedChartCache) => Point[];
  /** 点が無くても系列を出す (凡例に残す) */
  keepWhenEmpty?: true;
  style: PointSeriesStyle;
}

interface Marker {
  timestamp: number;
  type?: string;
}

/** 印を高さ `y` に並べる */
function at(y: number, markers: readonly Marker[]): Point[] {
  return markers.map((m) => ({ x: m.timestamp, y }));
}

/** 複数の種類をまとめた印から 1 種類だけを取り出す */
function only(type: EventType, markers: readonly Marker[]): Marker[] {
  return markers.filter((m) => m.type === type);
}

/** 打鍵の時間 (点の高さが値) */
const KEYSTROKE_STYLE = { pointRadius: 2, pointHoverRadius: 4, yAxisID: 'yKeystroke', order: 4 } as const;
/** 上部の帯の印。帯の中の高さは 0〜1 */
const TOP_MARKER_STYLE = { yAxisID: 'yTopMarkers', order: 0, borderWidth: 2 } as const;
/** 上部の帯の控えめな印。ほかの印の下に描く */
const QUIET_TOP_MARKER_STYLE = { yAxisID: 'yTopMarkers', order: 1, borderWidth: 1 } as const;

/** スクリーンショットより前に並ぶ系列 */
export const POINT_SERIES_BEFORE_SCREENSHOTS: readonly PointSeriesDefinition[] = [
  {
    eventType: 'keyUp',
    label: () => 'Dwell Time',
    points: (cache) => cache.keystrokeData.dwell,
    keepWhenEmpty: true,
    style: { ...KEYSTROKE_STYLE, backgroundColor: 'rgba(102, 126, 234, 0.6)' },
  },
  {
    eventType: 'keyDown',
    label: () => 'Flight Time',
    points: (cache) => cache.keystrokeData.flight,
    keepWhenEmpty: true,
    style: { ...KEYSTROKE_STYLE, backgroundColor: 'rgba(237, 100, 166, 0.6)' },
  },
  {
    eventType: 'externalInput',
    label: () => t('charts.events.externalInput'),
    points: (cache) => at(0, cache.externalInputMarkers),
    style: {
      backgroundColor: 'rgba(255, 193, 7, 0.8)',
      pointRadius: 8,
      pointHoverRadius: 10,
      pointStyle: 'triangle',
      yAxisID: 'yEvents',
      order: 1,
    },
  },
  {
    // 内部ペースト (contentChange の一種)。外部入力マーカーより上、他のイベントより下に配置
    eventType: 'contentChange',
    label: () => t('charts.datasets.internalPaste'),
    points: (cache) => at(0.35, cache.internalPasteMarkers),
    style: {
      ...TOP_MARKER_STYLE,
      order: 1,
      backgroundColor: '#22c55e', // 緑色（許可されたペースト）
      borderColor: '#16a34a',
      pointRadius: 7,
      pointHoverRadius: 10,
      pointStyle: 'rectRounded', // 角丸四角で区別
    },
  },
  {
    eventType: 'humanAttestation',
    label: () => t('charts.datasets.humanAttestation'),
    points: (cache) => at(0.9, cache.humanAttestationEvents),
    style: {
      ...TOP_MARKER_STYLE,
      backgroundColor: '#8b5cf6', // 紫色
      borderColor: '#7c3aed',
      pointRadius: 10,
      pointHoverRadius: 14,
      pointStyle: 'star', // 星形で人間検証を強調
    },
  },
];

/** スクリーンショットより後に並ぶ系列 */
export const POINT_SERIES_AFTER_SCREENSHOTS: readonly PointSeriesDefinition[] = [
  // 認証系
  {
    eventType: 'termsAccepted',
    label: () => t('charts.events.termsAccepted'),
    points: (cache) => at(0.75, only('termsAccepted', cache.authEvents)),
    style: {
      ...TOP_MARKER_STYLE,
      backgroundColor: '#22c55e', // 緑色
      borderColor: '#16a34a',
      pointRadius: 8,
      pointHoverRadius: 12,
      pointStyle: 'rectRounded',
    },
  },
  {
    eventType: 'preExportAttestation',
    label: () => t('charts.datasets.preExportAttestation'),
    points: (cache) => at(0.85, only('preExportAttestation', cache.authEvents)),
    style: {
      ...TOP_MARKER_STYLE,
      backgroundColor: '#a855f7', // 紫色
      borderColor: '#9333ea',
      pointRadius: 10,
      pointHoverRadius: 14,
      pointStyle: 'star',
    },
  },
  // システム
  {
    eventType: 'editorInitialized',
    label: () => t('charts.events.editorInitialized'),
    points: (cache) => at(0.1, only('editorInitialized', cache.systemEvents)),
    style: {
      ...TOP_MARKER_STYLE,
      backgroundColor: '#6b7280', // グレー
      borderColor: '#4b5563',
      pointRadius: 6,
      pointHoverRadius: 10,
      pointStyle: 'circle',
    },
  },
  {
    eventType: 'networkStatusChange',
    label: () => t('charts.datasets.networkStatusChange'),
    points: (cache) => at(0.15, only('networkStatusChange', cache.systemEvents)),
    style: {
      ...TOP_MARKER_STYLE,
      backgroundColor: '#0ea5e9', // スカイブルー
      borderColor: '#0284c7',
      pointRadius: 6,
      pointHoverRadius: 10,
      pointStyle: 'triangle',
    },
  },
  // 実行
  {
    eventType: 'codeExecution',
    label: () => t('charts.events.codeExecution'),
    points: (cache) => at(0.5, only('codeExecution', cache.executionEvents)),
    style: {
      ...TOP_MARKER_STYLE,
      backgroundColor: '#f97316', // オレンジ
      borderColor: '#ea580c',
      pointRadius: 8,
      pointHoverRadius: 12,
      pointStyle: 'triangle',
    },
  },
  {
    eventType: 'terminalInput',
    label: () => t('charts.events.terminalInput'),
    points: (cache) => at(0.45, only('terminalInput', cache.executionEvents)),
    style: {
      ...TOP_MARKER_STYLE,
      backgroundColor: '#14b8a6', // ティール
      borderColor: '#0d9488',
      pointRadius: 6,
      pointHoverRadius: 10,
      pointStyle: 'rect',
    },
  },
  // キャプチャ
  {
    eventType: 'screenShareStart',
    label: () => t('charts.events.screenShareStart'),
    points: (cache) => at(0.55, only('screenShareStart', cache.captureEvents)),
    style: {
      ...TOP_MARKER_STYLE,
      backgroundColor: '#22c55e', // 緑
      borderColor: '#16a34a',
      pointRadius: 8,
      pointHoverRadius: 12,
      pointStyle: 'rectRot',
    },
  },
  {
    eventType: 'screenShareStop',
    label: () => t('charts.events.screenShareStop'),
    points: (cache) => at(0.55, only('screenShareStop', cache.captureEvents)),
    style: {
      ...TOP_MARKER_STYLE,
      backgroundColor: '#ef4444', // 赤
      borderColor: '#dc2626',
      pointRadius: 8,
      pointHoverRadius: 12,
      pointStyle: 'crossRot',
    },
  },
  {
    eventType: 'templateInjection',
    label: () => t('charts.events.templateInjection'),
    points: (cache) => at(0.4, only('templateInjection', cache.captureEvents)),
    style: {
      ...TOP_MARKER_STYLE,
      backgroundColor: '#f59e0b', // アンバー
      borderColor: '#d97706',
      pointRadius: 8,
      pointHoverRadius: 12,
      pointStyle: 'rectRounded',
    },
  },
  // ウィンドウリサイズ・コンテンツスナップショット
  {
    eventType: 'windowResize',
    label: () => t('charts.events.windowResize'),
    points: (cache) => at(0.2, cache.windowResizeEvents),
    style: {
      ...QUIET_TOP_MARKER_STYLE,
      backgroundColor: 'rgba(156, 163, 175, 0.6)', // グレー
      borderColor: '#9ca3af',
      pointRadius: 4,
      pointHoverRadius: 6,
      pointStyle: 'rect',
    },
  },
  {
    eventType: 'contentSnapshot',
    label: () => t('charts.datasets.contentSnapshot'),
    points: (cache) => at(0.25, cache.contentSnapshotEvents),
    style: {
      ...QUIET_TOP_MARKER_STYLE,
      backgroundColor: 'rgba(139, 92, 246, 0.6)', // 薄い紫
      borderColor: '#8b5cf6',
      pointRadius: 5,
      pointHoverRadius: 8,
      pointStyle: 'circle',
    },
  },
];

/** 定義の順に系列を作る。表示しない種類と、点の無い系列 (`keepWhenEmpty` を除く) は作らない */
export function buildPointDatasets(
  definitions: readonly PointSeriesDefinition[],
  cache: IntegratedChartCache,
  isVisible: (eventType: EventType) => boolean
): ChartDataset[] {
  return definitions.flatMap(({ eventType, label, points, keepWhenEmpty, style }): ChartDataset[] => {
    if (!isVisible(eventType)) return [];
    const data = points(cache);
    if (data.length === 0 && !keepWhenEmpty) return [];
    return [{ type: 'scatter', label: label(), data, ...style }];
  });
}
