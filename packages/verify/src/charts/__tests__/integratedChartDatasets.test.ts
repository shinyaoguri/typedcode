/**
 * 統合グラフが描く系列 (#1353)。全種類のイベントを含む入力から作った系列 (順序・ラベル・点・色・形・軸) を、
 * 系列を定義の一覧に置き換える前の実装の出力 (`fixtures/integratedChartDatasets.json`) と比べる。
 *
 * 見た目を意図して変えるときは固定値を手で直す。ラベルは訳のキーで比べる (言語・訳文の変更では落ちない)。
 * Chart.js は構成を受け取るだけの偽物にする (`chartSeriesData.test.ts` と同じ)。
 */

import { readFileSync } from 'node:fs';
import type { EventType, StoredEvent } from '@typedcode/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { VerifyScreenshot } from '../../types.js';

type Dataset = Record<string, unknown> & { label: string; data: unknown[] };

const chartConfigs = vi.hoisted(() => [] as { data: { datasets: unknown[] } }[]);

vi.mock('chart.js', () => {
  class Chart {
    static register(): void {}
    constructor(_canvas: unknown, config: (typeof chartConfigs)[number]) {
      chartConfigs.push(config);
    }
  }
  return {
    Chart,
    LineController: {},
    ScatterController: {},
    LineElement: {},
    PointElement: {},
    LinearScale: {},
    Legend: {},
    Tooltip: {},
    Filler: {},
  };
});
vi.mock('chartjs-plugin-annotation', () => ({ default: {} }));
vi.mock('chartjs-plugin-zoom', () => ({ default: {} }));
vi.mock('../../i18n/index.js', () => ({ t: (key: string) => key }));

const { IntegratedChart } = await import('../IntegratedChart.js');
const { DEFAULT_CHART_EVENT_VISIBILITY, EVENT_CATEGORY_MAP } = await import('../../types/chartVisibility.js');

const ALL_EVENT_TYPES = Object.keys(EVENT_CATEGORY_MAP) as EventType[];

function ev(index: number, fields: Partial<StoredEvent> & Pick<StoredEvent, 'type' | 'timestamp'>): StoredEvent {
  return {
    sequence: index,
    inputType: null,
    data: null,
    hash: `h${index}`,
    previousHash: null,
    ...fields,
  } as StoredEvent;
}

/** 全種類のイベントを 2 件ずつ。外部入力・内部ペースト・打鍵の時間は、系列になる値を持たせる */
function everyEvent(): StoredEvent[] {
  const fields: Partial<StoredEvent>[] = [...ALL_EVENT_TYPES, ...ALL_EVENT_TYPES].map((type, i) => {
    if (type === 'contentChange') return { type, data: 'ab', inputType: 'insertText' };
    if (type === 'keyUp') return { type, data: { key: 'a', code: 'KeyA', dwellTime: 80 + i } } as Partial<StoredEvent>;
    if (type === 'keyDown')
      return { type, data: { key: 'b', code: 'KeyB', flightTime: 120 + i } } as Partial<StoredEvent>;
    return { type };
  });
  for (const inputType of ['insertFromPaste', 'insertFromDrop', 'insertFromInternalPaste'] as const) {
    fields.push({ type: 'contentChange', data: 'pasted', inputType });
  }
  return fields.map((f, i) => ev(i, { ...f, type: f.type!, timestamp: i * 130 }));
}

/** 撮影の契機ごとに 1 枚と、知らない契機・欠損・改竄の疑いの画像 */
function everyScreenshot(): VerifyScreenshot[] {
  const shot = (id: string, captureType: string, timestamp: number, extra: Partial<VerifyScreenshot> = {}) =>
    ({ id, captureType, timestamp, verified: true, ...extra }) as VerifyScreenshot;
  return [
    shot('s1', 'periodic', 100),
    shot('s2', 'focusLost', 200),
    shot('s3', 'focusRegained', 300),
    shot('s4', 'manual', 400),
    shot('s5', 'someFutureKind', 500),
    shot('s6', 'periodic', 600, { missing: true, verified: false }),
    shot('s7', 'periodic', 700, { verified: false }),
  ];
}

/** 種類ごとの表示を決めて描いたときの系列 */
function datasetsOf(
  events: StoredEvent[],
  screenshots: VerifyScreenshot[],
  isShown: (type: EventType) => boolean
): Dataset[] {
  const chart = new IntegratedChart({ canvas: {} as HTMLCanvasElement });
  chart.setEventVisibility({
    ...DEFAULT_CHART_EVENT_VISIBILITY,
    events: Object.fromEntries(ALL_EVENT_TYPES.map((type) => [type, isShown(type)])),
  });
  chart.draw(events, screenshots);
  return chartConfigs.at(-1)!.data.datasets as Dataset[];
}

/** 点ごとに値を返す関数 (スクリーンショットの色・形) を、点の順の値の並びに置き換える */
function resolved(datasets: Dataset[]): Record<string, unknown>[] {
  return datasets.map((dataset) =>
    Object.fromEntries(
      Object.entries(dataset).map(([name, value]) => [
        name,
        typeof value === 'function' ? dataset.data.map((raw) => value({ raw })) : value,
      ])
    )
  );
}

const labels = (datasets: Dataset[]): string[] => datasets.map((d) => d.label);

beforeEach(() => {
  chartConfigs.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

/** 系列になる種類と、その種類の表示を切ったときに消える系列 */
const SERIES_OF: Partial<Record<EventType, string[]>> = {
  contentChange: ['charts.datasets.typingSpeed', 'charts.datasets.internalPaste'],
  keyUp: ['Dwell Time'],
  keyDown: ['Flight Time'],
  externalInput: ['charts.events.externalInput'],
  humanAttestation: ['charts.datasets.humanAttestation'],
  screenshotCapture: [
    'charts.datasets.periodicCapture',
    'charts.datasets.focusLostCapture',
    'charts.datasets.focusRegainedCapture',
    'charts.datasets.manualCapture',
    'charts.datasets.otherCapture',
  ],
  termsAccepted: ['charts.events.termsAccepted'],
  preExportAttestation: ['charts.datasets.preExportAttestation'],
  editorInitialized: ['charts.events.editorInitialized'],
  networkStatusChange: ['charts.datasets.networkStatusChange'],
  codeExecution: ['charts.events.codeExecution'],
  terminalInput: ['charts.events.terminalInput'],
  screenShareStart: ['charts.events.screenShareStart'],
  screenShareStop: ['charts.events.screenShareStop'],
  templateInjection: ['charts.events.templateInjection'],
  windowResize: ['charts.events.windowResize'],
  contentSnapshot: ['charts.datasets.contentSnapshot'],
};

describe('series of the integrated chart', () => {
  it('builds the same series, in the same order, as before the series became a list of definitions', () => {
    const expected = JSON.parse(
      readFileSync(new URL('./fixtures/integratedChartDatasets.json', import.meta.url), 'utf-8')
    );

    expect(resolved(datasetsOf(everyEvent(), everyScreenshot(), () => true))).toStrictEqual(expected);
  });

  it.each(ALL_EVENT_TYPES)('drops only the series of %s when that event type alone is hidden', (hidden) => {
    const all = labels(datasetsOf(everyEvent(), everyScreenshot(), () => true));
    const gone = SERIES_OF[hidden] ?? [];
    expect(all).toEqual(expect.arrayContaining(gone));

    expect(labels(datasetsOf(everyEvent(), everyScreenshot(), (type) => type !== hidden))).toEqual(
      all.filter((label) => !gone.includes(label))
    );
  });

  it('keeps the speed and keystroke series but no marker series when the answer has nothing to mark', () => {
    const datasets = datasetsOf([ev(0, { type: 'cursorPositionChange', timestamp: 0 })], [], () => true);

    expect(labels(datasets)).toEqual(['charts.datasets.typingSpeed', 'Dwell Time', 'Flight Time']);
  });
});
