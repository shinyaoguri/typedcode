/**
 * VerificationController - 検証フローを管理するコントローラー
 */
import type { VerifyTabManager } from '../../state/VerifyTabManager';
import type { UIStateManager } from '../../state/UIStateManager';
import type { TabBar, TabStatus } from '../TabBar';
import type { Sidebar, FileStatus } from '../Sidebar';
import type { StatusBarUI } from '../StatusBarUI';
import type { ResultPanel } from '../ResultPanel';
import type { TabController } from './TabController';
import type { ProgressDetails, VerificationResultData } from '../../types';
import { calculateTabTrust, statusOfTrust } from '../../services/tabTrust';

export interface VerificationControllerDependencies {
  tabManager: VerifyTabManager;
  uiState: UIStateManager;
  tabBar: TabBar;
  sidebar: Sidebar;
  statusBar: StatusBarUI;
  resultPanel: ResultPanel;
  tabController: TabController;
  /** 何も開いていないときに検証が終わった proof。開くかを決める (既定はそのまま開く。#1443) */
  onFirstResult?: (id: string) => void;
}

export class VerificationController {
  private deps: VerificationControllerDependencies;

  constructor(deps: VerificationControllerDependencies) {
    this.deps = deps;
  }

  /**
   * 検証進捗を処理
   */
  handleProgress(id: string, progress: number, details?: ProgressDetails): void {
    const tabState = this.deps.tabManager.getTab(id);

    // 既に完了・キャンセルしたタブへの進捗更新はスキップ（遅延メッセージ対策）
    if (
      tabState?.status === 'success' ||
      tabState?.status === 'noted' ||
      tabState?.status === 'warning' ||
      tabState?.status === 'error' ||
      tabState?.status === 'cancelled'
    ) {
      return;
    }

    const statusChanged = tabState?.status !== 'verifying';

    this.deps.tabManager.updateTab(id, { progress, status: 'verifying', progressDetails: details });

    // ステータスが変わった場合のみフル更新、そうでなければ進捗のみ更新（チカチカ防止）
    if (statusChanged) {
      this.deps.sidebar.updateFileStatus(id, 'verifying', progress);
    } else {
      this.deps.sidebar.updateFileProgress(id, progress);
    }

    // タブが開いている場合のみ更新
    if (this.deps.tabBar.hasTab(id)) {
      this.deps.tabBar.updateTabStatus(id, 'verifying', progress);
    }

    // アクティブタブの場合、詳細な進捗UIを更新
    if (this.deps.tabBar.getActiveTabId() === id && details) {
      this.deps.tabController.updateVerificationProgressUI(details, progress);
    }
  }

  /**
   * 検証結果とタブの状態からタブの status を決める (error > warning > noted > success)。
   * 検証完了時 (`handleComplete`) と、提出物の照合結果が後から変わったとき (`recomputeStatus`) の両方が通る。
   *
   * 条件はここに書かない。結果パネルと同じ信頼度 (`calculateTabTrust`) から写すだけにして、一覧の印と開いた結果を
   * 食い違わせない (#146 / #214 / #1441)。
   */
  private deriveStatus(id: string, result: VerificationResultData): FileStatus {
    return statusOfTrust(calculateTabTrust(this.deps.tabManager.getTab(id) ?? undefined, result));
  }

  /**
   * 検証完了を処理
   */
  handleComplete(id: string, result: VerificationResultData): void {
    const status = this.deriveStatus(id, result);

    this.deps.uiState.incrementCompleted();

    this.deps.tabManager.updateTab(id, { verificationResult: result, status });

    this.deps.sidebar.updateFileStatus(id, status);

    // タブが開いている場合のみ更新
    if (this.deps.tabBar.hasTab(id)) {
      this.deps.tabBar.updateTabStatus(id, status as TabStatus);
    }

    // アクティブタブの場合、結果を表示
    if (this.deps.tabBar.getActiveTabId() === id) {
      this.deps.resultPanel.finishProgress();
      // 強制更新フラグを渡して結果を確実に表示
      this.deps.tabController.showTabContent(id, true);
    } else if (this.deps.tabBar.getActiveTabId() === null) {
      // まだ何も開いていなければ最初に完了した proof を自動で開く。
      // 以降は別タブがアクティブになるのでフォーカスを奪わない (UX: 読込直後の空白を解消)。
      // 提出物が 2 件以上なら、開かずに提出物の一覧を出す (SubmissionListController)。
      if (this.deps.onFirstResult) this.deps.onFirstResult(id);
      else this.deps.tabController.openTabForFile(id);
    }
  }

  /**
   * 検証済みのタブの status を、いまの提出物の照合結果で付け直す (#293)。
   *
   * 照合はフォルダ / ZIP の全ファイルが揃ってから行うので、検証が先に終わったタブは
   * `handleComplete` の時点では結果を知らない。status の出所をここ (VerificationController) に
   * 保つため、FileController は照合結果をタブ状態に置いてこのメソッドを呼ぶ。
   */
  recomputeStatus(id: string): void {
    const tab = this.deps.tabManager.getTab(id);
    if (!tab?.verificationResult || tab.status === 'pending' || tab.status === 'verifying') return;

    const status = this.deriveStatus(id, tab.verificationResult);
    if (status === tab.status) return;

    this.deps.tabManager.updateTab(id, { status });
    this.deps.sidebar.updateFileStatus(id, status);
    if (this.deps.tabBar.hasTab(id)) {
      this.deps.tabBar.updateTabStatus(id, status as TabStatus);
    }
    if (this.deps.tabBar.getActiveTabId() === id) {
      this.deps.tabController.showTabContent(id, true);
    }
  }

  /**
   * 検証のキャンセルを処理 (#331)。status は `cancelled` (未検証。判定ではないので error にしない)。
   * キャンセルした項目は「済み」に数える (集約・進捗の分子が止まらないように)。
   */
  handleCancelled(id: string): void {
    this.deps.uiState.incrementCompleted();
    this.deps.tabManager.updateTab(id, { status: 'cancelled', progress: 0, progressDetails: undefined });
    this.deps.sidebar.updateFileStatus(id, 'cancelled');
    if (this.deps.tabBar.hasTab(id)) {
      this.deps.tabBar.updateTabStatus(id, 'cancelled');
    }
    if (this.deps.tabBar.getActiveTabId() === id) {
      this.deps.tabController.showTabContent(id, true);
    }
  }

  /**
   * キャンセルしたタブを再検証の待ちに戻す (#331)。キューへ並べ直すのは呼び出し側。
   * 並べ直した分を総数に足す (handleComplete が済みに数えるので、足さないと分子が総数を超える)。
   */
  markRequeued(id: string): void {
    this.deps.uiState.incrementTotal();
    this.deps.tabManager.updateTab(id, { status: 'pending', progress: 0, verificationResult: null, error: undefined });
    this.deps.sidebar.updateFileStatus(id, 'pending', 0);
    if (this.deps.tabBar.hasTab(id)) {
      this.deps.tabBar.updateTabStatus(id, 'pending', 0);
    }
    if (this.deps.tabBar.getActiveTabId() === id) {
      this.deps.tabController.showTabContent(id, true);
    }
  }

  /**
   * 検証エラーを処理
   */
  handleError(id: string, error: string): void {
    this.deps.uiState.incrementCompleted();
    this.deps.tabManager.updateTab(id, { status: 'error', error });
    this.deps.sidebar.updateFileStatus(id, 'error');
    // タブが開いている場合のみ更新
    if (this.deps.tabBar.hasTab(id)) {
      this.deps.tabBar.updateTabStatus(id, 'error');
    }

    if (this.deps.tabBar.getActiveTabId() === id) {
      // 進捗UIをエラー状態に
      this.deps.resultPanel.errorProgress('chain', error);
      this.deps.statusBar.setError(error);
    }
  }
}
