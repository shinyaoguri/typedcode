// @vitest-environment happy-dom
/**
 * 結果パネルのチャートは、選択中のパネルだけを描き、非表示のパネルはタブを表示したときに描く (#1073 / #1077)。
 *
 * 非表示のパネルは `display: none` で寸法が 0×0 なので、そこで描くと描画バッファが 0×0 のまま残る (#1073)。
 * 見ていないパネルの集計と描画は結果の表示を遅らせる (#1077)。TabController (答案の表示) と ResultPanel
 * (タブの選択) を AppController と同じ配線でつなぎ、どのチャートを、どの答案で、いつ描いたかを見る。
 * 描画バッファの寸法そのものはレイアウトの無い happy-dom では測れないので E2E (`verify-web-charts.spec.ts`) が見る。
 * 必須の欄を欠く答案も結果画面を開くので、理由・本文・グラフ・再生を欄ごとに見る (#1312)。
 *
 * 読めるイベントの無い答案では、チャートの区画 (グラフ・共通統計・シークバー) ごと隠して前の答案のものを残さず、
 * 読める答案に戻ったら区画を出してから描く (#1098)。シークバーは実物 (index.html の要素) を使う。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarizeProcess, type StoredEvent } from '@typedcode/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartPanelName } from '../../charts/DeferredChartPanels.js';
import { SeekbarController } from '../../charts/SeekbarController.js';
import { readableEvents } from '../../services/proofEvents.js';
import { runProofVerification } from '../../services/proofVerification.js';
import { UIStateManager } from '../../state/UIStateManager.js';
import { VerifyTabManager } from '../../state/VerifyTabManager.js';
import type { ProofFile } from '../../types.js';
import { TabController, type TabControllerDependencies } from '../controllers/TabController.js';
import { ResultPanel } from '../ResultPanel.js';
import { REQUIRED_FIELDS, validProofWithout } from './submissionExamples.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

/** `packages/` から見たパスで fixture の proof を読む */
const PACKAGES = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
function fixture(path: string): ProofFile {
  return JSON.parse(readFileSync(join(PACKAGES, path), 'utf-8')) as ProofFile;
}

/** イベント 2 件の有効 proof */
const SHORT = fixture('verify-cli/src/__tests__/fixtures/proofs/valid.json');
/** イベント 29 件の凍結 proof */
const LONG = fixture('shared/src/__tests__/fixtures/frozen-proofs/casual-anchored.proof.json');

function eventCountOf(proof: ProofFile): number {
  return (proof.proof as { events: unknown[] }).events.length;
}

/** 1 件の `sequence` を文字列にした proof (#1098 の例)。`verifyEventArrayStructure` が invalid を返し、読める events は 0 件 */
const UNREADABLE = {
  ...SHORT,
  proof: {
    ...SHORT.proof,
    events: (SHORT.proof as unknown as { events: Record<string, unknown>[] }).events.map((e, i) =>
      i === 1 ? { ...e, sequence: String(e.sequence) } : e
    ),
  },
} as unknown as ProofFile;

interface DrawCall {
  chart: ChartPanelName;
  eventCount: number;
  /** 描いた瞬間に、そのチャートのパネルが表示されていたか */
  panelShown: boolean;
  /** 描いた瞬間に、チャートの区画 (`#chart-section`) が表示されていたか (#1098) */
  sectionShown: boolean;
}

let panel: ResultPanel;
let controller: TabController;
let tabManager: VerifyTabManager;
let seekbar: SeekbarController;
let draws: DrawCall[];
let activeTabId: string | null;

function fakeChart(chart: ChartPanelName) {
  return {
    draw: (events: StoredEvent[]) => {
      draws.push({
        chart,
        eventCount: events.length,
        panelShown: document.getElementById(`panel-${chart}`)!.classList.contains('active'),
        sectionShown: chartSection().style.display !== 'none',
      });
    },
    // シークバーが初期化のときに統合グラフのマーカーを外す
    clearMarker: () => {},
    updateMarker: () => {},
  };
}

function chartSection(): HTMLElement {
  return document.getElementById('chart-section')!;
}

function chartStatsAttributes(): Record<string, string | undefined> {
  const { keydownCount, mouseEventCount } = document.getElementById('chart-stats')!.dataset;
  return { keydownCount, mouseEventCount };
}

function sliderRange(): { max: string; value: string } {
  const slider = document.getElementById('seekbar-slider') as HTMLInputElement;
  return { max: slider.max, value: slider.value };
}

/** 検証済みのタブを足して表示する (検証キューの完了と同じく、結果と proof を持ったタブを開く) */
async function showAnswer(id: string, proof: ProofFile): Promise<void> {
  tabManager.addTab({
    id,
    filename: `${id}_proof.json`,
    language: 'c',
    status: 'success',
    progress: 100,
    proofData: proof,
    verificationResult: await runProofVerification(proof, { mode: 'fast' }),
  });
  activeTabId = id;
  controller.showTabContent(id);
}

function clickChartTab(chart: ChartPanelName): void {
  document.getElementById(`tab-${chart}`)!.click();
}

function drawnEvents(): Record<string, string> {
  return Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>('.chart-panel[data-drawn-events]')].map((el) => [
      el.id,
      el.dataset.drawnEvents!,
    ])
  );
}

beforeEach(() => {
  mountVerifyIndexHtml();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  draws = [];
  activeTabId = null;
  panel = new ResultPanel();
  tabManager = new VerifyTabManager();
  const charts = {
    lanes: { ...fakeChart('lanes'), setPosition: () => {}, clear: () => {} },
    integrated: fakeChart('integrated'),
    timeline: fakeChart('timeline'),
    mouse: fakeChart('mouse'),
  };
  // 要素の対応は ChartController.initialize と同じ
  const byId = (id: string) => document.getElementById(id);
  seekbar = new SeekbarController({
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
    contentPreview: document.querySelector<HTMLElement>('#code-preview code'),
  });
  controller = new TabController({
    tabManager,
    uiState: new UIStateManager(),
    resultPanel: panel,
    sidebar: { getSubmissionName: () => null },
    tabBar: { getActiveTabId: () => activeTabId },
    getProcessLanes: () => charts.lanes,
    getIntegratedChart: () => charts.integrated,
    getTimelineChart: () => charts.timeline,
    getMouseChart: () => charts.mouse,
    getSeekbarController: () => seekbar,
  } as unknown as TabControllerDependencies);
  // AppController と同じ配線
  panel.onChartTabShown = (tab) => controller.handleChartTabShown(tab);
  // 初めに選ばれているのは帯の図。グラフの描き方は、統合グラフを選んだところから見る
  clickChartTab('integrated');
});

afterEach(() => {
  panel.stopProgressTimer();
  seekbar.destroy();
  vi.restoreAllMocks();
});

describe('chart panels drawn on demand (#1073 / #1077)', () => {
  it('draws only the selected chart when a result is shown', async () => {
    await showAnswer('a', SHORT);

    expect(draws).toEqual([
      { chart: 'integrated', eventCount: eventCountOf(SHORT), panelShown: true, sectionShown: true },
    ]);
  });

  it('draws a hidden chart only after its panel is shown, with the answer on screen', async () => {
    await showAnswer('a', SHORT);
    await showAnswer('b', LONG);
    draws.length = 0;

    clickChartTab('timeline');

    expect(draws).toEqual([
      { chart: 'timeline', eventCount: eventCountOf(LONG), panelShown: true, sectionShown: true },
    ]);
  });

  it('redraws the selected chart with the next answer and leaves the hidden ones for later', async () => {
    await showAnswer('a', SHORT);
    clickChartTab('mouse');
    draws.length = 0;

    await showAnswer('b', LONG);

    expect(draws).toEqual([{ chart: 'mouse', eventCount: eventCountOf(LONG), panelShown: true, sectionShown: true }]);
    expect(drawnEvents()).toEqual({ 'panel-mouse': String(eventCountOf(LONG)) });
  });

  it('draws nothing while the panel is closed, and the selected chart once with the answer on screen when it is opened', async () => {
    await showAnswer('a', SHORT);
    document.getElementById('result-panel-toggle')!.click();
    draws.length = 0;
    await showAnswer('b', LONG);
    expect(draws).toEqual([]);

    document.getElementById('result-panel-toggle')!.click();

    expect(draws).toEqual([
      { chart: 'integrated', eventCount: eventCountOf(LONG), panelShown: true, sectionShown: true },
    ]);
  });

  it('draws nothing behind another tab of the panel, and the selected chart when its tab is shown again', async () => {
    document.getElementById('panel-tab-evidence')!.click();
    await showAnswer('a', SHORT);
    expect(draws).toEqual([]);

    document.getElementById('panel-tab-process')!.click();

    expect(draws).toEqual([
      { chart: 'integrated', eventCount: eventCountOf(SHORT), panelShown: true, sectionShown: true },
    ]);
  });

  it('does not draw hidden charts with the previous answer after an answer without readable events is shown', async () => {
    await showAnswer('a', SHORT);
    // 対応していない形の proof も結果画面を開く (#995)。events が読めないので描く材料は無い
    await showAnswer('broken', { ...SHORT, proof: { ...SHORT.proof, events: 'not an array' } } as unknown as ProofFile);
    draws.length = 0;

    clickChartTab('timeline');
    clickChartTab('mouse');

    expect(draws).toEqual([]);
    expect(drawnEvents()).toEqual({});
  });
});

describe('chart section for an answer without readable events (#1098)', () => {
  it("hides the chart section and drops the previous answer's chart stats", async () => {
    await showAnswer('a', LONG);
    expect(chartStatsAttributes().keydownCount).toBeDefined();

    await showAnswer('unreadable', UNREADABLE);

    expect(chartSection().style.display).toBe('none');
    expect(chartSection().dataset.state).toBe('no-readable-events');
    expect(chartStatsAttributes()).toEqual({ keydownCount: undefined, mouseEventCount: undefined });
  });

  it("drops the previous answer's seekbar range and position", async () => {
    await showAnswer('a', LONG);
    expect(sliderRange()).toEqual({ max: String(eventCountOf(LONG)), value: String(eventCountOf(LONG)) });

    await showAnswer('unreadable', UNREADABLE);

    expect(sliderRange()).toEqual({ max: '0', value: '0' });
    expect(seekbar.getEvents()).toEqual([]);
  });

  it('shows the chart section before drawing the selected chart when an answer with readable events follows', async () => {
    await showAnswer('a', SHORT);
    clickChartTab('timeline');
    await showAnswer('unreadable', UNREADABLE);
    draws.length = 0;

    await showAnswer('b', LONG);

    expect(draws).toEqual([
      { chart: 'timeline', eventCount: eventCountOf(LONG), panelShown: true, sectionShown: true },
    ]);
    expect(chartSection().style.display).toBe('');
    expect(chartSection().dataset.state).toBeUndefined();
    expect(chartStatsAttributes().keydownCount).toBeDefined();
    expect(sliderRange()).toEqual({ max: String(eventCountOf(LONG)), value: String(eventCountOf(LONG)) });
  });
});

describe('the timeline of the answer on screen (#1442)', () => {
  const timeline = () => document.getElementById('timeline')!;
  const listed = () =>
    [...timeline().querySelectorAll<HTMLElement>('.timeline-item')].map(({ dataset }) => dataset.eventIndex);

  it('lists the key moments of the process summary of the displayed answer, and of no other one', async () => {
    await showAnswer('a', LONG);
    const moments = summarizeProcess(readableEvents(LONG)).moments;
    expect(moments.length).toBeGreaterThan(0);
    expect([...listed()].sort()).toEqual(moments.map(({ fromEventIndex }) => String(fromEventIndex)).sort());

    await showAnswer('b', SHORT);
    expect(listed()).toEqual(summarizeProcess(readableEvents(SHORT)).moments.map((m) => String(m.fromEventIndex)));
  });

  it('is hidden while no result is shown and for an answer without readable events', async () => {
    expect(timeline().hidden).toBe(true);
    await showAnswer('a', LONG);
    expect(timeline().hidden).toBe(false);

    panel.startProgress('next_proof.json');
    expect(timeline().hidden).toBe(true);
    expect(listed()).toEqual([]);

    await showAnswer('b', LONG);
    await showAnswer('unreadable', UNREADABLE);
    expect(timeline().hidden).toBe(true);
    expect(listed()).toEqual([]);
  });
});

describe('the playback of the answer on screen (#812)', () => {
  /** 最後の位置だけが記録と違う答案 (提出された本文が書き換えられている) */
  const REWRITTEN = { ...SHORT, content: 'rewritten' } as ProofFile;
  const previewText = () => document.querySelector('#code-preview code')!.textContent;

  it('comes from the answer being drawn, also before the tab bar has an active tab', async () => {
    tabManager.addTab({
      id: 'first',
      filename: 'first_proof.json',
      language: 'c',
      status: 'success',
      progress: 100,
      proofData: REWRITTEN,
      verificationResult: await runProofVerification(REWRITTEN, { mode: 'fast' }),
    });
    // 最初の答案は、タブバーの active が決まる前に描かれる
    expect(activeTabId).toBeNull();
    controller.showTabContent('first');

    expect(sliderRange()).toEqual({ max: String(eventCountOf(SHORT)), value: String(eventCountOf(SHORT)) });
    expect(previewText()).toBe('1rewritten');
    seekbar.seekTo(eventCountOf(SHORT) - 1);
    expect(previewText()).not.toContain('rewritten');
  });

  it('is shown for an answer with an edit that cannot be applied', async () => {
    const events = SHORT.proof.events.map((event) =>
      event.type === 'contentChange' ? { ...event, rangeOffset: 1_000 } : event
    );
    const proof = { ...SHORT, proof: { ...SHORT.proof, events } } as ProofFile;
    await showAnswer('broken', proof);

    expect(sliderRange()).toEqual({ max: String(eventCountOf(SHORT)), value: String(eventCountOf(SHORT)) });
    expect(seekbar.getContentAtIndex(1)).toBe('');
  });
});

describe('an answer without a field its version requires (#1312)', () => {
  it.each(REQUIRED_FIELDS)(
    'shows why an answer without %s was not checked, and its charts and playback when its events can be read',
    async (field) => {
      const events = field === 'events' ? 0 : eventCountOf(SHORT);
      await showAnswer('a', LONG);

      await showAnswer('incomplete', JSON.parse(validProofWithout('incomplete', field)) as ProofFile);
      for (const chart of ['timeline', 'mouse', 'integrated'] as const) clickChartTab(chart);
      for (let index = 1; index <= events; index++) seekbar.seekTo(index);

      const issues = [...document.querySelectorAll<HTMLElement>('#trust-issues-list .trust-issue-item')];
      expect(issues.map(({ dataset }) => dataset.component)).toEqual([field === 'version' ? 'version' : 'metadata']);
      expect(sliderRange()).toEqual({ max: String(events), value: String(events) });
      // 行番号と本文。本文の欄が無くても、イベントから組み立てたものが出る
      expect(document.querySelector('#code-preview code')!.textContent).toBe('1ok');
      expect(new Set(Object.values(drawnEvents()))).toEqual(new Set(events > 0 ? [String(events)] : []));
    }
  );

  it('shows the text rebuilt from the events of an answer whose content is not text', async () => {
    await showAnswer('incomplete', { ...SHORT, content: 5 } as unknown as ProofFile);

    expect(document.querySelector<HTMLElement>('#trust-issues-list .trust-issue-item')!.dataset.component).toBe(
      'metadata'
    );
    expect(document.querySelector('#code-preview code')!.textContent).toBe('1ok');
  });
});
