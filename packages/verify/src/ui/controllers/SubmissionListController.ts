/**
 * 提出物の一覧 (#1443) のタブを出すか・いつ描くかを決める。
 *
 * - 提出物が 2 件以上になったらタブを足し、1 件以下に戻ったら消す。何も開いていなければ一覧を出し、何か開いているときは切り替えない
 * - 一括の読み込みの間は描かず、終わったときに 1 回だけ描く (`Sidebar` の `onEntriesChange`)。検証が 1 件終わったら、その行だけを書き換える
 * - 行の値は proof ごとに小さく持つ (`ProofFacts`)。イベント列は持たない
 */

import type { VerifyTabManager } from '../../state/VerifyTabManager.js';
import type { SubmissionGroup } from '../../services/submissionGroups.js';
import { proofFacts, submissionRow, type ProofFacts, type SubmissionRow } from '../../services/submissionRows.js';
import type { VerifyTabState } from '../../types.js';
import type { Sidebar } from '../Sidebar.js';
import type { SubmissionListView } from '../SubmissionListView.js';
import { SUBMISSION_LIST_TAB, type TabBar } from '../TabBar.js';
import type { TabController } from './TabController.js';

export interface SubmissionListDependencies {
  sidebar: Pick<Sidebar, 'getSubmissions' | 'isBatching'>;
  tabManager: Pick<VerifyTabManager, 'getTab'>;
  tabBar: Pick<TabBar, 'addListTab' | 'hasTab' | 'getActiveTabId'>;
  tabController: Pick<TabController, 'openTabForFile' | 'openSubmissionList' | 'handleTabClose'>;
  view: Pick<SubmissionListView, 'setRows' | 'updateRow' | 'focus'>;
}

/** 一覧を出す提出物の数の下限。1 件なら、その提出物をそのまま開く */
const LISTED_FROM = 2;

export class SubmissionListController {
  private groups: SubmissionGroup[] = [];
  private readonly groupOf = new Map<string, SubmissionGroup>();
  private readonly facts = new Map<string, ProofFacts>();
  /** 一括の読み込みの途中で、最初に検証が終わった proof。提出物が 1 件と決まったら開く */
  private firstResultId: string | null = null;
  private readonly openButton = document.getElementById('submission-list-btn')!;

  constructor(private readonly deps: SubmissionListDependencies) {
    this.openButton.addEventListener('click', () => {
      this.deps.tabController.openSubmissionList();
      this.focusRow();
    });
  }

  /** サイドバーの行が増減したとき (一括の読み込みは、終わったときに 1 回) */
  sync(): void {
    const { sidebar, tabBar, tabController, view } = this.deps;
    const wasListed = this.isListed();
    const known = new Set(this.groups.map(({ key }) => key));
    this.groups = sidebar.getSubmissions();
    this.groupOf.clear();
    for (const group of this.groups) for (const id of group.proofIds) this.groupOf.set(id, group);
    for (const id of this.facts.keys()) if (!this.groupOf.has(id)) this.facts.delete(id);

    const listed = this.isListed();
    view.setRows(listed ? this.groups.map((group) => this.rowOf(group)) : []);
    this.openButton.hidden = !listed;
    const firstResultId = this.firstResultId;
    this.firstResultId = null;

    if (!listed) {
      if (tabBar.hasTab(SUBMISSION_LIST_TAB)) tabController.handleTabClose(SUBMISSION_LIST_TAB);
      if (firstResultId && tabBar.getActiveTabId() === null) tabController.openTabForFile(firstResultId);
      return;
    }
    const grown = this.groups.some(({ key }) => !known.has(key));
    if (grown && tabBar.getActiveTabId() === null) tabController.openSubmissionList();
    else if (!wasListed) tabBar.addListTab();
  }

  /** タブの状態が変わったとき。検証の進みは行に出さないので、待ち・検証中のままなら何もしない */
  tabUpdated(tab: VerifyTabState): void {
    const facts = this.facts.get(tab.id);
    if (facts?.status === tab.status && facts.record.tone === 'checking') return;
    this.facts.delete(tab.id);
    const group = this.groupOf.get(tab.id);
    // 一括の読み込みの間は、終わりの sync でまとめて描く
    if (group && this.isListed() && !this.deps.sidebar.isBatching()) this.deps.view.updateRow(this.rowOf(group));
  }

  /** 何も開いていないときに検証が終わった proof。提出物が 1 件のときだけ開く */
  firstResult(id: string): void {
    if (this.deps.sidebar.isBatching()) this.firstResultId ??= id;
    else if (!this.isListed()) this.deps.tabController.openTabForFile(id);
  }

  /** 一覧から選んだファイルを開き、フォーカスを開いた画面へ移す (選んだボタンは一覧と一緒に隠れる) */
  openFile(id: string): void {
    this.deps.tabController.openTabForFile(id);
    document.getElementById('content-area')?.focus({ preventScroll: true });
  }

  focusRow(): void {
    this.deps.view.focus();
  }

  private isListed(): boolean {
    return this.groups.length >= LISTED_FROM;
  }

  private rowOf(group: SubmissionGroup): SubmissionRow {
    return submissionRow(
      group,
      group.proofIds.map((id) => this.factsOf(id))
    );
  }

  private factsOf(id: string): ProofFacts {
    let facts = this.facts.get(id);
    if (!facts) {
      // サイドバーの proof には、いつもタブの状態がある (FileController が先に登録する)
      facts = proofFacts(this.deps.tabManager.getTab(id)!);
      this.facts.set(id, facts);
    }
    return facts;
  }
}
