/**
 * グラフの軸の最大値 (#1099)。
 *
 * 統合グラフとタイムラインは、速度の系列 (記録の 1 秒に 1 点) と打鍵の dwell・flight の最大値を
 * `Math.max(...配列, 下限)` で求めていた。引数に展開できる数には上限があり、長い答案 (数十時間の記録、
 * 数万回の打鍵) ではグラフの準備が `RangeError` で止まった。展開しない形に置き換えても、長い答案で
 * 準備が止まらないこと、軸の最大値が置き換える前の式と同じであることを固定する。
 * canvas は寸法を返すだけの偽物 (描画命令は捨てる)。Chart.js も構成を受け取るだけの偽物にする
 * (`chartSeriesData.test.ts` と同じ)。
 */

import type { InputType, KeystrokeDynamicsData, StoredEvent } from '@typedcode/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('chart.js', () => {
  class Chart {
    static register(): void {}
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

function integratedChart(): InstanceType<typeof IntegratedChart> {
  return new IntegratedChart({ canvas: fakeCanvas() } as ConstructorParameters<typeof IntegratedChart>[0]);
}

let seq = 0;
function ev(fields: Partial<StoredEvent> & Pick<StoredEvent, 'type' | 'timestamp'>): StoredEvent {
  seq++;
  return { sequence: seq, inputType: null, data: null, hash: `h${seq}`, previousHash: null, ...fields } as StoredEvent;
}

function typed(timestamp: number, data: string, inputType: InputType = 'insertText'): StoredEvent {
  return ev({ type: 'contentChange', timestamp, data, inputType });
}

function keystroke(type: 'keyUp' | 'keyDown', timestamp: number, time: number): StoredEvent {
  const data: KeystrokeDynamicsData = {
    key: 'a',
    code: 'KeyA',
    ...(type === 'keyUp' ? { dwellTime: time } : { flightTime: time }),
    modifiers: { shift: false, ctrl: false, alt: false, meta: false },
  };
  return ev({ type, timestamp, data });
}

/** 種を固定した疑似乱数 (mulberry32)。テストを再現可能にする */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 長い答案の点・件数。Node 24 では 125,000 件の展開は通り、200,000 件で `RangeError` になる (#1099) */
const LONG = 250_000;

/**
 * 速度の系列が `LONG` 点の答案 (0 ms から (LONG - 1) 秒まで)。最後の 1 秒に 10 文字打つので、
 * 系列の最大は末尾の 2 文字/秒 (軸は ceil(2 × 1.2) = 3)
 */
function longRecording(): StoredEvent[] {
  return [typed(0, 'a'), typed((LONG - 1) * 1000, 'x'.repeat(10))];
}

/** dwell と flight が合わせて `LONG` 件の答案 (1 ms ごと)。最大は末尾の flight 1234 ms (軸は 1300) */
function manyKeystrokes(): StoredEvent[] {
  const events: StoredEvent[] = [];
  for (let i = 0; i < LONG - 1; i++) {
    events.push(keystroke(i % 2 === 0 ? 'keyDown' : 'keyUp', i, (i % 200) + 20));
  }
  events.push(keystroke('keyDown', LONG - 1, 1234));
  return events;
}

beforeEach(() => {
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('axis maximum of a long answer (#1099)', () => {
  it('prepares the integrated chart for a speed series of 250,000 points', () => {
    const chart = integratedChart();
    const events = longRecording();

    chart.draw(events, []);

    expect(chart.getCache()?.typingSpeedData).toHaveLength(LONG);
    expect(chart.getCache()?.maxSpeed).toBe(3);
  });

  it('prepares the integrated chart for 250,000 dwell and flight times', () => {
    const chart = integratedChart();
    const events = manyKeystrokes();

    chart.draw(events, []);

    const cache = chart.getCache();
    expect((cache?.keystrokeData.dwell.length ?? 0) + (cache?.keystrokeData.flight.length ?? 0)).toBe(LONG);
    expect(cache?.maxKeystrokeTime).toBe(1300);
  });

  it('prepares the timeline for a speed series of 250,000 points', () => {
    const chart = new TimelineChart({ canvas: fakeCanvas() });
    const events = longRecording();

    chart.draw(events, events);

    expect(chart.getCache()?.typingSpeedData).toHaveLength(LONG);
    expect(chart.getCache()?.maxSpeed).toBe(3);
  });

  it('prepares the timeline for 250,000 dwell and flight times', () => {
    const chart = new TimelineChart({ canvas: fakeCanvas() });
    const events = manyKeystrokes();

    chart.draw(events, events);

    const cache = chart.getCache();
    expect((cache?.keyUpData.length ?? 0) + (cache?.keyDownData.length ?? 0)).toBe(LONG);
    expect(cache?.maxKeystrokeTime).toBe(1300);
  });
});

/**
 * 置き換える前の式 (`29d0898` の IntegratedChart.prepareData / TimelineChart.prepareTypingSpeedData)。
 * 引数に収まる大きさの答案で、比較の基準としてそのまま残す
 */
const referenceAxis = {
  integratedMaxSpeed: (speeds: number[]): number => Math.ceil(Math.max(...speeds, 1) * 1.2),
  integratedMaxKeystrokeTime: (dwell: number[], flight: number[]): number =>
    Math.ceil(Math.max(...dwell, ...flight, 300) / 100) * 100,
  timelineMaxSpeed: (speeds: number[]): number => Math.ceil(Math.max(...speeds, 1) * 1.2),
};

/**
 * 引数に収まる大きさの答案。速度の系列が空 (最後の時刻が負)・下限を下回る・上回る、打鍵が無い・下限を
 * 下回る・上回るものと、種を固定した乱数の答案
 */
function existingAnswers(): { name: string; events: StoredEvent[] }[] {
  const answers = [
    { name: 'empty speed series', events: [typed(-1000, 'a')] },
    { name: 'no typing', events: [ev({ type: 'focusChange', timestamp: 3000, data: { focused: true } })] },
    { name: 'speed below the floor', events: [typed(0, 'ab'), typed(4000, 'c')] },
    { name: 'speed above the floor', events: [typed(0, 'x'.repeat(17)), typed(2000, 'y'.repeat(9))] },
    { name: 'keystrokes below the floor', events: [keystroke('keyDown', 0, 120), keystroke('keyUp', 80, 95)] },
    { name: 'keystrokes above the floor', events: [keystroke('keyDown', 0, 450), keystroke('keyUp', 80, 2001)] },
  ];
  const random = rng(1099);
  for (let n = 0; n < 20; n++) {
    const events: StoredEvent[] = [];
    let timestamp = 0;
    const count = 1 + Math.floor(random() * 300);
    for (let i = 0; i < count; i++) {
      timestamp += Math.floor(random() * 400);
      const r = random();
      if (r < 0.4) events.push(typed(timestamp, 'z'.repeat(Math.floor(random() * 6))));
      else if (r < 0.7) events.push(keystroke('keyDown', timestamp, Math.floor(random() * 1500)));
      else events.push(keystroke('keyUp', timestamp, Math.floor(random() * 600)));
    }
    answers.push({ name: `random answer ${n}`, events });
  }
  return answers;
}

describe('axis maximum of an answer whose values fit in the arguments (#1099)', () => {
  it('gives the integrated chart the same speed axis as the spread formula', () => {
    for (const { name, events } of existingAnswers()) {
      const chart = integratedChart();
      chart.draw(events, []);
      const cache = chart.getCache()!;

      expect(cache.maxSpeed, name).toBe(referenceAxis.integratedMaxSpeed(cache.typingSpeedData.map((d) => d.y)));
    }
  });

  it('gives the integrated chart the same keystroke axis as the spread formula', () => {
    for (const { name, events } of existingAnswers()) {
      const chart = integratedChart();
      chart.draw(events, []);
      const cache = chart.getCache()!;

      expect(cache.maxKeystrokeTime, name).toBe(
        referenceAxis.integratedMaxKeystrokeTime(
          cache.keystrokeData.dwell.map((d) => d.y),
          cache.keystrokeData.flight.map((d) => d.y)
        )
      );
    }
  });

  it('gives the timeline the same speed axis as the spread formula', () => {
    for (const { name, events } of existingAnswers()) {
      const chart = new TimelineChart({ canvas: fakeCanvas() });
      chart.draw(events, events);
      const cache = chart.getCache()!;

      expect(cache.maxSpeed, name).toBe(referenceAxis.timelineMaxSpeed(cache.typingSpeedData.map((d) => d.speed)));
    }
  });
});
