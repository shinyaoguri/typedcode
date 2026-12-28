// @vitest-environment happy-dom
/**
 * サイドバー (`.file-item`) とタブ (`.tab`) の状態契約 (verify/AGENTS.md「状態契約 (data-* 属性)」)。
 *
 * status の出所は VerificationController の 1 か所 (tabManager.updateTab と同じ値を Sidebar /
 * TabBar に流す) で、Sidebar / TabBar は受け取った値をそのまま data-status に出すだけ。
 * ここでは実物の Sidebar / TabBar / VerifyTabManager を VerificationController につないで、
 * 3 者が同じ status を持つことを固定する (緑のサイドバーと赤いタブ、のような食い違いを防ぐ)。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Sidebar, type FileStatus } from '../Sidebar.js';
import { TabBar } from '../TabBar.js';
import { VerifyTabManager } from '../../state/VerifyTabManager.js';
import { VerificationController } from '../controllers/VerificationController.js';
import type { VerificationControllerDependencies } from '../controllers/VerificationController.js';
import type { VerificationResultData } from '../../types.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

const ID = 'file-1';
const FILENAME = 'main.c_proof.json';

function fileItem(id = ID): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#file-list .file-item[data-id="${id}"]`);
}

function tab(id = ID): HTMLElement | null {
  return document.querySelector<HTMLElement>(`#tabbar .editor-tab[data-id="${id}"]`);
}

beforeEach(() => {
  mountVerifyIndexHtml();
});

describe('Sidebar file item state contract', () => {
  it.each<FileStatus>(['pending', 'verifying', 'success', 'noted', 'warning', 'error', 'cancelled'])(
    'exposes status %s and the filename as data attributes',
    (status) => {
      const sidebar = new Sidebar({ onFileSelect: () => {}, onAddFile: () => {} });
      sidebar.addFile({ id: ID, filename: FILENAME, status });

      expect(fileItem()?.dataset.status).toBe(status);
      expect(fileItem()?.dataset.filename).toBe(FILENAME);
    }
  );

  it('follows a status change', () => {
    const sidebar = new Sidebar({ onFileSelect: () => {}, onAddFile: () => {} });
    sidebar.addFile({ id: ID, filename: FILENAME, status: 'pending' });

    sidebar.updateFileStatus(ID, 'warning');

    expect(fileItem()?.dataset.status).toBe('warning');
  });

  const mark = () => fileItem()!.querySelector('.file-item-status')!;

  it.each([
    ['a text file', { isProof: false }],
    ['an image', { isProof: false, isImage: true }],
  ])('puts no mark on %s that was only loaded, because nothing about it was verified', (_label, kind) => {
    const sidebar = new Sidebar({ onFileSelect: () => {}, onAddFile: () => {} });
    sidebar.addFile({ id: ID, filename: 'README.md', status: 'success', ...kind });

    expect(fileItem()?.dataset.status).toBe('success');
    expect(mark().innerHTML).toBe('');
    expect(mark().classList.contains('success')).toBe(false);
  });

  it('marks a text file again once it stops matching the record', () => {
    const sidebar = new Sidebar({ onFileSelect: () => {}, onAddFile: () => {} });
    sidebar.addFile({ id: ID, filename: 'main.c', status: 'success', isProof: false });

    sidebar.updateFileStatus(ID, 'warning');

    expect(mark().classList.contains('warning')).toBe(true);
    expect(mark().querySelector('i')).not.toBeNull();
  });

  it('keeps the mark of a verified proof', () => {
    const sidebar = new Sidebar({ onFileSelect: () => {}, onAddFile: () => {} });
    sidebar.addFile({ id: ID, filename: FILENAME, status: 'success' });

    expect(mark().classList.contains('success')).toBe(true);
    expect(mark().querySelector('i')).not.toBeNull();
  });
});

describe('TabBar tab state contract', () => {
  it.each<FileStatus>(['pending', 'verifying', 'success', 'noted', 'warning', 'error', 'cancelled'])(
    'exposes status %s and the filename as data attributes',
    (status) => {
      const tabBar = new TabBar({ onTabSelect: () => {}, onTabClose: () => {} });
      tabBar.addTab({ id: ID, filename: FILENAME, status });

      expect(tab()?.dataset.status).toBe(status);
      expect(tab()?.dataset.filename).toBe(FILENAME);
    }
  );

  it('follows a status change', () => {
    const tabBar = new TabBar({ onTabSelect: () => {}, onTabClose: () => {} });
    tabBar.addTab({ id: ID, filename: FILENAME, status: 'verifying' });

    tabBar.updateTabStatus(ID, 'error');

    expect(tab()?.dataset.status).toBe('error');
  });

  it.each([
    [false, false],
    [true, true],
  ])('shows the success dot of a tab only when it holds a proof (isProof=%s)', (isProof, marked) => {
    const tabBar = new TabBar({ onTabSelect: () => {}, onTabClose: () => {} });
    tabBar.addTab({ id: ID, filename: FILENAME, status: 'success', isProof });

    expect(tab()?.dataset.status).toBe('success');
    expect(tab()!.querySelector('.tab-status')!.classList.contains('success')).toBe(marked);
  });
});

/** 実物の Sidebar / TabBar / VerifyTabManager に、表示以外の依存をスタブでつないだ controller。 */
function wire(): { controller: VerificationController; tabManager: VerifyTabManager } {
  const tabManager = new VerifyTabManager();
  const sidebar = new Sidebar({ onFileSelect: () => {}, onAddFile: () => {} });
  const tabBar = new TabBar({ onTabSelect: () => {}, onTabClose: () => {} });

  tabManager.addTab({
    id: ID,
    filename: FILENAME,
    language: 'c',
    status: 'pending',
    progress: 0,
    proofData: null,
    verificationResult: null,
  });
  sidebar.addFile({ id: ID, filename: FILENAME, status: 'pending' });
  tabBar.addTab({ id: ID, filename: FILENAME, status: 'pending' });
  tabBar.setActiveTab(ID);

  const deps = {
    tabManager,
    sidebar,
    tabBar,
    uiState: { incrementCompleted: vi.fn(), incrementTotal: vi.fn() },
    statusBar: { setError: vi.fn() },
    resultPanel: { finishProgress: vi.fn(), errorProgress: vi.fn() },
    tabController: { showTabContent: vi.fn(), openTabForFile: vi.fn(), updateVerificationProgressUI: vi.fn() },
  } as unknown as VerificationControllerDependencies;
  return { controller: new VerificationController(deps), tabManager };
}

/** 署名 cp で密にアンカーされ、root もアンカー済みの健全な結果。 */
function healthyResult(overrides: Partial<VerificationResultData> = {}): VerificationResultData {
  return {
    valid: true,
    support: { status: 'supported', spec: 'legacy-typing-proof@1.2.0', declared: { version: '1.2.0' } },
    metadataValid: true,
    chainValid: true,
    isPureTyping: true,
    rootAnchored: true,
    signedCheckpointAnchored: true,
    signedCheckpointValid: true,
    ...overrides,
  };
}

describe('VerificationController as the single source of file status', () => {
  const cases: Array<[FileStatus, Partial<VerificationResultData>]> = [
    ['success', {}],
    ['noted', { poswMode: 'skipped' }],
    ['noted', { isPureTyping: false }],
    ['warning', { signedCheckpointAnchored: false }],
    ['error', { valid: false, chainValid: false }],
    // #995: 対応していない版は、新しい版も古い版も error (TrustCalculator と同じ軸)
    [
      'error',
      {
        valid: false,
        support: { status: 'unsupported', declared: { version: '2.0.0' }, code: 'version-not-registered' },
      },
    ],
  ];

  it.each(cases)(
    'puts the same %s status on the tab state, the file item and the tab when verification completes',
    (expected, overrides) => {
      const { controller, tabManager } = wire();

      controller.handleComplete(ID, healthyResult(overrides));

      expect(tabManager.getTab(ID)?.status).toBe(expected);
      expect(fileItem()?.dataset.status).toBe(expected);
      expect(tab()?.dataset.status).toBe(expected);
    }
  );

  it('marks the file item and the tab as verifying while progress arrives', () => {
    const { controller } = wire();

    controller.handleProgress(ID, 40);

    expect(fileItem()?.dataset.status).toBe('verifying');
    expect(tab()?.dataset.status).toBe('verifying');
  });

  it('keeps a noted tab noted when a late progress message arrives', () => {
    const { controller } = wire();
    controller.handleComplete(ID, healthyResult({ isPureTyping: false }));

    controller.handleProgress(ID, 60);

    expect(fileItem()?.dataset.status).toBe('noted');
  });

  it('puts the same cancelled status on the tab state, the file item and the tab when verification is cancelled', () => {
    const { controller, tabManager } = wire();
    controller.handleProgress(ID, 40);

    controller.handleCancelled(ID);

    expect(tabManager.getTab(ID)?.status).toBe('cancelled');
    expect(fileItem()?.dataset.status).toBe('cancelled');
    expect(tab()?.dataset.status).toBe('cancelled');
  });

  it('keeps a cancelled tab cancelled when a late progress message arrives', () => {
    const { controller, tabManager } = wire();
    controller.handleCancelled(ID);

    controller.handleProgress(ID, 60);

    expect(tabManager.getTab(ID)?.status).toBe('cancelled');
    expect(fileItem()?.dataset.status).toBe('cancelled');
    expect(tab()?.dataset.status).toBe('cancelled');
  });

  it('puts the same pending status on the tab state, the file item and the tab when a cancelled tab is requeued', () => {
    const { controller, tabManager } = wire();
    controller.handleCancelled(ID);

    controller.markRequeued(ID);

    expect(tabManager.getTab(ID)?.status).toBe('pending');
    expect(fileItem()?.dataset.status).toBe('pending');
    expect(tab()?.dataset.status).toBe('pending');
  });

  it('marks the file item and the tab as error when the worker reports an error', () => {
    const { controller, tabManager } = wire();

    controller.handleError(ID, 'boom');

    expect(tabManager.getTab(ID)?.status).toBe('error');
    expect(fileItem()?.dataset.status).toBe('error');
    expect(tab()?.dataset.status).toBe('error');
  });
});
