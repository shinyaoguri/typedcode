/**
 * AppController - Main orchestration for the Verify application
 * ファサードパターンで各コントローラーに処理を委譲
 */
import { ThemeManager } from './ThemeManager';
import { ActivityBar } from './ActivityBar';
import { Sidebar } from './Sidebar';
import { SUBMISSION_LIST_TAB, TabBar } from './TabBar';
import { StatusBarUI } from './StatusBarUI';
import { WelcomePanel } from './WelcomePanel';
import { ResultPanel } from './ResultPanel';
import { SubmissionListView } from './SubmissionListView';
import { VerifyTabManager } from '../state/VerifyTabManager';
import { VerificationQueue } from '../state/VerificationQueue';
import { UIStateManager } from '../state/UIStateManager';
import { FileProcessor } from '../services/FileProcessor';
import { TabController } from './controllers/TabController';
import { FileController } from './controllers/FileController';
import { VerificationController } from './controllers/VerificationController';
import { ChartController } from './controllers/ChartController';
import { SubmissionListController } from './controllers/SubmissionListController';
import { FolderController } from './controllers/FolderController';
import { QuickOpen, RecentFiles, wireQuickOpen } from '@typedcode/app-ui/quick-open';
import { getI18n, t } from '../i18n/index';
import { showAboutDialog } from './AboutDialog';
import { bindFileInput, importFilesInOrder } from './fileInput';
import { resolveInitialVerifyMode } from '../services/verifyModeQuery';
import { summarizeVerification } from '../services/verificationSummary';
import { renderStatusBar } from './statusBarView';

/** 境目のドラッグ中は描き直さず、幅が落ち着いてから描く */
const CHART_RESIZE_DELAY_MS = 150;

export class AppController {
  private themeManager: ThemeManager;
  private sidebar: Sidebar;
  private tabBar: TabBar;
  private statusBar: StatusBarUI;
  private welcomePanel: WelcomePanel;
  private resultPanel: ResultPanel;

  private tabManager: VerifyTabManager;
  private verificationQueue: VerificationQueue;
  private fileProcessor: FileProcessor;
  private uiState: UIStateManager;

  // Controllers
  private tabController: TabController;
  private fileController: FileController;
  private verificationController: VerificationController;
  private chartController: ChartController;
  private folderController: FolderController;
  private submissionList: SubmissionListController;

  private fileInput: HTMLInputElement;

  constructor() {
    this.fileInput = document.getElementById('file-input') as HTMLInputElement;

    // 検証モードの初期値。既定は full、`?mode=fast|audit|full` で上書きできる (E2E 用)。
    const initialVerifyMode = resolveInitialVerifyMode(window.location.search);

    // Initialize theme
    this.themeManager = new ThemeManager();

    // Initialize UI components (registers its own DOM listeners; no reference needed)
    new ActivityBar({
      onThemeToggle: () => this.themeManager.toggle(),
      onExplorerToggle: () => this.toggleSidebar(),
      onLanguageToggle: () => this.toggleLanguage(),
      // 押した項目はメニューごと消えるので、閉じたらメニューを開いたボタンへ戻す
      onAbout: () => showAboutDialog(getI18n(), { returnFocusTo: document.getElementById('settings-btn') }),
      onVerifyModeChange: (mode) => {
        this.verificationQueue.setMode(mode);
        // モード変更を視覚的に伝えるためのみ。既に表示中の結果は再検証しないが、
        // 次の検証から新モードが使われる。
      },
      initialVerifyMode,
    });

    this.sidebar = new Sidebar({
      onFileSelect: (id) => this.handleFileSelect(id),
      onAddFile: () => this.openFileDialog(),
      onAddFolder: () => this.folderController.openFolderDialog(),
      onFileRemove: (id) => this.handleFileRemove(id),
      onFilesDropped: (files) => this.handleFilesSelected(files),
      onFolderRemove: (folderId) => this.handleFolderRemove(folderId),
      onEntriesChange: () => {
        this.submissionList.sync();
        this.verificationQueue.resume();
      },
    });

    this.tabBar = new TabBar({
      onTabSelect: (id) => this.handleTabSelect(id),
      onTabClose: (id) => this.handleTabClose(id),
    });

    this.statusBar = new StatusBarUI();
    this.welcomePanel = new WelcomePanel({
      onFilesSelected: (files) => this.handleFilesSelected(files),
      onBrowse: () => this.openFileDialog(),
    });
    this.resultPanel = new ResultPanel();

    // Initialize state management
    this.uiState = new UIStateManager();
    this.tabManager = new VerifyTabManager();
    const recentFiles = this.setupQuickOpen();
    this.tabManager.setOnChange((tab) => {
      recentFiles.touch(tab.id);
      this.showTabContent(tab.id);
    });

    this.verificationQueue = new VerificationQueue();
    this.verificationQueue.setMode(initialVerifyMode);
    this.verificationQueue.setHeld(() => this.sidebar.isBatching());
    this.fileProcessor = new FileProcessor();

    // Initialize ChartController first (needed by other controllers)
    this.chartController = new ChartController();
    this.chartController.initialize();

    // Initialize TabController
    const submissionListView = new SubmissionListView((id) => this.submissionList.openFile(id));
    this.tabController = new TabController({
      tabManager: this.tabManager,
      uiState: this.uiState,
      tabBar: this.tabBar,
      sidebar: this.sidebar,
      resultPanel: this.resultPanel,
      welcomePanel: this.welcomePanel,
      submissionList: submissionListView,
      verificationQueue: this.verificationQueue,
      getTimelineChart: () => this.chartController.getTimelineChart(),
      getMouseChart: () => this.chartController.getMouseChart(),
      getProcessLanes: () => this.chartController.getProcessLanes(),
      getIntegratedChart: () => this.chartController.getIntegratedChart(),
      getScreenshotOverlay: () => this.chartController.getScreenshotOverlay(),
      getScreenshotLightbox: () => this.chartController.getScreenshotLightbox(),
      getSeekbarController: () => this.chartController.getSeekbarController(),
    });

    // 提出物の一覧 (#1443)
    this.submissionList = new SubmissionListController({
      sidebar: this.sidebar,
      tabManager: this.tabManager,
      tabBar: this.tabBar,
      tabController: this.tabController,
      view: submissionListView,
    });
    this.tabManager.setOnUpdate((tab) => this.submissionList.tabUpdated(tab));

    // Initialize VerificationController
    this.verificationController = new VerificationController({
      tabManager: this.tabManager,
      uiState: this.uiState,
      tabBar: this.tabBar,
      sidebar: this.sidebar,
      statusBar: this.statusBar,
      resultPanel: this.resultPanel,
      tabController: this.tabController,
      onFirstResult: (id) => this.submissionList.firstResult(id),
    });

    // Setup verification queue callbacks
    this.verificationQueue.setOnProgress((params) => {
      this.verificationController.handleProgress(params.id, params.progress, params.details);
      this.updateStatusBar();
    });
    this.verificationQueue.setOnComplete((id, result) => {
      this.verificationController.handleComplete(id, result);
      // 検証完了後、確実にステータスバーを更新
      setTimeout(() => this.updateStatusBar(), 0);
    });
    this.verificationQueue.setOnError((id, error) => {
      this.verificationController.handleError(id, error);
      setTimeout(() => this.updateStatusBar(), 0);
    });
    this.verificationQueue.setOnCancelled((id) => {
      this.verificationController.handleCancelled(id);
      this.updateStatusBar();
    });
    this.verificationQueue.initialize();
    this.statusBar.setOnFailedClick(() => this.openFirstFailedProof());

    // Initialize FileController
    this.fileController = new FileController({
      fileProcessor: this.fileProcessor,
      tabManager: this.tabManager,
      uiState: this.uiState,
      verificationQueue: this.verificationQueue,
      // ZIP と JSON 単体は検証の Worker が verifier で 1 回だけ読み、読んだ提出物の proof をそのまま検証する (#1264)
      readSubmission: (input, format) => this.verificationQueue.readSubmission(input, format),
      sidebar: this.sidebar,
      statusBar: this.statusBar,
      generateId: () => this.generateId(),
      onStatusBarUpdate: () => this.updateStatusBar(),
      tabBar: this.tabBar,
      // 提出物の照合結果 (#293) が検証後に付いたタブの status を、出所 (VerificationController) で付け直す
      onSubmissionChange: (id) => this.verificationController.recomputeStatus(id),
      // 外部更新で取り込み直したタブが表示中なら描き直す (#695。本文・結果を新しい内容に揃える)
      onFileReplaced: (id) => {
        if (this.tabController.getActiveTabId() === id) this.tabController.showTabContent(id, true);
      },
      // 教材の照合の結果が付いたタブが表示中なら描き直す (#1258。status と信頼度は変わらない)
      onClassMaterialsChange: (id) => {
        if (this.tabController.getActiveTabId() === id) this.tabController.showTabContent(id, true);
      },
    });

    // 試験束縛カード (ADR-0006) の「問題パッケージを読み込む」: アクティブタブに .tcexam を読み込み再検証。
    this.resultPanel.onExamManifestRequested = () => {
      // 「アクティブ」は開いているタブ (TabController) のもの。tabManager の active は
      // タブを閉じたあと別の proof を指しうるので、そちらから引かない (別 proof へ束縛する事故の防止)。
      const activeId = this.tabController.getActiveTabId();
      const tab = activeId ? this.tabManager.getTab(activeId) : null;
      if (tab) void this.fileController.loadExamManifestForTab(tab.id);
    };

    // 授業の教材の照合 (#1258): 開いているタブの提出物に、配布物の原本 (.tcclass) を渡す。
    this.resultPanel.onClassPackageRequested = () => {
      const activeId = this.tabController.getActiveTabId();
      if (activeId) void this.fileController.loadClassPackageForTab(activeId);
    };

    // 進捗表示のキャンセル / キャンセル後の再検証 (#331)。対象は開いているタブ (TabController) のもの。
    this.resultPanel.onCancelRequested = () => this.cancelActiveVerification();
    this.resultPanel.onRetryRequested = () => this.retryActiveVerification();

    // チャートタブを表示したら、まだ描いていないパネルを表示中の答案で描く (#1073 / #1077)
    this.resultPanel.onChartTabShown = (tab) => this.tabController.handleChartTabShown(tab);
    this.watchChartWidth();
    this.resultPanel.onScreenshotSelected = (screenshot) => this.tabController.openScreenshot(screenshot);

    // Initialize FolderController
    this.folderController = new FolderController({
      fileProcessor: this.fileProcessor,
      sidebar: this.sidebar,
      statusBar: this.statusBar,
      generateId: () => this.generateId(),
      registerFolder: (rootId, readState) => this.fileController.registerFolder(rootId, readState),
      addFolderFile: (rootId, fileData, folderId) => this.fileController.addFolderFile(rootId, fileData, folderId),
      replaceFile: (id, fileData) => this.fileController.replaceFile(id, fileData),
      replaceUnlistedFile: (rootId, fileData) => this.fileController.replaceUnlistedFile(rootId, fileData),
      deleteFolderFile: (rootId, path) => this.fileController.deleteFolderFile(rootId, path),
      openZip: (bytes) => this.fileController.openZip(bytes),
      settleSubmission: (rootId) => this.fileController.settleSubmission(rootId),
      onStatusBarUpdate: (message) => this.updateStatusBar(message),
      onFileRemove: (id) => this.handleFileRemove(id),
    });

    // ファイル選択ダイアログ (`multiple`)。change の購読はここ 1 か所だけ (WelcomePanel 等は開くだけ)。
    bindFileInput(this.fileInput, (files) => this.handleFilesSelected(files));

    // ページ離脱時の確認ダイアログ
    this.setupBeforeUnloadHandler();
  }

  /**
   * サイドバーの表示/非表示を切り替え
   */
  private toggleSidebar(): void {
    const sidebarEl = document.getElementById('sidebar');
    const resizeHandle = document.getElementById('resize-handle');
    if (sidebarEl) {
      sidebarEl.classList.toggle('collapsed');
    }
    if (resizeHandle) {
      resizeHandle.style.display = sidebarEl?.classList.contains('collapsed') ? 'none' : '';
    }
  }

  /**
   * 言語を切り替え
   */
  private toggleLanguage(): void {
    const i18n = getI18n();
    const currentLocale = i18n.getLocale();
    const newLocale = currentLocale === 'ja' ? 'en' : 'ja';
    i18n.setLocale(newLocale);
    // ページをリロードして新しい言語を適用
    window.location.reload();
  }

  /** 枠の境目・サイドバーの開閉・ウィンドウで、グラフの枠の幅が変わったら知らせる (#1442) */
  private watchChartWidth(): void {
    const frame = document.getElementById('chart-content');
    if (!frame) return;
    let width = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    new ResizeObserver(() => {
      const next = frame.clientWidth;
      // 0 は隠れている間。見えたときの描画は onChartTabShown が受け持つ
      if (next === 0 || next === width) return;
      const first = width === 0;
      width = next;
      clearTimeout(timer);
      if (!first) timer = setTimeout(() => this.tabController.handleChartResize(), CHART_RESIZE_DELAY_MS);
    }).observe(frame);
  }

  /**
   * ページ離脱・リロード時の確認ダイアログを設定
   */
  private setupBeforeUnloadHandler(): void {
    window.addEventListener('beforeunload', (event) => {
      // ファイルが読み込まれている場合のみ確認
      if (this.sidebar.getFileCount() > 0 || this.sidebar.getFolderCount() > 0) {
        event.preventDefault();
        // 標準的な方法（ブラウザによってはカスタムメッセージは表示されない）
        event.returnValue = '';
        return '';
      }
      return undefined;
    });
  }

  /** ファイル名で開く (#1636)。入口はタイトルバーの欄と Ctrl/Cmd+P。候補はサイドバーの全ファイル */
  private setupQuickOpen(): RecentFiles {
    const recent = new RecentFiles();
    const label = t('quickOpen.label');
    const quickOpen = new QuickOpen({
      labels: { label, placeholder: t('quickOpen.placeholder'), empty: t('quickOpen.empty') },
      choices: () => recent.sort(this.sidebar.getFilePaths(), (file) => file.id, this.tabController.getActiveTabId()),
      // 提出物の一覧から開いたときと同じく、フォーカスを中身へ移す
      open: ({ id }) => this.submissionList.openFile(id),
    });
    wireQuickOpen(quickOpen, document.getElementById('quick-open-btn')!, label);
    return recent;
  }

  private openFileDialog(): void {
    this.fileInput.click();
  }

  private async handleFilesSelected(files: FileList | File[]): Promise<void> {
    // 投入した全件を取り込み終えてから一覧を 1 回だけ描く (#1089)
    await importFilesInOrder(this.sidebar, Array.from(files), (file) => this.fileController.processFile(file));
  }

  private handleFileSelect(id: string): void {
    this.tabController.handleFileSelect(id);
  }

  private handleTabSelect(id: string): void {
    this.tabController.handleTabSelect(id);
    if (id === SUBMISSION_LIST_TAB) this.submissionList.focusRow();
  }

  private handleTabClose(id: string): void {
    this.tabController.handleTabClose(id);
    this.updateStatusBar();
  }

  private handleFileRemove(id: string): void {
    // タブ・tabManager・サイドバーからの削除と、残ったタブへの表示の寄せは TabController が担う
    this.tabController.removeFile(id);
    this.fileController.forgetSubmissionFiles([id]);
    this.updateStatusBar();
  }

  private handleFolderRemove(folderId: string): void {
    // 外れるファイルは、サイドバーから消す前に控える (消した後は引けない)
    const removedIds = this.sidebar.getFileIdsInFolderTree(folderId);
    this.tabController.removeFolder(folderId);
    this.fileController.forgetFolder(folderId);
    this.fileController.forgetSubmissionFiles(removedIds);
    this.updateStatusBar();
  }

  private showTabContent(id: string, forceRefresh: boolean = false): void {
    this.tabController.showTabContent(id, forceRefresh);
  }

  /** `message` は操作の知らせ (フォルダを開いた等)。集約を出せるときは集約を優先する (statusBarView。#683) */
  private updateStatusBar(message?: string): void {
    this.statusBar.setFileCount(this.sidebar.getFileCount());
    renderStatusBar(this.statusBar, this.tabManager.getAllTabs(), this.uiState.getState(), message);
  }

  /** 表示中のタブの検証を止める (#331)。待機中・検証中のタブだけが対象。 */
  private cancelActiveVerification(): void {
    const activeId = this.tabController.getActiveTabId();
    const tab = activeId ? this.tabManager.getTab(activeId) : null;
    if (!tab || (tab.status !== 'pending' && tab.status !== 'verifying')) return;
    // 状態の更新は onCancelled (VerificationController.handleCancelled) が担う
    this.verificationQueue.cancel(tab.id);
  }

  /** キャンセルした表示中のタブを再検証する (#331)。proof はタブが持っているものを渡す。 */
  private retryActiveVerification(): void {
    const activeId = this.tabController.getActiveTabId();
    const tab = activeId ? this.tabManager.getTab(activeId) : null;
    if (!tab?.proofData || tab.status !== 'cancelled') return;
    this.verificationController.markRequeued(tab.id);
    this.verificationQueue.requeue(tab.id, tab.proofData);
    this.updateStatusBar();
  }

  /** 失敗サマリのクリック: 最初に失敗した proof を開く。自動オープンの規則は変えない。 */
  private openFirstFailedProof(): void {
    const { firstFailedId } = summarizeVerification(this.tabManager.getAllTabs());
    if (firstFailedId) this.tabController.openTabForFile(firstFailedId);
  }

  private generateId(): string {
    return `verify-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }
}
