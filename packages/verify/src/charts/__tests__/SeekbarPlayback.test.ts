// @vitest-environment happy-dom
/**
 * 記録の再生 (シークバー) が、変化の無い表示を描き直さないことと、省いても表示が古くならないこと (#1081)。
 *
 * 実時間再生 (×1/×10/×60) は次のイベントを待つ間も 50 ms ごとに tick する。以前は tick のたびにコードプレビューの
 * innerHTML を置き換え、統合グラフのマーカーを Chart.js の update で描き直していた。省くかどうかは「前に描いた添字」
 * ではなく、プレビューに描いた本文と子ノード・チャートがいま描いているマーカーの位置と比べて決める。結果パネルが
 * 同じ code 要素に書く経路、画像から動かしたマーカー、同じ件数の別答案への切り替えがあるため。
 *
 * 組み立ては実物の ChartController (index.html の要素・ライトボックス・`verify:seek-to-event` の配線) で行い、
 * Chart.js だけを偽物に差し替える (happy-dom の canvas では描けない)。時計は偽時計で進める。
 */

import { verifyContentReplay, type StoredEvent } from '@typedcode/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChartController } from '../../ui/controllers/ChartController.js';
import { ResultPanel, type ResultData } from '../../ui/ResultPanel.js';
import { mountVerifyIndexHtml } from '../../ui/__tests__/verifyDom.js';
import type { VerifyScreenshot } from '../../types.js';
import type { IntegratedChart } from '../IntegratedChart.js';
import { SeekbarController, type PlaybackMode } from '../SeekbarController.js';
import { replayOf, unsupportedReplayOf } from './fixtures/replayOf.js';

/** SeekbarController の再生の tick (PLAY_TICK_MS) */
const TICK_MS = 50;

let seq = 0;
function ev(timestamp: number, fields: Partial<StoredEvent> & Pick<StoredEvent, 'type'>): StoredEvent {
  seq++;
  return {
    sequence: seq,
    timestamp,
    inputType: null,
    data: null,
    rangeOffset: null,
    rangeLength: null,
    range: null,
    previousHash: null,
    hash: `h${seq}`,
    description: null,
    isMultiLine: null,
    deletedLength: null,
    insertedText: null,
    insertLength: null,
    deleteDirection: null,
    selectedText: null,
    ...fields,
  } as StoredEvent;
}

function insert(timestamp: number, text: string, offset: number): StoredEvent {
  return ev(timestamp, {
    type: 'contentChange',
    inputType: 'insertText',
    data: text,
    rangeOffset: offset,
    rangeLength: 0,
  });
}

function keyDown(timestamp: number): StoredEvent {
  return ev(timestamp, {
    type: 'keyDown',
    data: { key: 'Shift', code: 'ShiftLeft' } as unknown as StoredEvent['data'],
  });
}

/** Issue #1081 の 3 件: 0 ms に a、5,000 ms に keyDown (本文は変わらない)、6,000 ms に末尾へ b */
function issueEvents(): StoredEvent[] {
  return [insert(0, 'a', 0), keyDown(5000), insert(6000, 'b', 1)];
}

/** 検証の内容再生 (shared の `verifyContentReplay`) を先頭から index 件まで回した文書 */
function sharedReplayAt(events: StoredEvent[], index: number): string {
  return verifyContentReplay(events.slice(0, index), '').reconstructedContent ?? '';
}

interface Mounted {
  controller: ChartController;
  seekbar: SeekbarController;
  chart: IntegratedChart;
  /** `#code-preview code` (結果パネルとシークバーが書く要素) */
  code: HTMLElement;
  /** Chart.js の update (= マーカーを含む注釈の描き直し) の回数 */
  redraws(): number;
  /** チャートの注釈に描かれているシークバーのマーカーの位置 (無ければ null) */
  marker(): number | null;
}

const mounted: Mounted[] = [];

/**
 * 実物の ChartController を index.html の上に組み立て、統合グラフに「描画済み」の偽の Chart.js を差し込む。
 * TabController.renderCharts と同じく、チャートを描いてからシークバーを events で初期化する。
 */
function mount(events: StoredEvent[], finalContent: string): Mounted {
  mountVerifyIndexHtml();
  const controller = new ChartController();
  controller.initialize();
  const seekbar = controller.getSeekbarController()!;
  const chart = controller.getIntegratedChart()!;

  const annotation = { annotations: {} as Record<string, { xMin?: number } | undefined> };
  const update = vi.fn();
  // draw() の代わり。注釈の組み立て (buildAnnotations) は cache が無いと何も描かないので、空の系列だけ持たせる
  Object.assign(chart as unknown as Record<string, unknown>, {
    chart: { options: { plugins: { annotation } }, update, destroy: vi.fn() },
    cache: { focusEvents: [], visibilityEvents: [], totalTime: 0 },
  });

  seekbar.setIntegratedChart(chart);
  seekbar.initialize(events, replayOf(events, finalContent), finalContent);
  const code = document.querySelector<HTMLElement>('#code-preview code')!;
  const m: Mounted = {
    controller,
    seekbar,
    chart,
    code,
    redraws: () => update.mock.calls.length,
    marker: () => annotation.annotations['seekbar-marker']?.xMin ?? null,
  };
  mounted.push(m);
  return m;
}

/** プレビューに表示している本文 (行番号を除く) */
function previewText(code: HTMLElement): string {
  return [...code.querySelectorAll('.line-content')].map((el) => el.textContent ?? '').join('\n');
}

function eventCountText(): string {
  return document.getElementById('seekbar-event-count')!.textContent ?? '';
}

/** `el` の子の置き換え (innerHTML の代入) を数え始める。子を入れた記録 1 件を 1 回と数える */
function countChildReplacements(el: HTMLElement): () => number {
  const observer = new MutationObserver(() => {});
  observer.observe(el, { childList: true });
  let count = 0;
  return () => {
    count += observer.takeRecords().filter((r) => r.type === 'childList' && r.addedNodes.length > 0).length;
    return count;
  };
}

/** 再生モードを steps (既定) から巡回させて target にする */
function setMode(seekbar: SeekbarController, target: PlaybackMode): void {
  while (seekbar.getPlaybackMode() !== target) seekbar.cyclePlaybackMode();
}

interface WithCallbacks {
  seekbar: SeekbarController;
  code: HTMLElement;
  onSeek: ReturnType<typeof vi.fn<(eventIndex: number) => void>>;
  onPlayStateChange: ReturnType<typeof vi.fn<(isPlaying: boolean) => void>>;
}

/**
 * コールバックの契約を見る用。ChartController はコールバックを渡さないので、同じ index.html の要素で
 * SeekbarController を直接組み立てる (要素の対応は ChartController.initialize と同じ)。
 */
function mountWithCallbacks(events: StoredEvent[], finalContent: string): WithCallbacks {
  mountVerifyIndexHtml();
  const byId = (id: string) => document.getElementById(id);
  const code = document.querySelector<HTMLElement>('#code-preview code')!;
  const onSeek = vi.fn<(eventIndex: number) => void>();
  const onPlayStateChange = vi.fn<(isPlaying: boolean) => void>();
  const seekbar = new SeekbarController(
    {
      floatingSeekbar: byId('chart-seekbar'),
      slider: byId('seekbar-slider') as HTMLInputElement | null,
      progressBar: byId('seekbar-progress'),
      timeDisplay: byId('seekbar-time'),
      eventCountDisplay: byId('seekbar-event-count'),
      startButton: byId('seekbar-start'),
      prevButton: byId('seekbar-prev'),
      playButton: byId('seekbar-play'),
      playIcon: byId('play-icon'),
      nextButton: byId('seekbar-next'),
      endButton: byId('seekbar-end'),
      speedButton: byId('seekbar-speed'),
      markersContainer: byId('seekbar-markers'),
      contentPreview: code,
      replayState: byId('seekbar-replay-state'),
    },
    { onSeek, onPlayStateChange }
  );
  seekbar.setupEventListeners();
  seekbar.initialize(events, replayOf(events, finalContent), finalContent);
  disposers.push(() => seekbar.destroy());
  return { seekbar, code, onSeek, onPlayStateChange };
}

const disposers: Array<() => void> = [];

function timeText(): string {
  return document.getElementById('seekbar-time')!.textContent ?? '';
}

function click(id: string): void {
  document.getElementById(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

/** 再生の契約を見る 5 件: 0 / 100 ms に a・b、1,000 ms に keyDown、3,000 / 3,050 ms に c・d */
function contractEvents(): StoredEvent[] {
  return [insert(0, 'a', 0), insert(100, 'b', 1), keyDown(1000), insert(3000, 'c', 2), insert(3050, 'd', 3)];
}

/** 結果パネルの描画に要る最小の ResultData (表示する本文だけを変える) */
function resultData(content: string): ResultData {
  return {
    filename: 'other.c_proof.json',
    content,
    language: 'c',
    evaluated: true,
    result: { chainValid: true, pureTyping: true },
    eventCount: 3,
    typingTime: '1s',
    typingSpeed: '1',
    trustResult: { level: 'verified', issues: [] },
    headline: { finding: 'intact' },
  };
}

function screenshot(id: string, timestamp: number): VerifyScreenshot {
  return {
    id,
    filename: `${id}.jpg`,
    imageHash: id,
    captureType: 'periodic',
    eventSequence: 0,
    timestamp,
    imageUrl: null,
    imageBlob: null,
    verified: true,
    displayInfo: { width: 1, height: 1, devicePixelRatio: 1 },
    fileSizeBytes: 0,
  };
}

afterEach(() => {
  for (const m of mounted.splice(0)) {
    m.seekbar.destroy();
    m.controller.getScreenshotLightbox()?.close();
  }
  for (const dispose of disposers.splice(0)) dispose();
  vi.useRealTimers();
});

describe('SeekbarController x1 playback while waiting for the next event (#1081)', () => {
  it('neither replaces the preview nor redraws the marker during ticks that apply no event', () => {
    vi.useFakeTimers();
    const m = mount(issueEvents(), 'ab');
    m.seekbar.seekTo(1);
    setMode(m.seekbar, 'x1');
    m.seekbar.play();
    vi.advanceTimersByTime(TICK_MS); // 最初の 1 回の後から数える (Issue の再現と同じ)

    const replacements = countChildReplacements(m.code);
    const redrawsBefore = m.redraws();
    vi.advanceTimersByTime(TICK_MS * 98);

    expect(m.seekbar.getCurrentIndex()).toBe(1);
    expect(replacements()).toBe(0);
    expect(m.redraws() - redrawsBefore).toBe(0);
    expect(previewText(m.code)).toBe('a');
  });

  it('advances the counter and the marker at 5 s without replacing the unchanged preview', () => {
    vi.useFakeTimers();
    const m = mount(issueEvents(), 'ab');
    m.seekbar.seekTo(1);
    setMode(m.seekbar, 'x1');
    m.seekbar.play();
    vi.advanceTimersByTime(TICK_MS * 99);
    const replacements = countChildReplacements(m.code);
    const redrawsBefore = m.redraws();

    vi.advanceTimersByTime(TICK_MS); // 仮想時刻 5,000 ms = keyDown

    expect(m.seekbar.getCurrentIndex()).toBe(2);
    expect(eventCountText()).toBe('2 / 3');
    expect(m.marker()).toBe(5000);
    expect(m.redraws() - redrawsBefore).toBe(1);
    expect(replacements()).toBe(0);
    expect(previewText(m.code)).toBe('a');
  });

  it('shows ab once the virtual clock reaches 6 s', () => {
    vi.useFakeTimers();
    const m = mount(issueEvents(), 'ab');
    m.seekbar.seekTo(1);
    setMode(m.seekbar, 'x1');
    m.seekbar.play();
    vi.advanceTimersByTime(TICK_MS * 119);
    expect(m.seekbar.getCurrentIndex()).toBe(2);
    expect(previewText(m.code)).toBe('a');

    vi.advanceTimersByTime(TICK_MS); // 仮想時刻 6,000 ms

    expect(m.seekbar.getCurrentIndex()).toBe(3);
    expect(eventCountText()).toBe('3 / 3');
    expect(m.marker()).toBe(6000);
    expect(previewText(m.code)).toBe('ab');
    expect(previewText(m.code)).toBe(sharedReplayAt(issueEvents(), 3));
  });
});

describe('SeekbarController playback contract (#1081)', () => {
  it('applies one event per tick in steps mode, reports every tick and stops after the last event', () => {
    vi.useFakeTimers();
    const events = contractEvents();
    const s = mountWithCallbacks(events, 'abcd');
    s.seekbar.seekTo(0);
    s.onSeek.mockClear();
    s.seekbar.play();

    for (let k = 1; k <= events.length; k++) {
      vi.advanceTimersByTime(TICK_MS);
      expect(s.seekbar.getCurrentIndex(), `tick ${k}`).toBe(k);
      expect(previewText(s.code), `tick ${k}`).toBe(sharedReplayAt(events, k));
      expect(eventCountText(), `tick ${k}`).toBe(`${k} / 5`);
    }
    expect(timeText()).toBe('0:03.05 / 0:03.05');
    expect(s.seekbar.getIsPlaying()).toBe(true);

    vi.advanceTimersByTime(TICK_MS);

    expect(s.seekbar.getIsPlaying()).toBe(false);
    expect(s.onSeek.mock.calls.map(([i]) => i)).toEqual([1, 2, 3, 4, 5]);
    expect(s.onPlayStateChange.mock.calls.map(([p]) => p)).toEqual([true, false]);
  });

  it.each<[PlaybackMode, Array<[tick: number, index: number]>, number]>([
    [
      'x1',
      [
        [1, 1],
        [2, 1],
        [3, 2],
        [20, 2],
        [21, 3],
        [60, 3],
        [61, 4],
        [62, 5],
      ],
      63,
    ],
    [
      'x10',
      [
        [1, 2],
        [2, 2],
        [3, 3],
        [6, 3],
        [7, 5],
      ],
      8,
    ],
    [
      'x60',
      [
        [1, 3],
        [2, 5],
      ],
      3,
    ],
  ])(
    'applies exactly the events the virtual clock has reached in %s and reports every tick',
    (mode, checkpoints, stopTick) => {
      vi.useFakeTimers();
      const events = contractEvents();
      const s = mountWithCallbacks(events, 'abcd');
      s.seekbar.seekTo(0);
      s.onSeek.mockClear();
      setMode(s.seekbar, mode);
      s.seekbar.play();

      let elapsedTicks = 0;
      for (const [tick, index] of checkpoints) {
        vi.advanceTimersByTime(TICK_MS * (tick - elapsedTicks));
        elapsedTicks = tick;
        expect(s.seekbar.getCurrentIndex(), `tick ${tick}`).toBe(index);
        expect(previewText(s.code), `tick ${tick}`).toBe(sharedReplayAt(events, index));
        expect(eventCountText(), `tick ${tick}`).toBe(`${index} / 5`);
        expect(s.onSeek.mock.lastCall, `tick ${tick}`).toEqual([index]);
        expect(s.seekbar.getIsPlaying(), `tick ${tick}`).toBe(true);
      }

      vi.advanceTimersByTime(TICK_MS * (stopTick - elapsedTicks));

      expect(s.seekbar.getIsPlaying()).toBe(false);
      // 位置が変わらない tick も含めて、止まる tick の前まで毎回呼ぶ (従来の契約)
      expect(s.onSeek).toHaveBeenCalledTimes(stopTick - 1);
      expect(s.onPlayStateChange.mock.calls.map(([p]) => p)).toEqual([true, false]);
    }
  );

  it('restarts the virtual clock from the last applied event when the speed changes during playback', () => {
    vi.useFakeTimers();
    const events = contractEvents();
    const s = mountWithCallbacks(events, 'abcd');
    s.seekbar.seekTo(0);
    setMode(s.seekbar, 'x1');
    s.seekbar.play();
    vi.advanceTimersByTime(TICK_MS * 18); // 仮想時刻 850 ms (b まで適用済み)
    expect(s.seekbar.getCurrentIndex()).toBe(2);

    s.seekbar.cyclePlaybackMode(); // ×1 → ×10。仮想時刻は b の 100 ms から数え直す
    expect(s.seekbar.getPlaybackMode()).toBe('x10');
    expect(document.getElementById('seekbar-speed')!.textContent).toBe('×10');

    const indices: number[] = [];
    for (let k = 0; k < 6; k++) {
      vi.advanceTimersByTime(TICK_MS);
      indices.push(s.seekbar.getCurrentIndex());
    }
    // 600 / 1,100 / 1,600 / 2,100 / 2,600 / 3,100 ms
    expect(indices).toEqual([2, 3, 3, 3, 3, 5]);
    expect(previewText(s.code)).toBe('abcd');
  });

  it('draws the play button as pause while playing and as play again once it stops', () => {
    const s = mountWithCallbacks(contractEvents(), 'abcd');
    const icon = document.getElementById('play-icon')!;
    const drawn = [icon.className];
    s.seekbar.play();
    drawn.push(icon.className);
    s.seekbar.pause();
    drawn.push(icon.className);
    expect(drawn).toEqual(['codicon codicon-play', 'codicon codicon-debug-pause', 'codicon codicon-play']);
    expect(icon.textContent).toBe('');
  });

  it('holds the position while paused and resumes the virtual clock from the last applied event', () => {
    vi.useFakeTimers();
    const events = contractEvents();
    const s = mountWithCallbacks(events, 'abcd');
    s.seekbar.seekTo(0);
    setMode(s.seekbar, 'x1');
    s.seekbar.play();
    vi.advanceTimersByTime(TICK_MS * 30); // 仮想時刻 1,450 ms (keyDown まで適用済み)
    expect(s.seekbar.getCurrentIndex()).toBe(3);

    s.seekbar.pause();
    const seeksWhilePaused = s.onSeek.mock.calls.length;
    vi.advanceTimersByTime(TICK_MS * 100);
    expect(s.seekbar.getIsPlaying()).toBe(false);
    expect(s.seekbar.getCurrentIndex()).toBe(3);
    expect(s.onSeek).toHaveBeenCalledTimes(seeksWhilePaused);
    expect(previewText(s.code)).toBe('ab');

    s.seekbar.play(); // keyDown の 1,000 ms から数え直す
    vi.advanceTimersByTime(TICK_MS * 39); // 2,950 ms
    expect(s.seekbar.getCurrentIndex()).toBe(3);
    vi.advanceTimersByTime(TICK_MS); // 3,000 ms
    expect(s.seekbar.getCurrentIndex()).toBe(4);
    expect(previewText(s.code)).toBe('abc');
    expect(s.onPlayStateChange.mock.calls.map(([p]) => p)).toEqual([true, false, true]);
  });

  it.each<PlaybackMode>(['steps', 'x1'])('restarts from the beginning when %s playback starts at the end', (mode) => {
    vi.useFakeTimers();
    const events = contractEvents();
    const s = mountWithCallbacks(events, 'abcd');
    expect(s.seekbar.getCurrentIndex()).toBe(5);
    setMode(s.seekbar, mode);
    s.seekbar.play();

    vi.advanceTimersByTime(TICK_MS);

    expect(s.seekbar.getCurrentIndex()).toBe(1);
    expect(previewText(s.code)).toBe('a');
    expect(eventCountText()).toBe('1 / 5');
    expect(s.onSeek.mock.calls.map(([i]) => i)).toEqual([1]);
    expect(s.onPlayStateChange.mock.calls.map(([p]) => p)).toEqual([true]);
  });
});

describe('SeekbarController display stays current after skipping redraws (#1081)', () => {
  it('shows the replayed document and moves the marker for every manual seek', () => {
    const events = contractEvents();
    const m = mount(events, 'abcd');
    const slider = document.getElementById('seekbar-slider') as HTMLInputElement;
    m.seekbar.seekTo(3);
    expect(m.marker()).toBe(1000);

    click('seekbar-start');
    expect(m.seekbar.getCurrentIndex()).toBe(0);
    expect(previewText(m.code)).toBe('');
    expect(m.marker()).toBeNull();

    for (let k = 1; k <= events.length; k++) {
      click('seekbar-next');
      expect(m.seekbar.getCurrentIndex(), `next ${k}`).toBe(k);
      expect(previewText(m.code), `next ${k}`).toBe(sharedReplayAt(events, k));
      expect(m.marker(), `next ${k}`).toBe(events[k - 1]!.timestamp);
    }

    slider.value = '2';
    slider.dispatchEvent(new Event('input'));
    expect(previewText(m.code)).toBe('ab');
    expect(m.marker()).toBe(100);

    click('seekbar-prev');
    expect(previewText(m.code)).toBe('a');
    expect(m.marker()).toBe(0);

    click('seekbar-end');
    expect(previewText(m.code)).toBe('abcd');
    expect(eventCountText()).toBe('5 / 5');
    expect(m.marker()).toBe(3050);
  });

  it('names the marker of an unverified internal paste apart from that of an external input', () => {
    const m = mount(contractEvents(), 'abcd');
    m.seekbar.setKeyMoments([
      { kind: 'external-input', fromEventIndex: 1, timestamp: 500, unverifiedInternalPaste: true },
      { kind: 'external-input', fromEventIndex: 2, timestamp: 1000 },
    ]);
    const markers = [...document.querySelectorAll<HTMLElement>('#seekbar-markers .seek-marker')];
    expect(markers.map((marker) => marker.title)).toEqual(['unverified-internal-paste @ #1', 'external-input @ #2']);
  });

  it('jumps to a key moment and to an analysis evidence with the document of that position', () => {
    const events = contractEvents();
    const m = mount(events, 'abcd');
    m.seekbar.setKeyMoments([{ kind: 'longest-pause', fromEventIndex: 2, timestamp: 1000, value: 2000 }]);

    document.querySelector<HTMLElement>('#seekbar-markers .seek-marker')!.click();
    expect(m.seekbar.getCurrentIndex()).toBe(3);
    expect(previewText(m.code)).toBe('ab');
    expect(m.marker()).toBe(1000);

    document.dispatchEvent(new CustomEvent('verify:seek-to-event', { detail: { eventIndex: 3 } }));
    expect(m.seekbar.getCurrentIndex()).toBe(4);
    expect(previewText(m.code)).toBe('abc');
    expect(m.marker()).toBe(3000);
  });

  it('redraws the preview the result panel wrote over when seeking to the same position', () => {
    const m = mount(contractEvents(), 'abcd');
    m.seekbar.seekTo(2);
    expect(previewText(m.code)).toBe('ab');

    new ResultPanel().render(resultData('other answer'));
    expect(m.code.textContent).toContain('other answer');

    m.seekbar.seekTo(2);
    expect(previewText(m.code)).toBe('ab');
  });

  it('restores the preview the result panel cleared on the next playback tick without a new event', () => {
    vi.useFakeTimers();
    const m = mount(issueEvents(), 'ab');
    m.seekbar.seekTo(1);
    setMode(m.seekbar, 'x1');
    m.seekbar.play();
    vi.advanceTimersByTime(TICK_MS * 10);

    new ResultPanel().reset();
    expect(previewText(m.code)).toBe('');

    vi.advanceTimersByTime(TICK_MS);
    expect(m.seekbar.getCurrentIndex()).toBe(1);
    expect(previewText(m.code)).toBe('a');
  });

  it('moves the marker back from a screenshot to the playback position on the next tick', () => {
    vi.useFakeTimers();
    const m = mount(issueEvents(), 'ab');
    const lightbox = m.controller.getScreenshotLightbox()!;
    const shots = [screenshot('s1', 1500), screenshot('s2', 2500)];
    lightbox.setScreenshots(shots);
    m.seekbar.seekTo(1);
    setMode(m.seekbar, 'x1');
    m.seekbar.play();
    vi.advanceTimersByTime(TICK_MS * 10);
    expect(m.marker()).toBe(0);

    // 画像の拡大表示で次の画像へ送ると、ChartController がマーカーを画像の時刻へ動かす
    lightbox.open(shots[0]!);
    document.querySelector<HTMLElement>('.lightbox-next')!.click();
    expect(m.marker()).toBe(2500);

    vi.advanceTimersByTime(TICK_MS);
    expect(m.seekbar.getCurrentIndex()).toBe(1);
    expect(m.marker()).toBe(0);
  });

  it('moves the marker back from a screenshot when seeking to the same position', () => {
    const m = mount(issueEvents(), 'ab');
    m.seekbar.seekTo(2);
    expect(m.marker()).toBe(5000);

    m.chart.updateMarker(2500); // ライトボックスの移動と同じ呼び出し
    m.seekbar.seekTo(2);

    expect(m.marker()).toBe(5000);
  });

  it('shows the other answer and drops the previous marker after switching to one with the same number of events', () => {
    const answerA = [insert(0, 'a', 0), insert(100, 'b', 1), insert(200, 'c', 2)];
    const answerB = [insert(10, 'x', 0), insert(1100, 'y', 1), insert(2200, 'z', 2)];
    const m = mount(answerA, 'abc');
    m.seekbar.seekTo(2);
    expect(previewText(m.code)).toBe('ab');
    expect(m.marker()).toBe(100);

    // TabController.renderResult と同じ順: 結果パネル → 統合グラフ → シークバーの初期化
    new ResultPanel().render(resultData('xyz'));
    m.seekbar.initialize(answerB, replayOf(answerB, 'xyz'), 'xyz');
    expect(previewText(m.code)).toBe('xyz');
    expect(eventCountText()).toBe('3 / 3');
    expect(m.marker()).toBeNull();

    m.seekbar.seekTo(2);
    expect(previewText(m.code)).toBe('xy');
    expect(m.marker()).toBe(1100);
  });
});

describe('SeekbarController preview keeps the replay rules and escaping (#960 / #1081)', () => {
  it('plays an internal paste without applying the audit marker and without redrawing on its tick', () => {
    vi.useFakeTimers();
    const events = [
      insert(0, 'hello', 0),
      // 監査マーカー (rangeOffset 無し。文書に触れない)
      ev(100, { type: 'contentChange', inputType: 'insertFromInternalPaste', data: 'lo', rangeLength: 2 }),
      ev(200, { type: 'contentChange', inputType: 'insertFromPaste', data: 'lo', rangeOffset: 5, rangeLength: 0 }),
    ];
    const m = mount(events, 'hellolo');
    m.seekbar.seekTo(0);
    m.seekbar.play();
    vi.advanceTimersByTime(TICK_MS);
    expect(previewText(m.code)).toBe('hello');

    const replacements = countChildReplacements(m.code);
    vi.advanceTimersByTime(TICK_MS);
    expect(m.seekbar.getCurrentIndex()).toBe(2);
    expect(previewText(m.code)).toBe(sharedReplayAt(events, 2));
    expect(replacements()).toBe(0);

    vi.advanceTimersByTime(TICK_MS);
    expect(previewText(m.code)).toBe('hellolo');
    expect(replacements()).toBe(1);
  });

  it('replaces the previewed document with a contentSnapshot during playback', () => {
    vi.useFakeTimers();
    const events = [
      insert(0, 'abc', 0),
      ev(100, { type: 'contentSnapshot', data: 'snapshot body' }),
      insert(200, '!', 13),
    ];
    const m = mount(events, 'snapshot body!');
    m.seekbar.seekTo(0);
    m.seekbar.play();

    const shown: string[] = [];
    for (let k = 0; k < events.length; k++) {
      vi.advanceTimersByTime(TICK_MS);
      shown.push(previewText(m.code));
    }
    expect(shown).toEqual(['abc', 'snapshot body', 'snapshot body!']);
  });

  it('rebuilds the final document from the events when the proof carries no content', () => {
    const events = [insert(0, 'ab\ncd', 0), insert(100, 'X', 4)];
    const m = mount(events, '');
    expect(previewText(m.code)).toBe(sharedReplayAt(events, 2));
    expect(previewText(m.code)).toBe('ab\ncXd');

    m.seekbar.seekTo(1);
    m.seekbar.seekTo(2);
    expect(previewText(m.code)).toBe('ab\ncXd');
  });

  it('escapes HTML special characters of the replayed document into text', () => {
    const body = '<b>x</b> & "q"\n\'r\' <img src=x onerror=alert(1)>';
    const m = mount([insert(0, body, 0)], body);

    expect(previewText(m.code)).toBe(body);
    expect(m.code.querySelectorAll('.line-content *')).toHaveLength(0);
    expect([...m.code.querySelectorAll('.line-number')].map((el) => el.textContent)).toEqual(['1', '2']);
  });
});

/** 再現の状態の表示 (状態契約の `#seekbar-replay-state`) */
function replayNotice(): { state?: string; fromEvent?: string; shown: boolean; text: string } {
  const element = document.getElementById('seekbar-replay-state')!;
  return {
    state: element.dataset.state,
    fromEvent: element.dataset.fromEvent,
    shown: !element.hidden,
    text: element.textContent ?? '',
  };
}

describe('SeekbarController says where the record could not be replayed (#812)', () => {
  const EXACT = { state: 'exact', fromEvent: undefined, shown: false, text: '' };

  it('shows nothing while every position is replayed as recorded', () => {
    const m = mount(issueEvents(), 'ab');
    for (const position of [3, 0, 1, 2, 3]) {
      m.seekbar.seekTo(position);
      expect(replayNotice(), `position ${position}`).toEqual(EXACT);
    }
  });

  it('marks the positions after an edit that does not fit, and keeps showing the rest', () => {
    const m = mount([insert(0, 'abc', 0), insert(100, 'x', 99), insert(200, 'd', 3)], 'abcd');

    // 最後の本文が提出された本文と同じでも、再現できた扱いにしない
    expect(previewText(m.code)).toBe('abcd');
    expect(replayNotice()).toMatchObject({ state: 'partial', fromEvent: '1', shown: true });
    expect(replayNotice().text).toContain('#1');

    m.seekbar.seekTo(1);
    expect([previewText(m.code), replayNotice()]).toEqual(['abc', EXACT]);
    m.seekbar.seekTo(2);
    expect([previewText(m.code), replayNotice().state]).toEqual(['abc', 'partial']);
  });

  it('marks only the last position when the submitted content differs from the replay', () => {
    const m = mount(issueEvents(), 'tampered');

    expect(previewText(m.code)).toBe('tampered');
    expect(replayNotice()).toMatchObject({ state: 'content-mismatch', fromEvent: undefined, shown: true });
    m.seekbar.seekTo(2);
    expect([previewText(m.code), replayNotice()]).toEqual(['a', EXACT]);
  });

  it('marks every position of a proof that is not supported', () => {
    const events = issueEvents();
    const m = mount(events, 'ab');
    m.seekbar.initialize(events, unsupportedReplayOf(events, 'ab'), 'ab');

    for (const position of [3, 0, 1]) {
      m.seekbar.seekTo(position);
      expect(replayNotice(), `position ${position}`).toMatchObject({ state: 'unsupported', shown: true });
    }
  });

  it('does not leave the mark of the previous answer', () => {
    const m = mount(issueEvents(), 'tampered');
    const next = issueEvents();
    m.seekbar.initialize(next, replayOf(next, 'ab'), 'ab');
    expect(replayNotice()).toEqual(EXACT);

    m.seekbar.initialize(next, replayOf(next, 'zz'), 'zz');
    expect(replayNotice().state).toBe('content-mismatch');
    m.seekbar.clear();
    expect(replayNotice()).toEqual(EXACT);
  });
});

describe('SeekbarController.clear for an answer without readable events (#1098)', () => {
  it('stops the previous answer playback so that it no longer rewrites the preview of the answer on screen', () => {
    vi.useFakeTimers();
    const s = mountWithCallbacks(contractEvents(), 'abcd');
    s.seekbar.seekTo(0);
    s.seekbar.play();
    vi.advanceTimersByTime(TICK_MS * 2);
    expect(previewText(s.code)).toBe('ab');

    // TabController.renderResult と同じ順: 結果パネルが表示中の答案の本文を書いてから、シークバーを片付ける
    new ResultPanel().render(resultData('unreadable answer'));
    s.onSeek.mockClear();
    s.seekbar.clear();

    // 次の tick を待たずに止まる
    expect(s.seekbar.getIsPlaying()).toBe(false);
    expect(s.onPlayStateChange.mock.lastCall).toEqual([false]);
    vi.advanceTimersByTime(TICK_MS * 10);
    expect(s.onSeek).not.toHaveBeenCalled();
    expect(s.code.textContent).toContain('unreadable answer');
  });

  it("hides the seekbar and drops the previous answer's range, position and key moments", () => {
    const s = mountWithCallbacks(contractEvents(), 'abcd');
    s.seekbar.setKeyMoments([{ kind: 'longest-pause', fromEventIndex: 2, timestamp: 1000, value: 2000 }]);
    s.seekbar.seekTo(2);
    const slider = document.getElementById('seekbar-slider') as HTMLInputElement;
    const markers = document.getElementById('seekbar-markers')!;
    expect(markers.children).toHaveLength(1);

    s.seekbar.clear();

    expect(document.getElementById('chart-seekbar')!.style.display).toBe('none');
    expect({ max: slider.max, value: slider.value }).toEqual({ max: '0', value: '0' });
    expect(markers.children).toHaveLength(0);
    expect(s.seekbar.getEvents()).toEqual([]);
  });
});
