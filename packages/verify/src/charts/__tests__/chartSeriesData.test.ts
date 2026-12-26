/**
 * チャートが描く系列の単位と、点からイベント列の位置への対応 (#1077 / #1073)。
 *
 * 速度の系列は統合グラフ (x は ms) とタイムライン (time は秒) で共通の計算に寄せた (外部入力の印も同じ単位)。打鍵と軌跡の点の
 * `eventIndex` は `findIndex` から位置の表に替えた。描画の手前で作るキャッシュを見て、単位と位置が
 * 置き換える前と変わらないこと、位置データの無い答案で前の答案の軌跡を残さないこと、統合グラフを後から描くときに
 * それまでに選んだ表示設定で描くことを固定する。
 * canvas は寸法を返すだけの偽物 (描画命令は捨てる)。Chart.js も構成を受け取るだけの偽物にする。
 */

import type { InputType, KeystrokeDynamicsData, MousePositionData, StoredEvent } from '@typedcode/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** 偽の Chart.js が受け取った構成 (描いた順) */
const chartConfigs = vi.hoisted(
  () =>
    [] as {
      data: { datasets: { label?: string }[] };
      options: { plugins: { tooltip: { callbacks: { label: (ctx: unknown) => string } } } };
    }[]
);

vi.mock('chart.js', () => {
  class Chart {
    static register(): void {}
    constructor(_canvas: unknown, config: (typeof chartConfigs)[number]) {
      chartConfigs.push(config);
    }
    destroy(): void {}
    update(): void {}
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

const { IntegratedChart } = await import('../IntegratedChart.js');
const { DEFAULT_CHART_EVENT_VISIBILITY } = await import('../../types/chartVisibility.js');
const { t } = await import('../../i18n/index.js');
const { MouseChart } = await import('../MouseChart.js');
const { TimelineChart } = await import('../TimelineChart.js');

/** 寸法を返し、描画命令はすべて捨てる canvas */
function fakeCanvas(): HTMLCanvasElement {
  const ctx: CanvasRenderingContext2D = new Proxy({} as CanvasRenderingContext2D, {
    get: (_target, prop) => (prop === 'measureText' ? () => ({ width: 0 }) : () => {}),
    set: () => true,
  });
  return {
    width: 0,
    height: 0,
    parentElement: null,
    getContext: () => ctx,
    getBoundingClientRect: () => ({ width: 400, height: 200 }),
  } as unknown as HTMLCanvasElement;
}

let seq = 0;
function ev(fields: Partial<StoredEvent> & Pick<StoredEvent, 'type' | 'timestamp'>): StoredEvent {
  seq++;
  return { sequence: seq, inputType: null, data: null, hash: `h${seq}`, previousHash: null, ...fields } as StoredEvent;
}

function typed(timestamp: number, data: string, inputType: InputType = 'insertText'): StoredEvent {
  return ev({ type: 'contentChange', timestamp, data, inputType });
}

function keyUp(timestamp: number, key: string, dwellTime: number): StoredEvent {
  const data: KeystrokeDynamicsData = {
    key,
    code: `Key${key.toUpperCase()}`,
    dwellTime,
    modifiers: { shift: false, ctrl: false, alt: false, meta: false },
  };
  return ev({ type: 'keyUp', timestamp, data });
}

function mouseAt(timestamp: number, x: number, y: number): StoredEvent {
  const data: MousePositionData = { x, y, clientX: x, clientY: y, screenX: x, screenY: y };
  return ev({ type: 'mousePositionChange', timestamp, data });
}

/** 0 ms と 5000 ms に 1 文字ずつ、6000 ms に最後のイベント (速度は 0.2, 0.2, 0.2, 0.2, 0.2, 0.4, 0.2) */
function twoCharsSixSeconds(): StoredEvent[] {
  return [typed(0, 'a'), typed(5000, 'b'), ev({ type: 'focusChange', timestamp: 6000, data: { focused: true } })];
}

const SPEEDS = [0.2, 0.2, 0.2, 0.2, 0.2, 0.4, 0.2];

beforeEach(() => {
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** 外部からの貼り付け (2500 ms)・ドロップ (3000 ms) と、内部貼り付け (3500 ms。外部入力の印は付けない) */
function pastedAndDropped(): StoredEvent[] {
  return [
    typed(0, 'a'),
    typed(2500, 'pasted', 'insertFromPaste'),
    typed(3000, 'dropped', 'insertFromDrop'),
    typed(3500, 'copied', 'insertFromInternalPaste'),
    ev({ type: 'focusChange', timestamp: 4000, data: { focused: true } }),
  ];
}

describe('time units of the speed series and the external input markers', () => {
  it('gives the integrated chart one point per second with x in milliseconds', () => {
    const chart = new IntegratedChart({ canvas: fakeCanvas() } as ConstructorParameters<typeof IntegratedChart>[0]);

    chart.draw(twoCharsSixSeconds(), []);

    expect(chart.getCache()?.typingSpeedData).toEqual(SPEEDS.map((y, i) => ({ x: i * 1000, y })));
  });

  it('gives the timeline one point per second with time in seconds', () => {
    const chart = new TimelineChart({ canvas: fakeCanvas() });
    const events = twoCharsSixSeconds();

    chart.draw(events, events);

    expect(chart.getCache()?.typingSpeedData).toEqual(SPEEDS.map((speed, time) => ({ time, speed })));
  });

  it('places external paste and drop markers in milliseconds on the integrated chart', () => {
    const chart = new IntegratedChart({ canvas: fakeCanvas() } as ConstructorParameters<typeof IntegratedChart>[0]);

    chart.draw(pastedAndDropped(), []);

    expect(chart.getCache()?.externalInputMarkers).toEqual([
      { timestamp: 2500, type: 'insertFromPaste' },
      { timestamp: 3000, type: 'insertFromDrop' },
    ]);
  });

  it('places external paste and drop markers in seconds on the timeline', () => {
    const chart = new TimelineChart({ canvas: fakeCanvas() });
    const events = pastedAndDropped();

    chart.draw(events, events);

    expect(chart.getCache()?.externalInputMarkers).toEqual([
      { time: 2.5, type: 'insertFromPaste' },
      { time: 3, type: 'insertFromDrop' },
    ]);
  });
});

describe('positions of chart points in the shown event list', () => {
  /** 表示中の列: 重複した sequence と、点の側に無い sequence を含む */
  function shownList(points: StoredEvent[]): StoredEvent[] {
    const [first, second] = points;
    return [
      ev({ type: 'focusChange', timestamp: 0 }),
      second!,
      first!,
      { ...first! },
      ev({ type: 'focusChange', timestamp: 1 }),
    ];
  }

  it('maps each keystroke point to the first position of its sequence, or -1 when absent', () => {
    const keyUps = [keyUp(10, 'a', 80), keyUp(20, 'b', 90), keyUp(30, 'c', 70)];
    const currentEvents = shownList(keyUps);
    const chart = new TimelineChart({ canvas: fakeCanvas() });

    chart.draw(keyUps, currentEvents);

    expect(chart.getCache()?.keyUpData.map((p) => p.eventIndex)).toEqual(
      keyUps.map((e) => currentEvents.findIndex((c) => c.sequence === e.sequence))
    );
  });

  it('maps each mouse trajectory point to the first position of its sequence, or -1 when absent', () => {
    const moves = [mouseAt(10, 1, 2), mouseAt(20, 3, 4), mouseAt(30, 5, 6)];
    const currentEvents = shownList(moves);
    const chart = new MouseChart({ canvas: fakeCanvas() });

    chart.draw(moves, currentEvents);

    expect(chart.getCache()?.positions.map((p) => p.eventIndex)).toEqual(
      moves.map((e) => currentEvents.findIndex((c) => c.sequence === e.sequence))
    );
  });
});

describe('mouse trajectory of an answer without positions (#1073)', () => {
  it('drops the previous answer trajectory and clears the canvas', () => {
    const canvas = fakeCanvas();
    const chart = new MouseChart({ canvas });
    const moves = [mouseAt(10, 1, 2)];
    chart.draw(moves, moves);
    // 寸法を設定し直すと canvas の中身は消える。設定し直したかを見るために一度ずらす
    canvas.width = 1;

    const typing = [typed(0, 'a')];
    chart.draw(typing, typing);

    expect(chart.getCache()).toBeNull();
    expect(canvas.width).toBe(400);
  });

  it('says there is no record in place of the plot, only while the answer has no positions (#1442)', () => {
    const section = { style: {} } as HTMLElement;
    const noRecord = { hidden: true } as HTMLElement;
    const chart = new MouseChart({ canvas: fakeCanvas(), section, noRecord });
    const shownAfter = (events: StoredEvent[]) => {
      chart.draw(events, events);
      return { plot: section.style.display, noRecord: !noRecord.hidden };
    };

    expect(shownAfter([typed(0, 'a')])).toEqual({ plot: 'none', noRecord: true });
    expect(shownAfter([mouseAt(10, 1, 2)])).toEqual({ plot: 'block', noRecord: false });
    expect(shownAfter([ev({ type: 'mousePositionChange', timestamp: 5 })])).toEqual({ plot: 'none', noRecord: true });
  });
});

describe('integrated chart drawn after the event visibility was changed (#1077)', () => {
  it('draws with the visibility chosen while it was not drawn', () => {
    const typingSpeed = t('charts.datasets.typingSpeed');
    const labelsOfLastDraw = () => chartConfigs.at(-1)!.data.datasets.map((d) => d.label);
    const chart = new IntegratedChart({ canvas: fakeCanvas() } as ConstructorParameters<typeof IntegratedChart>[0]);
    // 既定の表示設定では速度の線を描く (下の比較が空振りしないことの確認)
    chart.draw(twoCharsSixSeconds(), []);
    expect(labelsOfLastDraw()).toContain(typingSpeed);

    // 統合グラフのパネルが非表示の間に「内容」のカテゴリを外し、表示したときに描く
    const fresh = new IntegratedChart({ canvas: fakeCanvas() } as ConstructorParameters<typeof IntegratedChart>[0]);
    fresh.setEventVisibility({
      ...DEFAULT_CHART_EVENT_VISIBILITY,
      categories: { ...DEFAULT_CHART_EVENT_VISIBILITY.categories, content: false },
    });
    fresh.draw(twoCharsSixSeconds(), []);

    expect(labelsOfLastDraw()).not.toContain(typingSpeed);
  });
});

describe('the tooltip of a screenshot in the integrated chart (#1442)', () => {
  it('calls an image verified only when the proof of the answer was evaluated', () => {
    const screenshot = { captureType: 'periodic', timestamp: 1000, verified: true, missing: false };
    const tooltip = (evaluated: boolean) => {
      const chart = new IntegratedChart({ canvas: fakeCanvas() } as ConstructorParameters<typeof IntegratedChart>[0]);
      chart.draw(twoCharsSixSeconds(), [], { evaluated });
      const context = { dataset: { label: t('charts.datasets.periodicCapture') }, raw: { screenshot } };
      return chartConfigs.at(-1)!.options.plugins.tooltip.callbacks.label(context);
    };
    expect(tooltip(true)).toMatch(/\[検証済み\]$|\[verified\]$/);
    expect(tooltip(false)).toMatch(/\[確かめていない\]$|\[not checked\]$/);
  });
});
