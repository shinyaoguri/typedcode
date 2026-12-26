/**
 * TabController - タブ操作を管理するコントローラー
 */
import type { VerifyTabManager } from '../../state/VerifyTabManager';
import type { UIStateManager } from '../../state/UIStateManager';
import { SUBMISSION_LIST_TAB, type TabBar } from '../TabBar';
import type { Sidebar } from '../Sidebar';
import type { ResultPanel } from '../ResultPanel';
import type { WelcomePanel } from '../WelcomePanel';
import type { TimelineChart } from '../../charts/TimelineChart';
import type { MouseChart } from '../../charts/MouseChart';
import type { IntegratedChart } from '../../charts/IntegratedChart';
import type { ProcessLanesView } from '../../charts/ProcessLanesView';
import type { ScreenshotOverlay } from '../../charts/ScreenshotOverlay';
import type { ScreenshotLightbox } from '../ScreenshotLightbox';
import type { SeekbarController } from '../../charts/SeekbarController';
import { DeferredChartPanels, type ChartPanelName } from '../../charts/DeferredChartPanels';
import type { VerificationQueue } from '../../state/VerificationQueue';
import type { VerifyTabState, ProgressDetails, VerifyScreenshot } from '../../types';
import { buildResultData, calculateChartStats } from '../../services/ResultDataService';
import { calculateTabTrust } from '../../services/tabTrust';
import { integrityHeadline } from '../../services/verdictHeadline';
import { readableContent, readableEvents } from '../../services/proofEvents';
import { summarizeTabMonitoring, summarizeTabScreenshots } from '../../services/screenshotSummary';
import { deriveAssuranceForResult } from '../../services/proofVerification';
import { openReplay } from '@typedcode/verifier/replay';
import type { ProcessSummary, StoredEvent } from '@typedcode/shared';

export interface TabControllerDependencies {
  tabManager: VerifyTabManager;
  uiState: UIStateManager;
  tabBar: TabBar;
  sidebar: Sidebar;
  resultPanel: ResultPanel;
  welcomePanel: WelcomePanel;
  /** 提出物の一覧の画面 (#1443)。案内・結果パネルと、どれか 1 つだけを出す */
  submissionList?: { show(): void; hide(): void };
  /** ファイルを一覧から消したとき、検証キューからも外す (#331。消した proof の検証を続けない) */
  verificationQueue: Pick<VerificationQueue, 'remove'>;
  getTimelineChart: () => TimelineChart | null;
  getMouseChart: () => MouseChart | null;
  getProcessLanes?: () => ProcessLanesView | null;
  // IntegratedChart関連（オプショナル - 後方互換性のため）
  getIntegratedChart?: () => IntegratedChart | null;
  getScreenshotOverlay?: () => ScreenshotOverlay | null;
  getScreenshotLightbox?: () => ScreenshotLightbox | null;
  getSeekbarController?: () => SeekbarController | null;
}

/** 検証中か待機中の proof のタブか (平文・画像のタブは検証しない) */
function isInProgress(tab: VerifyTabState): boolean {
  return !tab.isPlaintext && !tab.isImage && (tab.status === 'verifying' || tab.status === 'pending');
}

/** 検査した答案か。対応していない版・構造不正では false で、画像の照合の相手 (記録) も確かめていない (#1442) */
function isEvaluated(tab: VerifyTabState | undefined): boolean {
  return tab?.verificationResult?.support.status === 'supported';
}

export class TabController {
  private deps: TabControllerDependencies;
  /** チャートのパネルは表示しているものだけ描き、非表示のものは表示されたときに描く (#1073 / #1077) */
  private chartPanels: DeferredChartPanels;
  /** 重ね表示とライトボックスに出してよい画像 = 表示中のタブの `screenshots` (#1284) */
  private shownScreenshots: VerifyScreenshot[] | undefined;
  /**
   * 結果パネルに最後に描いたタブと、描いたときの状態 (#1345)。選ばれているタブ (TabBar / VerifyTabManager の
   * active) とは別のもので、描き直すかの判断だけに使う。描いた記録は `showTabContent`、閉じた・消した
   * タブを忘れるのは `forgetDrawn` だけが書く。
   */
  private lastDrawn: { id: string; status: VerifyTabState['status'] } | null = null;

  constructor(deps: TabControllerDependencies) {
    this.deps = deps;
    this.chartPanels = new DeferredChartPanels(
      {
        lanes: ({ events }) => this.deps.getProcessLanes?.()?.draw(events),
        integrated: ({ events, screenshots, startTimestamp, evaluated }) =>
          this.deps.getIntegratedChart?.()?.draw(events, screenshots, { startTimestamp, evaluated }),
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

  /** グラフを置いた枠の幅が変わったとき (#1442)。寸法に合わせて描くパネルを描き直す */
  handleChartResize(): void {
    this.chartPanels.resized();
  }

  /** 「画面の記録」で画像を選んだとき (#1442)。再生の位置をその時刻へ移し、拡大表示を開く */
  openScreenshot(screenshot: VerifyScreenshot): void {
    const seekbar = this.deps.getSeekbarController?.();
    // 読めるイベントの無い答案では、移る先が無い
    if (seekbar && seekbar.getEvents().length > 0) seekbar.seekToTime(screenshot.timestamp);
    this.deps.getScreenshotLightbox?.()?.open(screenshot);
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
        isProof: !tabState.isPlaintext && !tabState.isImage,
      });
    }

    // タブを選択
    this.deps.tabBar.setActiveTab(id);
    this.showFile(id);
  }

  /** タブバーで選ばれているファイルに、サイドバー・VerifyTabManager・画面を合わせる */
  private showFile(id: string): void {
    this.deps.sidebar.setActiveFile(id);

    // Hide welcome panel, show result container
    this.deps.welcomePanel.hide();
    this.deps.submissionList?.hide();
    this.deps.resultPanel.show();

    // VerifyTabManagerのアクティブタブも更新（onChangeCallbackでshowTabContentが呼ばれる）
    this.deps.tabManager.switchTab(id);
  }

  /** 提出物の一覧のタブを選び、一覧を出す (#1443)。タブが無ければ足す */
  openSubmissionList(): void {
    const { tabBar } = this.deps;
    if (!tabBar.hasTab(SUBMISSION_LIST_TAB)) tabBar.addListTab();
    tabBar.setActiveTab(SUBMISSION_LIST_TAB);
    this.showSubmissionList();
  }

  /**
   * 一覧を出している間は、どのファイルもアクティブにしない (サイドバー・VerifyTabManager・結果パネル。#281)。後から読み込んだ
   * ファイルも、一覧の上に出さない
   */
  private showSubmissionList(): void {
    this.leaveAnswer();
    this.deps.tabManager.clearActiveTab({ hold: true });
    this.deps.welcomePanel.hide();
    this.deps.submissionList?.show();
  }

  /** 結果パネルを片付けて隠す。再生を止め、判定・節目・重ねた画像を残さず、次に開いた答案は必ず描き直す */
  private leaveAnswer(): void {
    this.lastDrawn = null;
    this.deps.sidebar.setActiveFile(null);
    this.clearScreenshotViews(undefined);
    this.chartPanels.setData(null);
    this.deps.getSeekbarController?.()?.clear();
    this.deps.getProcessLanes?.()?.clear();
    this.deps.resultPanel.stopProgressTimer();
    this.deps.resultPanel.hide();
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
    if (id === SUBMISSION_LIST_TAB) this.showSubmissionList();
    else this.showFile(id);
  }

  /**
   * タブを閉じる時のハンドラー
   */
  handleTabClose(id: string): void {
    this.forgetDrawn(id);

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
    this.forgetDrawn(id);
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
      this.leaveAnswer();
      this.deps.tabManager.clearActiveTab();
      this.deps.submissionList?.hide();
      this.deps.welcomePanel.show();
      return;
    }
    this.handleTabSelect(next);
  }

  /**
   * タブのコンテンツを表示
   */
  showTabContent(id: string, forceRefresh: boolean = false): void {
    const tabState = this.deps.tabManager.getTab(id);
    if (!tabState) return;

    const isSameTab = this.lastDrawn?.id === id;

    // 表示中のタブ (またはその画像の一覧) が替わったら、前の画像の重ね表示・ライトボックスを残さない (#1284)
    if (!isSameTab || tabState.screenshots !== this.shownScreenshots) this.clearScreenshotViews(tabState);

    const draw = this.contentDrawer(tabState);
    if (!draw) return;

    const inProgress = isInProgress(tabState);
    // 同じタブで状態も同じなら描き直さない (チカチカ防止)。検証中の表示は強制でも始めからにしない
    if (!isSameTab || this.lastDrawn?.status !== tabState.status || (forceRefresh && !inProgress)) {
      this.lastDrawn = { id, status: tabState.status };
      draw();
    }
    // 既存の進捗があれば反映（描き直さなかった同じタブでも更新）
    if (inProgress && tabState.progressDetails) {
      this.updateVerificationProgressUI(tabState.progressDetails, tabState.progress);
    }
  }

  /** 閉じた・消したタブが最後に描いたものなら、次に開いたときに描き直す */
  private forgetDrawn(id: string): void {
    if (this.lastDrawn?.id === id) this.lastDrawn = null;
  }

  /** タブの種類と状態に当たる、結果パネルの描き方。描くものが無ければ null */
  private contentDrawer(tabState: VerifyTabState): (() => void) | null {
    const { resultPanel } = this.deps;
    const { filename } = tabState;

    if (tabState.isPlaintext) {
      return () =>
        resultPanel.renderPlaintext({
          filename,
          content: tabState.plaintextContent || '',
          language: tabState.language,
          diffResult: tabState.diffResult,
          hasContentMismatch: tabState.hasContentMismatch,
        });
    }
    if (tabState.isImage) {
      return () => resultPanel.renderImage({ filename, imageBlob: tabState.imageBlob });
    }
    if (isInProgress(tabState)) {
      return () => resultPanel.startProgress(filename);
    }
    if (tabState.status === 'cancelled') {
      // 検証をキャンセルしたタブ (#331)。判定は無いので、進捗 UI に「キャンセルした」表示と再検証の導線を出す
      // (showLoading が判定の data-* を外す = 状態契約の「判定を表示していない間は属性を付けない」)。
      return () => resultPanel.showCancelled(filename);
    }
    if (tabState.verificationResult && tabState.proofData) {
      return () => {
        resultPanel.stopProgressTimer();
        this.renderResult(tabState);
      };
    }
    if (tabState.status === 'error') {
      // 検証自体が失敗したタブ (JSON 破損・proof 構造なし・Worker エラー)。結果が無いので、
      // handleError がアクティブタブに出すのと同じ「進捗 UI のエラー表示」を出す。
      // 何もしないと直前に開いていた別ファイルの判定 (と data-* の状態契約) が残り、
      // エラーのファイルを開いたのに前のファイルの判定が見える。
      return () => {
        resultPanel.startProgress(filename);
        resultPanel.errorProgress('chain', tabState.error);
      };
    }
    return null;
  }

  /** 画像の重ね表示とライトボックスを閉じ、以後に出してよい画像の一覧を `next` のタブのものにする (#1284。「画面の記録」の一覧も同じ) */
  private clearScreenshotViews(next: VerifyTabState | undefined): void {
    this.shownScreenshots = next?.screenshots;
    this.deps.getScreenshotOverlay?.()?.clear();
    this.deps.getScreenshotLightbox?.()?.clear();
    this.offerScreenshots(next);
  }

  private offerScreenshots(tab: VerifyTabState | undefined): void {
    const evaluated = isEvaluated(tab);
    this.deps.getScreenshotLightbox?.()?.setScreenshots(tab?.screenshots ?? [], evaluated);
    this.deps.resultPanel.renderScreenRecords(tab?.screenshots, evaluated);
  }

  /**
   * 検証進捗UIを更新
   */
  updateVerificationProgressUI(details: ProgressDetails, overallProgress: number): void {
    this.deps.resultPanel.reportProgress(details, overallProgress);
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

    // スクリーンショット検証サマリー (#213): 記録だけがある枚数 (chainOnly) を含む。
    // undefined = 未検査 (proof.json 単体投入)。判定は shared に委譲する。
    const screenshotSummary = summarizeTabScreenshots({ screenshots: tabState.screenshots, events });

    // 信頼度 (サイドバー・タブの status と同じ関数)
    const trustResult = calculateTabTrust(tabState, tabState.verificationResult);

    console.log('[TabController] Trust result:', trustResult);

    const resultData = buildResultData(tabState);
    const vr = tabState.verificationResult;
    if (!resultData || !vr) return;

    // 三層保証語彙 (ADR-0020): 実証拠のみから導出 (自己申告 mode は使わない)。
    // 画像の不一致の枚数を持つのはここだけなので導出はこの層で行う。写像は verify-cli と揃えた
    // buildAssuranceInput、導出は shared の deriveAssurance (verify 側で再実装しない)。
    // undefined = 未検査 (proof.json 単体)。CLI も同じく undefined を渡すので integrity に影響しない。
    const screenshotsTampered = screenshotSummary?.tampered;
    const assurance = deriveAssuranceForResult(vr, { screenshotsTampered });
    const headline = integrityHeadline(assurance.integrity, { ...vr, screenshotsTampered });

    const submissionName = this.deps.sidebar.getSubmissionName(tabState.id) ?? undefined;
    this.deps.resultPanel.render({ ...resultData, submissionName, trustResult, assurance, headline });
    // 画像の一覧は、イベントを読めない答案でも出す (検証中の表示が外しているので、ここで出し直す)
    this.offerScreenshots(tabState);

    // スクリーンショット検証結果を表示。未検査 (undefined) もその旨を出す —
    // 「0 枚のセッション」と「検査していない」の混同は overclaim (CLI と同じ扱い #213)。
    this.deps.resultPanel.updateScreenshotVerification(screenshotSummary, isEvaluated(tabState));
    // 監視の記録 (#722): verify-cli と同じ shared の要約を表示するだけ (受理ゲートは持たない)。
    // 整合性 (shared の integrityValid) が通っていない proof では出さない (改ざん proof の値で監視を語らない。
    // CLI の verify.ts と同じ条件。metadata / chain だけでは token・署名 cp の失敗を見落とす)
    this.deps.resultPanel.updateMonitoringEvidence(
      vr.integrityValid === true ? summarizeTabMonitoring({ screenshots: tabState.screenshots, events }) : null
    );

    // Render charts (読めるイベントの無い答案では区画ごと隠す。#1098)
    if (events.length > 0) {
      this.renderCharts(events, tabState, resultData.processSummary);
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
    this.deps.getProcessLanes?.()?.clear();
    this.deps.resultPanel.hideChartSection();
  }

  /**
   * チャートをレンダリング
   *
   * パネル固有の集計・描画 (帯の図 / 統合グラフ / タイムライン / マウス軌跡) は見えているパネルだけ今行い、非表示の
   * パネルはタブが表示されたときに行う (#1073 / #1077)。シークバー・見どころ・共通統計はどのパネルを
   * 選んでいてもすぐ出す。
   */
  private renderCharts(events: StoredEvent[], tabState: VerifyTabState, summary: ProcessSummary | undefined): void {
    const { proofData, screenshots, startTimestamp } = tabState;
    const integratedChart = this.deps.getIntegratedChart?.();
    const seekbarController = this.deps.getSeekbarController?.();

    // 読めるイベントの無い答案で隠した区画を、描く前に出す (隠したまま描くと描画バッファが 0×0 のまま残る。#1073 / #1098)
    this.deps.resultPanel.showChartSection();

    // 答案の切り替え・同じタブへの再取り込みでは、前のデータで描いた印を捨てて見えているパネルだけ描く
    this.chartPanels.setData({
      events,
      screenshots: screenshots ?? [],
      startTimestamp,
      evaluated: isEvaluated(tabState),
    });

    // IntegratedChartが利用可能な場合はそれを使用
    if (integratedChart) {
      // SeekbarControllerにIntegratedChartを連携し、イベントで初期化
      if (seekbarController) {
        seekbarController.setIntegratedChart(integratedChart);
        // content の有無に関わらず常に初期化する。content を初期化のガードにすると、本文の無い答案で再生/マーカーが
        // 死ぬ (回帰修正)。proof は描いている答案から取る。タブバーの active から引き直すと、最初の答案を描く時点では
        // まだ null で、本文も再生も取れない (#812)。
        // 適用できないイベントのある答案・対応していない版も、読める範囲を見せる (どこから再現できていないかは
        // シークバーが出す)。読めるイベントがあれば必ず開く
        const opened = openReplay(proofData, { allowPartial: true });
        if (opened.status === 'opened') {
          seekbarController.initialize(events, opened.replay, readableContent(proofData));
        } else {
          seekbarController.clear();
        }
        // 見どころマーカー (W3-C): プロセス要約の moments (サイドバーのタイムラインと同じ値) をトラックに重ねる。
        seekbarController.setKeyMoments(summary?.moments ?? []);
        this.deps.getProcessLanes?.()?.setPosition(seekbarController.getCurrentIndex());
      }
    }

    // Update chart stats
    const stats = calculateChartStats(events);
    this.deps.resultPanel.updateChartStats(stats);
  }

  /**
   * アクティブなタブIDを取得
   */
  getActiveTabId(): string | null {
    return this.deps.tabBar.getActiveTabId();
  }
}
