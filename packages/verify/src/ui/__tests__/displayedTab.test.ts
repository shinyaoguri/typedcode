// @vitest-environment happy-dom
/**
 * 結果パネルを描き直すかの判断 (#1345)。見るのは「選ばれているタブ」ではなく「最後に描いたタブと、そのときの状態」。
 *
 * 余計に描き直すとちらつき、開いたカードや再生の位置が戻る。描き直しを落とすと、前の表示が残る。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runProofVerification } from '../../services/proofVerification.js';
import { UIStateManager } from '../../state/UIStateManager.js';
import { VerifyTabManager } from '../../state/VerifyTabManager.js';
import type { ProofFile } from '../../types.js';
import { TabController, type TabControllerDependencies } from '../controllers/TabController.js';
import { ResultPanel } from '../ResultPanel.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const PROOF_PATH = '../../../../verify-cli/src/__tests__/fixtures/proofs/valid.json';
const PROOF = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), PROOF_PATH), 'utf-8')) as ProofFile;

let panel: ResultPanel;
let tabManager: VerifyTabManager;
let controller: TabController;
/** 結果パネルを描いた順の記録 */
let drawn: string[];

beforeEach(() => {
  mountVerifyIndexHtml();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  panel = new ResultPanel();
  tabManager = new VerifyTabManager();
  drawn = [];
  for (const method of ['startProgress', 'showCancelled', 'render', 'renderPlaintext'] as const) {
    const original = panel[method].bind(panel) as (arg: never) => void;
    vi.spyOn(panel, method).mockImplementation((arg: unknown) => {
      drawn.push(method);
      original(arg as never);
    });
  }
  controller = new TabController({
    tabManager,
    uiState: new UIStateManager(),
    resultPanel: panel,
    welcomePanel: { show: () => {}, hide: () => {} },
    sidebar: { setActiveFile: () => {}, getSubmissionName: () => null },
    tabBar: { getActiveTabId: () => null, removeTab: () => {} },
    getTimelineChart: () => null,
    getMouseChart: () => null,
  } as unknown as TabControllerDependencies);
});

afterEach(() => {
  panel.stopProgressTimer();
  vi.restoreAllMocks();
});

function addProofTab(id: string): void {
  tabManager.addTab({
    id,
    filename: `${id}_proof.json`,
    language: 'c',
    status: 'verifying',
    progress: 0,
    proofData: PROOF,
    verificationResult: null,
  });
}

async function finishVerification(id: string): Promise<void> {
  tabManager.updateTab(id, {
    status: 'success',
    verificationResult: await runProofVerification(PROOF, { mode: 'fast' }),
  });
}

describe('redrawing the result panel for the tab that is already drawn', () => {
  it('draws the verdict when the status of the same tab changes from verifying to verified', async () => {
    addProofTab('a');
    controller.showTabContent('a');
    expect(drawn).toEqual(['startProgress']);

    await finishVerification('a');
    controller.showTabContent('a');

    expect(drawn).toEqual(['startProgress', 'render']);
    expect(document.getElementById('result-status-icon')!.dataset.level).toBeDefined();
  });

  it('does not draw again while the status of the same tab stays the same', async () => {
    addProofTab('a');
    controller.showTabContent('a');
    controller.showTabContent('a');
    expect(drawn).toEqual(['startProgress']);

    await finishVerification('a');
    controller.showTabContent('a');
    controller.showTabContent('a');
    expect(drawn).toEqual(['startProgress', 'render']);
  });

  it('draws a verified tab again on a forced refresh but never restarts the progress of a verifying one', async () => {
    addProofTab('a');
    controller.showTabContent('a');
    controller.showTabContent('a', true);
    expect(drawn).toEqual(['startProgress']);

    await finishVerification('a');
    controller.showTabContent('a');
    controller.showTabContent('a', true);
    expect(drawn).toEqual(['startProgress', 'render', 'render']);
  });

  it('applies new progress to a verifying tab without restarting it', () => {
    addProofTab('a');
    controller.showTabContent('a');

    tabManager.updateTab('a', { progress: 40, progressDetails: { phase: 'chain', current: 2, total: 5 } });
    controller.showTabContent('a');

    expect(drawn).toEqual(['startProgress']);
    expect(document.getElementById('vp-overall-percent')!.textContent).toBe('40%');
  });

  it('draws again when the same tab is reopened after it was closed', () => {
    addProofTab('a');
    controller.showTabContent('a');

    controller.handleTabClose('a');
    controller.showTabContent('a');

    expect(drawn).toEqual(['startProgress', 'startProgress']);
  });

  it('draws each tab when switching back and forth between tabs with the same status', () => {
    addProofTab('a');
    addProofTab('b');

    for (const id of ['a', 'b', 'a']) controller.showTabContent(id);

    expect(drawn).toEqual(['startProgress', 'startProgress', 'startProgress']);
    expect(document.getElementById('vp-filename')!.textContent).toBe('a_proof.json');
  });
});
