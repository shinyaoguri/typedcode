/**
 * TabController - タブ操作を管理するコントローラー
 */
import type { VerifyTabManager } from '../../state/VerifyTabManager';
import type { UIStateManager } from '../../state/UIStateManager';
import type { TabBar, TabStatus } from '../TabBar';
import type { Sidebar } from '../Sidebar';
import type { ResultPanel } from '../ResultPanel';
import type { WelcomePanel } from '../WelcomePanel';
import type { TimelineChart } from '../../charts/TimelineChart';
import type { MouseChart } from '../../charts/MouseChart';
import type { IntegratedChart } from '../../charts/IntegratedChart';
import type { ScreenshotOverlay } from '../../charts/ScreenshotOverlay';
import type { ScreenshotLightbox } from '../ScreenshotLightbox';
import type { SeekbarController } from '../../charts/SeekbarController';
import { DeferredChartPanels, type ChartPanelName } from '../../charts/DeferredChartPanels';
import type { VerificationQueue } from '../../state/VerificationQueue';
import type { VerifyTabState, ProgressDetails, VerifyScreenshot, VerificationStepType } from '../../types';
import { buildResultData, calculateChartStats } from '../../services/ResultDataService';
import { TrustCalculator } from '../../services/TrustCalculator';
import { readableContent, readableEvents } from '../../services/proofEvents';
import { summarizeTabMonitoring, summarizeTabScreenshots } from '../../services/screenshotSummary';
import { deriveAssuranceForResult } from '../../services/proofVerification';
import { summarizeProcess, type AssuranceResult, type StoredEvent } from '@typedcode/shared';
import { t } from '../../i18n/index';

export interface TabControllerDependencies {
  tabManager: VerifyTabManager;
  uiState: UIStateManager;
  tabBar: TabBar;
  sidebar: Sidebar;
  resultPanel: ResultPanel;
  welcomePanel: WelcomePanel;
  /** ファイルを一覧から消したとき、検証キューからも外す (#331。消した proof の検証を続けない) */
  verificationQueue: Pick<VerificationQueue, 'remove'>;
  getTimelineChart: () => TimelineChart | null;
  getMouseChart: () => MouseChart | null;
  // IntegratedChart関連（オプショナル - 後方互換性のため）
  getIntegratedChart?: () => IntegratedChart | null;
  getScreenshotOverlay?: () => ScreenshotOverlay | null;
  getScreenshotLightbox?: () => ScreenshotLightbox | null;
  getSeekbarController?: () => SeekbarController | null;
}

export class TabController {
  private deps: TabControllerDependencies;
  /** チャートのパネルは表示しているものだけ描き、非表示のものは表示されたときに描く (#1073 / #1077) */
  private chartPanels: DeferredChartPanels;
  /** 重ね表示とライトボックスに出してよい画像 = 表示中のタブの `screenshots` (#1284) */
  private shownScreenshots: VerifyScreenshot[] | undefined;

  constructor(deps: TabControllerDependencies) {
    this.deps = deps;
    this.chartPanels = new DeferredChartPanels(
      {
        integrated: ({ events, screenshots, startTimestamp }) =>
          this.deps.getIntegratedChart?.()?.draw(events, screenshots, { startTimestamp }),
        timeline: ({ events }) => this.deps.getTimelineChart()?.draw(events, events),
        mouse: ({ events }) => this.deps.getMouseChart()?.draw(events, events),
      },
      this.deps.resultPanel
    );
  }

  /**
   * 結果パネルのチャートタブが表示されたとき (ResultPanel.onChartTabShown)。表示中の答案でまだ描いていない
   * パネルならここで描く (非表示の間は寸法が 0×0 なので描かない。#1073)。
   */
  handleChartTabShown(tab: ChartPanelName): void {
    this.chartPanels.panelShown(tab);
  }

  /**
   * ファイルIDに対応するタブを開く（または既存タブを選択）
   */
  openTabForFile(id: string): void {
    const tabState = this.deps.tabManager.getTab(id);
    if (!tabState) return;

    // タブバーにタブがなければ追加
    if (!this.deps.tabBar.hasTab(id)) {
      this.deps.tabBar.addTab({
        id,
        filename: tabState.filename,
        status: tabState.status,
        progress: tabState.progress,
      });
    }

    // タブを選択
    this.deps.tabBar.setActiveTab(id);
    this.deps.sidebar.setActiveFile(id);

    // Hide welcome panel, show result container
    this.deps.welcomePanel.hide();
    this.deps.resultPanel.show();

    // VerifyTabManagerのアクティブタブも更新（onChangeCallbackでshowTabContentが呼ばれる）
    this.deps.tabManager.switchTab(id);
  }

  /**
   * ファイル一覧から選択時のハンドラー
   */
  handleFileSelect(id: string): void {
    this.openTabForFile(id);
  }

  /**
   * タブ選択時のハンドラー
   */
  handleTabSelect(id: string): void {
    this.deps.sidebar.setActiveFile(id);
    // VerifyTabManagerのアクティブタブも更新
    this.deps.tabManager.switchTab(id);
  }

  /**
   * タブ切り替え時のハンドラー（内部用）
   */
  handleTabSwitch(id: string): void {
    this.showTabContent(id);
  }

  /**
   * タブを閉じる時のハンドラー
   */
  handleTabClose(id: string): void {
    // 閉じるタブが表示中の場合、表示状態をリセット
    if (this.deps.uiState.isDisplayed(id)) {
      this.deps.uiState.setCurrentDisplayedTabId(null);
    }

    // タブを閉じてもサイドバーのファイル一覧には残す
    this.deps.tabBar.removeTab(id);

    // 残ったタブへ表示・active を寄せる。タブがなくなった場合はウェルカムパネルを表示
    // （ただしサイドバーにはファイルが残っている）
    this.settleActiveAfterRemoval();
  }

  /**
   * ファイルを一覧から削除する (タブ・tabManager・サイドバーのすべてから)。
   */
  removeFile(id: string): void {
    this.forgetFile(id);
    this.deps.sidebar.removeFile(id);
    this.settleActiveAfterRemoval();
  }

  /**
   * フォルダを一覧から削除する (中のファイルのタブ・tabManager も含む)。
   */
  removeFolder(folderId: string): void {
    for (const fileId of this.deps.sidebar.getFileIdsInFolderTree(folderId)) {
      this.forgetFile(fileId);
    }
    // サイドバーからフォルダを削除（中のファイルも一緒に削除される）
    this.deps.sidebar.removeFolder(folderId);
    this.settleActiveAfterRemoval();
  }

  /** 検証キュー・表示状態・tabManager・タブバーからファイルを外す (サイドバーは呼び出し側)。 */
  private forgetFile(id: string): void {
    // 待ち行列・処理中の検証から外す (#331)。消したファイルの検証を続けない
    this.deps.verificationQueue.remove(id);
    const tab = this.deps.tabManager.getTab(id);
    if (tab && (tab.status === 'pending' || tab.status === 'verifying')) {
      // 検証の済んでいない proof を外したら「済み」に数える。数えないとステータスバーの
      // 「検証中 N/M」の N が M に届かない (この proof の完了は二度と来ない)
      this.deps.uiState.incrementCompleted();
    }
    // 表示中のファイルの場合、表示状態をリセット
    if (this.deps.uiState.isDisplayed(id)) {
      this.deps.uiState.setCurrentDisplayedTabId(null);
    }
    this.deps.tabManager.removeTab(id);
    this.deps.tabBar.removeTab(id);
  }

  /**
   * 残ったタブへ表示・active を寄せる。冪等 (active が変わらなければ表示は再描画されない)。
   *
   * 次に選ぶタブは TabBar が決めた active (開いているタブだけが候補。未オープンのファイルは
   * 選ばない)。TabBar / VerifyTabManager / Sidebar / 結果パネルの 4 か所をここで一致させる。
   * 開いているタブが 0 件なら 4 か所とも active 無しにする。
   */
  private settleActiveAfterRemoval(): void {
    const next = this.deps.tabBar.getActiveTabId();
    if (!next) {
      // 開いているタブが無い: Sidebar / VerifyTabManager の active も外す (閉じたファイルを指したまま残さない)
      this.deps.sidebar.setActiveFile(null);
      this.deps.tabManager.clearActiveTab();
      this.clearScreenshotViews(undefined);
      this.deps.resultPanel.hide();
      this.deps.welcomePanel.show();
      return;
    }
    this.deps.sidebar.setActiveFile(next);
    this.deps.tabManager.switchTab(next);
  }

  /**
   * タブのコンテンツを表示
   */
  showTabContent(id: string, forceRefresh: boolean = false): void {
    const tabState = this.deps.tabManager.getTab(id);
    if (!tabState) return;

    // 同じタブで、強制更新でなければスキップ（チカチカ防止）
    const isSameTab = this.deps.uiState.isDisplayed(id);
    // ステータスが変わった場合は再レンダリングが必要
    const previousStatus = this.deps.uiState.getCurrentDisplayedTabStatus();
    const statusChanged = isSameTab && previousStatus !== tabState.status;

    // 表示中のタブ (またはその画像の一覧) が替わったら、前の画像の重ね表示・ライトボックスを残さない (#1284)
    if (!isSameTab || tabState.screenshots !== this.shownScreenshots) this.clearScreenshotViews(tabState.screenshots);

    // プレーンテキストファイルの場合
    if (tabState.isPlaintext) {
      if (!isSameTab || forceRefresh || statusChanged) {
        this.deps.uiState.setCurrentDisplayedTabId(id, tabState.status);
        this.deps.resultPanel.renderPlaintext({
          filename: tabState.filename,
          content: tabState.plaintextContent || '',
          language: tabState.language,
          diffResult: tabState.diffResult,
          hasContentMismatch: tabState.hasContentMismatch,
        });
      }
      return;
    }

    // 画像ファイルの場合
    if (tabState.isImage) {
      if (!isSameTab || forceRefresh || statusChanged) {
        this.deps.uiState.setCurrentDisplayedTabId(id, tabState.status);
        this.deps.resultPanel.renderImage({
          filename: tabState.filename,
          imageBlob: tabState.imageBlob,
        });
      }
      return;
    }

    if (tabState.status === 'verifying' || tabState.status === 'pending') {
      // 検証中/待機中の場合
      if (!isSameTab || statusChanged) {
        // 新しいタブの場合、またはステータスが変わった場合のみstartProgressを呼ぶ
        this.deps.uiState.setCurrentDisplayedTabId(id, tabState.status);
        this.deps.resultPanel.startProgress(tabState.filename);
      }
      // 既存の進捗があれば反映（同じタブでも更新）
      if (tabState.progressDetails) {
        this.updateVerificationProgressUI(tabState.progressDetails, tabState.progress);
      }
    } else if (tabState.status === 'cancelled') {
      // 検証をキャンセルしたタブ (#331)。判定は無いので、進捗 UI に「キャンセルした」表示と再検証の導線を出す
      // (showLoading が判定の data-* を外す = 状態契約の「判定を表示していない間は属性を付けない」)。
      if (!isSameTab || forceRefresh || statusChanged) {
        this.deps.uiState.setCurrentDisplayedTabId(id, tabState.status);
        this.deps.resultPanel.showCancelled(tabState.filename);
      }
    } else if (tabState.verificationResult && tabState.proofData) {
      // 完了している場合
      if (!isSameTab || forceRefresh || statusChanged) {
        this.deps.uiState.setCurrentDisplayedTabId(id, tabState.status);
        this.deps.resultPanel.stopProgressTimer();
        this.renderResult(tabState);
      }
    } else if (tabState.status === 'error') {
      // 検証自体が失敗したタブ (JSON 破損・proof 構造なし・Worker エラー)。結果が無いので、
      // handleError がアクティブタブに出すのと同じ「進捗 UI のエラー表示」を出す。
      // 何もしないと直前に開いていた別ファイルの判定 (と data-* の状態契約) が残り、
      // エラーのファイルを開いたのに前のファイルの判定が見える。
      if (!isSameTab || forceRefresh || statusChanged) {
        this.deps.uiState.setCurrentDisplayedTabId(id, tabState.status);
        this.deps.resultPanel.startProgress(tabState.filename);
        this.deps.resultPanel.errorProgress('chain', tabState.error);
      }
    }
  }

  /** 画像の重ね表示とライトボックスを閉じ、以後に出してよい画像の一覧を `next` にする (#1284) */
  private clearScreenshotViews(next: VerifyScreenshot[] | undefined): void {
    this.shownScreenshots = next;
    this.deps.getScreenshotOverlay?.()?.clear();
    this.deps.getScreenshotLightbox?.()?.clear();
  }

  /**
   * 検証進捗UIを更新
   */
  updateVerificationProgressUI(details: ProgressDetails, overallProgress: number): void {
    const { phase, current, total, totalEvents } = details;

    // 全体進捗を更新
    this.deps.resultPanel.updateOverallProgress(overallProgress);

    // フェーズに応じてステップを更新
    if (phase === 'metadata' || phase === 'init') {
      // メタデータ検証中
      this.deps.resultPanel.updateStepStatus('metadata', 'running');
      this.deps.resultPanel.updateStepProgress('metadata', (current / total) * 100);
    } else if (phase === 'chain' || phase === 'full' || phase === 'fallback') {
      // 全件検証（チェックポイントなしでフォールバック）
      this.deps.resultPanel.updateStepStatus('metadata', 'success');
      this.deps.resultPanel.updateStepProgress('metadata', 100); // メタデータ完了
      // フォールバック時のみchainステップを表示
      this.deps.resultPanel.showFallbackStep();
      this.deps.resultPanel.updateStepStatus('chain', 'running', t('progress.statusFallback'));
      // サンプリングはスキップ（チェックポイントなしのため）
      this.deps.resultPanel.updateStepStatus('sampling', 'skipped', t('progress.statusNoCheckpoints'));

      const chainProgress = (current / total) * 100;
      const detail = t('progress.chainDetail', {
        current: current.toLocaleString(),
        total: total.toLocaleString(),
      });
      this.deps.resultPanel.updateStepProgress('chain', chainProgress, detail);
    } else if (phase === 'segment' || phase === 'checkpoint') {
      // サンプリング検証（チェックポイントあり）
      this.deps.resultPanel.updateStepStatus('metadata', 'success');
      this.deps.resultPanel.updateStepProgress('metadata', 100); // メタデータ完了
      // チェックポイントありの場合、chainステップは非表示のまま
      this.deps.resultPanel.updateStepStatus('sampling', 'running');

      const samplingProgress = (current / total) * 100;
      // 検証済み / 対象イベント数 (全イベント数) の形式で表示
      const detail = totalEvents
        ? t('progress.samplingDetailWithTotal', {
            current: current.toLocaleString(),
            total: total.toLocaleString(),
            totalEvents: totalEvents.toLocaleString(),
          })
        : t('progress.samplingDetail', {
            current: current.toLocaleString(),
            total: total.toLocaleString(),
          });
      this.deps.resultPanel.updateStepProgress('sampling', samplingProgress, detail);
    } else if (phase === 'complete') {
      // 全完了
      this.deps.resultPanel.updateStepStatus('metadata', 'success');
      this.deps.resultPanel.updateStepProgress('metadata', 100); // メタデータ完了
      // チェーンとサンプリングの最終状態を確認して更新
      const chainEl = document.getElementById('vp-step-chain');
      const samplingEl = document.getElementById('vp-step-sampling');
      // chainが表示されている（フォールバック）場合のみ成功に
      if (chainEl && chainEl.style.display !== 'none') {
        this.deps.resultPanel.updateStepStatus('chain', 'success');
        this.deps.resultPanel.updateStepProgress('chain', 100);
      }
      if (samplingEl?.dataset.status !== 'skipped') {
        this.deps.resultPanel.updateStepStatus('sampling', 'success');
        this.deps.resultPanel.updateStepProgress('sampling', 100);
      }
      this.deps.resultPanel.finishProgress();
    }
  }

  /**
   * 結果をレンダリング
   */
  private renderResult(tabState: VerifyTabState): void {
    console.log('[TabController] renderResult:', {
      filename: tabState.filename,
      screenshotsCount: tabState.screenshots?.length ?? 0,
      screenshotsDetails: tabState.screenshots?.map((s) => ({
        id: s.id,
        verified: s.verified,
        missing: s.missing,
        tampered: s.tampered,
      })),
      startTimestamp: tabState.startTimestamp,
      associatedSourceMismatch: tabState.associatedSourceMismatch,
    });

    const events = readableEvents(tabState.proofData);

    // スクリーンショット検証サマリー (#213): 剥ぎ取り軸 (chainOnly) を含む。
    // undefined = 未検査 (proof.json 単体投入)。判定は shared に委譲する。
    const screenshotSummary = summarizeTabScreenshots({ screenshots: tabState.screenshots, events });

    // ソースファイル不一致情報を準備（proofファイルに関連付けられたソースファイルの不一致）
    const contentMismatches = tabState.associatedSourceMismatch ? [tabState.associatedSourceMismatch] : undefined;

    // 画面共有オプトアウトイベントの検出
    const hasScreenShareOptOut = events.some((e: { type: string }) => e.type === 'screenShareOptOut');

    // 信頼度を計算
    const trustResult = TrustCalculator.calculate(tabState.verificationResult, screenshotSummary, contentMismatches, {
      hasScreenShareOptOut,
    });

    console.log('[TabController] Trust result:', trustResult);

    const resultData = buildResultData(tabState);
    if (!resultData) return;

    // 三層保証語彙 (ADR-0020): 実証拠のみから導出 (自己申告 mode は使わない)。
    // スクショ改竄数を持つのはここだけなので導出はこの層で行う。写像は verify-cli と揃えた
    // buildAssuranceInput、導出は shared の deriveAssurance (verify 側で再実装しない)。
    const vr = tabState.verificationResult;
    const assurance: AssuranceResult | undefined = vr
      ? // undefined = 未検査 (proof.json 単体)。CLI も同じく undefined を渡すので integrity に影響しない。
        deriveAssuranceForResult(vr, { screenshotsTampered: screenshotSummary?.tampered })
      : undefined;

    // trustResult を追加してレンダリング
    this.deps.resultPanel.render({ ...resultData, trustResult, assurance });

    // スクリーンショット検証結果を表示。未検査 (undefined) もその旨を出す —
    // 「0 枚のセッション」と「検査していない」の混同は overclaim (CLI と同じ扱い #213)。
    this.deps.resultPanel.updateScreenshotVerification(screenshotSummary);
    // 監視の記録 (#722): verify-cli と同じ shared の要約を表示するだけ (受理ゲートは持たない)。
    // 整合性 (shared の integrityValid) が通っていない proof では出さない (改ざん proof の値で監視を語らない。
    // CLI の verify.ts と同じ条件。metadata / chain だけでは token・署名 cp の失敗を見落とす)
    this.deps.resultPanel.updateMonitoringEvidence(
      vr?.integrityValid === true ? summarizeTabMonitoring({ screenshots: tabState.screenshots, events }) : null
    );

    // Render charts (読めるイベントの無い答案では区画ごと隠す。#1098)
    if (events.length > 0) {
      this.renderCharts(events, tabState.screenshots, tabState.startTimestamp);
    } else {
      this.hideCharts();
    }
  }

  /**
   * 表示中の答案に読めるイベントが無いとき (#1098)。チャートの区画 (グラフ・共通統計・シークバー) を区画ごと隠し、
   * 前の答案で描いたもの・数えたもの・再生していたものを残さない。片付けはここ 1 か所で行う (区画を出すのは
   * renderCharts の先頭)。空のグラフや 0 件の統計にしないのは、「イベントが 0 件の答案」と読み違えるため。
   */
  private hideCharts(): void {
    // 前の答案のデータで、後から非表示のパネルを描かない (どのパネルの data-drawn-events も外す)
    this.chartPanels.setData(null);
    // 前の答案の再生を止め、範囲と位置を捨てる (止めないと表示中の答案のコードプレビューを書き換え続ける)
    this.deps.getSeekbarController?.()?.clear();
    this.deps.resultPanel.hideChartSection();
  }

  /**
   * チャートをレンダリング
   *
   * パネル固有の集計・描画 (統合グラフ / タイムライン / マウス軌跡) は選択中のパネルだけ今行い、非表示の
   * パネルはタブが表示されたときに行う (#1073 / #1077)。シークバー・見どころ・共通統計はどのパネルを
   * 選んでいてもすぐ出す。
   */
  private renderCharts(events: StoredEvent[], screenshots?: VerifyScreenshot[], startTimestamp?: number): void {
    const integratedChart = this.deps.getIntegratedChart?.();
    const screenshotLightbox = this.deps.getScreenshotLightbox?.();
    const seekbarController = this.deps.getSeekbarController?.();

    // 読めるイベントの無い答案で隠した区画を、描く前に出す (隠したまま描くと描画バッファが 0×0 のまま残る。#1073 / #1098)
    this.deps.resultPanel.showChartSection();

    // 答案の切り替え・同じタブへの再取り込みでは、前のデータで描いた印を捨てて選択中のパネルだけ描く
    this.chartPanels.setData({ events, screenshots: screenshots ?? [], startTimestamp });

    // IntegratedChartが利用可能な場合はそれを使用
    if (integratedChart) {
      // スクリーンショット一覧をライトボックスに設定
      screenshotLightbox?.setScreenshots(screenshots ?? []);

      // SeekbarControllerにIntegratedChartを連携し、イベントで初期化
      if (seekbarController) {
        seekbarController.setIntegratedChart(integratedChart);
        // content の有無に関わらず常に初期化する。proof.json 単体 (ソースファイルなし =
        // 標準エクスポートの proof.json) では content が無いが、再生は events から再構成できる。
        // content を初期化のガードにすると JSON 単体読込で再生/マーカーが死ぬ (回帰修正)。
        const activeTabId = this.deps.tabBar.getActiveTabId();
        const tabState = activeTabId ? this.deps.tabManager.getTab(activeTabId) : null;
        seekbarController.initialize(events, readableContent(tabState?.proofData));
        // 見どころマーカー (W3-C): プロセス要約の moments をトラックに重ねる。
        seekbarController.setKeyMoments(summarizeProcess(events).moments);
      }
    }

    // Update chart stats
    const stats = calculateChartStats(events);
    this.deps.resultPanel.updateChartStats(stats);
  }

  /**
   * タブステータスを更新（タブが開いている場合のみ）
   */
  updateTabStatusIfOpen(id: string, status: TabStatus, progress?: number): void {
    if (this.deps.tabBar.hasTab(id)) {
      this.deps.tabBar.updateTabStatus(id, status, progress);
    }
  }

  /**
   * アクティブなタブIDを取得
   */
  getActiveTabId(): string | null {
    return this.deps.tabBar.getActiveTabId();
  }

  /**
   * 進捗を終了（アクティブタブの場合）
   */
  finishProgressIfActive(id: string): void {
    if (this.deps.tabBar.getActiveTabId() === id) {
      this.deps.resultPanel.finishProgress();
    }
  }

  /**
   * エラー進捗を表示（アクティブタブの場合）
   */
  errorProgressIfActive(id: string, step: VerificationStepType, error: string): void {
    if (this.deps.tabBar.getActiveTabId() === id) {
      this.deps.resultPanel.errorProgress(step, error);
    }
  }
}
