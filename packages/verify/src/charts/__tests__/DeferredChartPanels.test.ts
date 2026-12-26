/**
 * チャートのパネルを、表示しているものだけ描く (#1073 / #1077)。
 *
 * 非表示のパネルは寸法が 0×0 なので、そこで描くと描画バッファが 0×0 のまま残る (#1073)。見ていない
 * パネルの集計と描画は結果の表示を遅らせる (#1077)。データを差し替えたときは選択中のパネルだけを描き、
 * 非表示のパネルは表示したときに、その時点の答案で 1 回だけ描くことを固定する。下のパネルを閉じている間は、どの
 * グラフも描かない (#1442)。
 */

import type { StoredEvent } from '@typedcode/shared';
import { describe, expect, it } from 'vitest';
import {
  CHART_PANEL_NAMES,
  DeferredChartPanels,
  type ChartPanelData,
  type ChartPanelDrawers,
  type ChartPanelName,
  type ChartPanelView,
} from '../DeferredChartPanels.js';

/** 選択中のタブと、状態契約に出した値を持つだけの表示側 */
class FakeView implements ChartPanelView {
  active: ChartPanelName | null = 'integrated';
  readonly drawnEvents = new Map<ChartPanelName, number>();

  getActiveChartTab(): ChartPanelName | null {
    return this.active;
  }

  setChartPanelDrawn(panel: ChartPanelName, eventCount: number | null): void {
    if (eventCount === null) this.drawnEvents.delete(panel);
    else this.drawnEvents.set(panel, eventCount);
  }
}

function answer(eventCount: number): ChartPanelData {
  const events = Array.from({ length: eventCount }, (_, i) => ({ sequence: i, timestamp: i }) as StoredEvent);
  return { events, screenshots: [], startTimestamp: 1_700_000_000_000, evaluated: true };
}

function setup(active: ChartPanelName | null = 'integrated') {
  const view = new FakeView();
  view.active = active;
  const calls: { panel: ChartPanelName; data: ChartPanelData }[] = [];
  const drawer =
    (panel: ChartPanelName) =>
    (data: ChartPanelData): void => {
      calls.push({ panel, data });
    };
  const drawers: ChartPanelDrawers = {
    lanes: drawer('lanes'),
    integrated: drawer('integrated'),
    timeline: drawer('timeline'),
    mouse: drawer('mouse'),
  };
  const panels = new DeferredChartPanels(drawers, view);
  /** タブを選んだときと同じ順: 表示を切り替えてから知らせる */
  const show = (panel: ChartPanelName): void => {
    view.active = panel;
    panels.panelShown(panel);
  };
  return { view, calls, panels, show };
}

describe('DeferredChartPanels', () => {
  it('draws only the selected panel when an answer is shown', () => {
    const { calls, panels } = setup('timeline');
    const data = answer(3);

    panels.setData(data);

    expect(calls).toEqual([{ panel: 'timeline', data }]);
  });

  it('draws a hidden panel with the current answer when its tab is first shown', () => {
    const { calls, panels, show } = setup('integrated');
    const first = answer(3);
    const second = answer(5);
    panels.setData(first);
    panels.setData(second);
    calls.length = 0;

    show('mouse');

    expect(calls).toEqual([{ panel: 'mouse', data: second }]);
  });

  it('does not draw a panel twice for the same answer', () => {
    const { calls, panels, show } = setup('integrated');
    panels.setData(answer(3));

    show('timeline');
    show('integrated');
    show('timeline');

    expect(calls.map((c) => c.panel)).toEqual(['integrated', 'timeline']);
  });

  it('redraws a panel drawn for the previous answer once it is shown with the new one', () => {
    const { calls, panels, show } = setup('integrated');
    panels.setData(answer(3));
    show('timeline');
    show('integrated');
    const next = answer(7);
    panels.setData(next);
    calls.length = 0;

    show('timeline');

    expect(calls).toEqual([{ panel: 'timeline', data: next }]);
  });

  it('draws nothing after the answer is cleared, even when a tab is shown', () => {
    const { calls, panels, show } = setup('integrated');
    panels.setData(answer(3));
    panels.setData(null);
    calls.length = 0;

    for (const panel of CHART_PANEL_NAMES) show(panel);

    expect(calls).toEqual([]);
  });

  it('reports the event count only on panels drawn for the current answer', () => {
    const { view, panels, show } = setup('integrated');
    panels.setData(answer(3));
    show('timeline');
    panels.setData(answer(7));

    expect(Object.fromEntries(view.drawnEvents)).toEqual({ timeline: 7 });
    show('mouse');
    expect(Object.fromEntries(view.drawnEvents)).toEqual({ timeline: 7, mouse: 7 });
    panels.setData(null);
    expect(view.drawnEvents.size).toBe(0);
  });

  it('draws nothing while no panel is visible, and the shown panel once afterwards', () => {
    const { calls, panels, show } = setup(null);
    const data = answer(3);

    panels.setData(data);
    expect(calls).toEqual([]);

    show('lanes');
    expect(calls).toEqual([{ panel: 'lanes', data }]);
  });

  it('redraws the charts of a fixed size after a resize, the visible one at once and the hidden one when shown', () => {
    const { calls, view, panels, show } = setup('timeline');
    panels.setData(answer(3));
    show('mouse');
    calls.length = 0;

    panels.resized();
    expect(calls.map((c) => c.panel)).toEqual(['mouse']);
    expect(view.drawnEvents.has('timeline')).toBe(false);

    show('timeline');
    expect(calls.map((c) => c.panel)).toEqual(['mouse', 'timeline']);
  });

  it('leaves the charts that follow the width themselves alone on a resize', () => {
    const { calls, panels, show } = setup('lanes');
    panels.setData(answer(3));
    show('integrated');
    calls.length = 0;

    panels.resized();

    expect(calls).toEqual([]);
  });
});
