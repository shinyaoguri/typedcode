// @vitest-environment happy-dom
/**
 * 提出物の一覧のタブ (#1443): いつ出すか・どの行を書き換えるか・キーボードでの操作。
 *
 * タブの列・サイドバー・状態の管理・結果パネルは実物を AppController と同じ形で結線し、検証の結果だけを `updateTab` で入れる。
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { UIStateManager } from '../../state/UIStateManager.js';
import { VerifyTabManager } from '../../state/VerifyTabManager.js';
import type { ProofFile, VerificationStatus } from '../../types.js';
import { SubmissionListController } from '../controllers/SubmissionListController.js';
import { TabController } from '../controllers/TabController.js';
import { ResultPanel } from '../ResultPanel.js';
import { Sidebar } from '../Sidebar.js';
import { SubmissionListView } from '../SubmissionListView.js';
import { SUBMISSION_LIST_TAB, TabBar } from '../TabBar.js';
import { WelcomePanel } from '../WelcomePanel.js';
import { mountVerifyIndexHtml } from './verifyDom.js';

let tabBar: TabBar;
let tabManager: VerifyTabManager;
let sidebar: Sidebar;
let tabs: TabController;
let list: SubmissionListController;

beforeEach(() => {
  document.documentElement.lang = 'en';
  mountVerifyIndexHtml();
  tabManager = new VerifyTabManager();
  tabBar = new TabBar({
    onTabSelect: (id) => tabs.handleTabSelect(id),
    onTabClose: (id) => tabs.handleTabClose(id),
  });
  sidebar = new Sidebar({ onFileSelect: () => {}, onAddFile: () => {}, onEntriesChange: () => list.sync() });
  const view = new SubmissionListView((id) => list.openFile(id));
  tabs = new TabController({
    tabManager,
    uiState: new UIStateManager(),
    tabBar,
    sidebar,
    resultPanel: new ResultPanel(),
    welcomePanel: new WelcomePanel({ onFilesSelected: () => {}, onBrowse: () => {} }),
    submissionList: view,
    verificationQueue: { remove: () => {} },
    getTimelineChart: () => null,
    getMouseChart: () => null,
  });
  list = new SubmissionListController({ sidebar, tabManager, tabBar, tabController: tabs, view });
  tabManager.setOnChange((tab) => tabs.showTabContent(tab.id));
  tabManager.setOnUpdate((tab) => list.tabUpdated(tab));
});

/** 本文が `content` の、検証を待っている proof を足す */
function addProof(id: string, content = '', folderId?: string): void {
  tabManager.addTab({
    id,
    filename: `${id}_proof.json`,
    language: 'c',
    status: 'pending',
    progress: 0,
    proofData: { content, language: 'c', proof: { events: [] } } as unknown as ProofFile,
    verificationResult: null,
  });
  sidebar.addFile({ id, filename: `${id}_proof.json`, status: 'pending', isProof: true, folderId });
}

/** 1 回の投入で足す */
function addAll(...ids: string[]): void {
  sidebar.batch(() => {
    for (const id of ids) addProof(id, 'x'.repeat(id.length));
  });
}

const finish = (id: string, status: VerificationStatus = 'cancelled'): void => tabManager.updateTab(id, { status });
const rows = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('#submission-rows .submission-row')];
const shownNames = (): string[] =>
  rows()
    .filter((row) => !row.hidden)
    .map((row) => row.dataset.submission!);
const listShown = (): boolean => !document.getElementById('submission-list')!.hidden;
const focused = (): string => document.activeElement?.textContent ?? '';
const press = (key: string): void => {
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
};
/** 選ばれているタブと、サイドバー・VerifyTabManager のファイル */
const actives = () => [tabBar.getActiveTabId(), sidebar.getActiveFileId(), tabManager.getActiveTab()?.id ?? null];

describe('when the list of submissions is shown', () => {
  it('shows the list instead of a file when the first import has two submissions', () => {
    addAll('a', 'b');

    expect(actives()).toEqual([SUBMISSION_LIST_TAB, null, null]);
    expect(listShown()).toBe(true);
    expect(document.getElementById('result-container')!.style.display).toBe('none');
    expect(shownNames()).toEqual(['a_proof.json', 'b_proof.json']);
  });

  it('opens the first checked proof when there is only one submission', () => {
    const end = sidebar.beginBatch();
    addProof('a');
    list.firstResult('a');
    expect(actives()[0]).toBeNull();
    end();

    expect(actives()).toEqual(['a', 'a', 'a']);
    expect(tabBar.hasTab(SUBMISSION_LIST_TAB)).toBe(false);
  });

  it('only adds the tab when a file is already open', () => {
    addAll('a');
    tabs.openTabForFile('a');
    addAll('b');

    expect(actives()).toEqual(['a', 'a', 'a']);
    expect(document.querySelector<HTMLElement>('#tabbar .editor-tab')!.dataset.id).toBe(SUBMISSION_LIST_TAB);
  });

  it('does not bring a closed list back when another submission is added to an open file, but the button does', () => {
    addAll('a', 'b');
    tabs.openTabForFile('a');
    tabs.handleTabClose(SUBMISSION_LIST_TAB);
    addAll('c');
    expect(tabBar.hasTab(SUBMISSION_LIST_TAB)).toBe(false);

    document.getElementById('submission-list-btn')!.click();
    expect(actives()).toEqual([SUBMISSION_LIST_TAB, null, null]);
    expect(shownNames()).toHaveLength(3);
  });

  it('stays on the screen when more submissions are added while it is shown', () => {
    addAll('a', 'b');
    addProof('c');

    expect(actives()).toEqual([SUBMISSION_LIST_TAB, null, null]);
    expect(shownNames()).toHaveLength(3);
  });

  it('removes the tab and the button when one submission is left', () => {
    addAll('a', 'b');
    tabs.removeFile('a');

    expect(tabBar.hasTab(SUBMISSION_LIST_TAB)).toBe(false);
    expect(document.getElementById('submission-list-btn')!.hidden).toBe(true);
    expect(listShown()).toBe(false);
    expect(document.getElementById('welcome-panel')!.style.display).not.toBe('none');
  });

  it('goes to another open file when a file is closed, and back to the list after the last one', () => {
    addAll('a', 'b');
    list.openFile('a');
    list.openFile('b');
    tabs.handleTabClose('b');
    expect(actives()).toEqual(['a', 'a', 'a']);
    expect(listShown()).toBe(false);
    tabs.handleTabClose('a');

    expect(actives()).toEqual([SUBMISSION_LIST_TAB, null, null]);
    expect(listShown()).toBe(true);
  });
});

describe('redrawing the list of submissions', () => {
  it('draws nothing during an import, and all rows at its end', () => {
    const end = sidebar.beginBatch();
    addProof('a');
    addProof('b');
    finish('a');
    expect(rows()).toHaveLength(0);
    end();

    expect(rows().map((row) => row.dataset.status)).toEqual(['cancelled', 'pending']);
  });

  it('rewrites only the row of the proof that was checked', () => {
    addAll('a', 'b', 'c');
    const before = rows().map((row) => [row, row.querySelector('.submission-mark')] as const);
    finish('b');

    expect(rows()).toEqual(before.map(([row]) => row));
    expect(rows().map((row) => row.querySelector('.submission-mark') !== null)).toEqual([true, true, true]);
    expect(rows().map((row, i) => row.querySelector('.submission-mark') === before[i]![1])).toEqual([
      true,
      false,
      true,
    ]);
  });

  it('leaves the row alone while the check of a proof goes on', () => {
    addAll('a', 'b');
    finish('a', 'verifying');
    const mark = rows()[0]!.querySelector('.submission-mark');
    tabManager.updateTab('a', { progress: 50, status: 'verifying' });

    expect(rows()[0]!.querySelector('.submission-mark')).toBe(mark);
  });

  it('keeps the focus on the row when its values move it to another place', () => {
    addAll('a', 'bbb', 'cc');
    document.querySelector<HTMLElement>('th[data-sort="length"] button')!.click();
    list.focusRow();
    expect(focused()).toBe('a_proof.json');
    finish('cc');

    expect(shownNames()).toEqual(['cc_proof.json', 'a_proof.json', 'bbb_proof.json']);
    expect(focused()).toBe('a_proof.json');
  });

  it('puts names from the files in as text', () => {
    sidebar.batch(() => {
      sidebar.addFolder({ id: 'z', name: '<img src=x>', path: '', sourceType: 'zip', expanded: true });
      addProof('<b>a</b>', '', 'z');
      addProof('b');
    });

    expect(document.querySelectorAll('#submission-rows :is(img, b)')).toHaveLength(0);
    expect(shownNames()).toContain('<img src=x>');
  });
});

describe('using the list of submissions', () => {
  it('filters by the name and by the marks, together', () => {
    addAll('a1', 'a2', 'b1');
    finish('a1');
    finish('b1');
    const filter = document.getElementById('submission-filter') as HTMLInputElement;
    const attention = document.getElementById('submission-attention')!;

    attention.click();
    expect(attention.getAttribute('aria-pressed')).toBe('true');
    expect(shownNames()).toEqual(['a1_proof.json', 'b1_proof.json']);
    filter.value = 'A';
    filter.dispatchEvent(new Event('input'));
    expect(shownNames()).toEqual(['a1_proof.json']);
    attention.click();
    expect(shownNames()).toEqual(['a1_proof.json', 'a2_proof.json']);
  });

  it('moves between the shown rows with the arrow keys and keeps one row in the tab order', () => {
    addAll('a', 'b', 'c');
    rows()[1]!.hidden = true;
    list.focusRow();
    press('ArrowDown');
    expect(focused()).toBe('c_proof.json');
    press('ArrowDown');
    expect(focused()).toBe('c_proof.json');
    press('Home');
    expect(focused()).toBe('a_proof.json');
    press('ArrowRight');
    expect(document.activeElement!.className).toBe('submission-file');

    expect(document.querySelectorAll('#submission-rows [tabindex="0"]')).toHaveLength(1);
  });

  it('opens the submission from any place in its row, and a file from its own button', () => {
    sidebar.batch(() => {
      sidebar.addFolder({ id: 'z', name: 'S01', path: '', sourceType: 'zip', expanded: true });
      addProof('a', '', 'z');
      addProof('b', '', 'z');
      addProof('c');
    });

    rows()[1]!.querySelector<HTMLElement>('[data-column="record"]')!.click();
    expect(actives()).toEqual(['a', 'a', 'a']);
    document.querySelector<HTMLElement>('.submission-file[data-file-id="b"]')!.click();
    expect(actives()).toEqual(['b', 'b', 'b']);
    expect(document.activeElement?.id).toBe('content-area');
  });

  it('turns the direction of the order when the same column is chosen again', () => {
    addAll('a', 'b');
    const header = document.querySelector<HTMLElement>('th[data-sort="name"]')!;
    expect(header.getAttribute('aria-sort')).toBe('ascending');
    header.querySelector('button')!.click();

    expect(header.getAttribute('aria-sort')).toBe('descending');
    expect(shownNames()).toEqual(['b_proof.json', 'a_proof.json']);
  });
});
