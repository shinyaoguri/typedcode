/**
 * 結果パネルのチャート (統合グラフ / タイムライン / マウス軌跡) を、表示しているパネルだけ描く (#1073 / #1077)。
 *
 * 非選択のパネルは `display: none` で寸法が 0×0 なので、そこで canvas を初期化すると描画バッファが 0×0 になり、
 * タブを選んでも何も出なかった (#1073)。また長い答案では、見ていないパネルの集計と描画が結果の表示を遅らせていた
 * (#1077)。ここでは表示中の答案のデータと「そのデータで描いたパネル」を持ち、
 *
 * - データを差し替えたとき (答案の切り替え・同じタブへの再取り込み) は、選択中のパネルだけを描く
 * - 非表示のパネルは、タブが表示されたとき (寸法が決まった後) に、その時点のデータで描く
 * - 同じデータで同じパネルを二度描かない
 *
 * 描いたかどうかは `view.setChartPanelDrawn` で状態契約 (`.chart-panel[data-drawn-events]`) に出す。
 */

import type { StoredEvent } from '@typedcode/shared';
import type { VerifyScreenshot } from '../types.js';

/** 結果パネルのチャートのパネル (`#panel-<name>` / `#tab-<name>`) */
export type ChartPanelName = 'integrated' | 'timeline' | 'mouse';

export const CHART_PANEL_NAMES: readonly ChartPanelName[] = ['integrated', 'timeline', 'mouse'];

/** チャートを描く材料 (表示中の答案のもの) */
export interface ChartPanelData {
  events: StoredEvent[];
  screenshots: VerifyScreenshot[];
  startTimestamp?: number;
}

/** パネルごとの描画。チャートが無いパネルは描かない */
export type ChartPanelDrawers = Record<ChartPanelName, (data: ChartPanelData) => void>;

/** パネルの選択状態を持ち、描いたかどうかを状態契約に出す側 (ResultPanel) */
export interface ChartPanelView {
  getActiveChartTab(): ChartPanelName;
  /** `eventCount` = 描いた答案のイベント数。null = 表示中の答案ではまだ描いていない */
  setChartPanelDrawn(panel: ChartPanelName, eventCount: number | null): void;
}

export class DeferredChartPanels {
  private data: ChartPanelData | null = null;
  private readonly drawn = new Set<ChartPanelName>();

  constructor(
    private readonly drawers: ChartPanelDrawers,
    private readonly view: ChartPanelView
  ) {}

  /**
   * 表示中の答案のデータに差し替える。前のデータで描いた印を捨て、選択中のパネルだけを今描く。
   * null (描く材料の無い答案) なら、どのパネルも描かない。
   */
  setData(data: ChartPanelData | null): void {
    this.data = data;
    this.drawn.clear();
    for (const panel of CHART_PANEL_NAMES) this.view.setChartPanelDrawn(panel, null);
    this.drawIfPending(this.view.getActiveChartTab());
  }

  /** パネルが表示された (クラスを切り替えて寸法が決まった後) ときに呼ぶ。表示中の答案でまだ描いていなければ描く */
  panelShown(panel: ChartPanelName): void {
    this.drawIfPending(panel);
  }

  private drawIfPending(panel: ChartPanelName): void {
    const data = this.data;
    if (!data || this.drawn.has(panel)) return;
    this.drawn.add(panel);
    this.drawers[panel](data);
    this.view.setChartPanelDrawn(panel, data.events.length);
  }
}
