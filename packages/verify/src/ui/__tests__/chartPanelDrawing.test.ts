// @vitest-environment happy-dom
/**
 * 結果パネルのチャートは、選択中のパネルだけを描き、非表示のパネルはタブを表示したときに描く (#1073 / #1077)。
 *
 * 非表示のパネルは `display: none` で寸法が 0×0 なので、そこで描くと描画バッファが 0×0 のまま残る (#1073)。
 * 見ていないパネルの集計と描画は結果の表示を遅らせる (#1077)。TabController (答案の表示) と ResultPanel
 * (タブの選択) を AppController と同じ配線でつなぎ、どのチャートを、どの答案で、いつ描いたかを見る。
 * 描画バッファの寸法そのものはレイアウトの無い happy-dom では測れないので E2E (`verify-web-charts.spec.ts`) が見る。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { StoredEvent } from '@typedcode/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChartPanelName } from '../../charts/DeferredChartPanels.js';
import { runProofVerification } from '../../services/proofVerification.js';
import { UIStateManager } from '../../state/UIStateManager.js';
import { VerifyTabManager } from '../../state/VerifyTabManager.js';
import type { ProofFile } from '../../types.js';
import { TabController, type TabControllerDependencies } from '../controllers/TabController.js';
import { ResultPanel } from '../ResultPanel.js';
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

interface DrawCall {
  chart: ChartPanelName;
  eventCount: number;
  /** 描いた瞬間に、そのチャートのパネルが表示されていたか */
  panelShown: boolean;
}

let panel: ResultPanel;
let controller: TabController;
let tabManager: VerifyTabManager;
let draws: DrawCall[];

function fakeChart(chart: ChartPanelName) {
  return {
    draw: (events: StoredEvent[]) => {
      draws.push({
        chart,
        eventCount: events.length,
        panelShown: document.getElementById(`panel-${chart}`)!.classList.contains('active'),
      });
    },
  };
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
  panel = new ResultPanel();
  tabManager = new VerifyTabManager();
  const charts = {
    integrated: fakeChart('integrated'),
    timeline: fakeChart('timeline'),
    mouse: fakeChart('mouse'),
  };
  controller = new TabController({
    tabManager,
    uiState: new UIStateManager(),
    resultPanel: panel,
    getIntegratedChart: () => charts.integrated,
    getTimelineChart: () => charts.timeline,
    getMouseChart: () => charts.mouse,
  } as unknown as TabControllerDependencies);
  // AppController と同じ配線
  panel.onChartTabShown = (tab) => controller.handleChartTabShown(tab);
});

afterEach(() => {
  panel.stopProgressTimer();
  vi.restoreAllMocks();
});

describe('chart panels drawn on demand (#1073 / #1077)', () => {
  it('draws only the selected chart when a result is shown', async () => {
    await showAnswer('a', SHORT);

    expect(draws).toEqual([{ chart: 'integrated', eventCount: eventCountOf(SHORT), panelShown: true }]);
  });

  it('draws a hidden chart only after its panel is shown, with the answer on screen', async () => {
    await showAnswer('a', SHORT);
    await showAnswer('b', LONG);
    draws.length = 0;

    clickChartTab('timeline');

    expect(draws).toEqual([{ chart: 'timeline', eventCount: eventCountOf(LONG), panelShown: true }]);
  });

  it('redraws the selected chart with the next answer and leaves the hidden ones for later', async () => {
    await showAnswer('a', SHORT);
    clickChartTab('mouse');
    draws.length = 0;

    await showAnswer('b', LONG);

    expect(draws).toEqual([{ chart: 'mouse', eventCount: eventCountOf(LONG), panelShown: true }]);
    expect(drawnEvents()).toEqual({ 'panel-mouse': String(eventCountOf(LONG)) });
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
