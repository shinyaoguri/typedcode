// 開いた場所 (ADR-0011 / ADR-0062): モード・保存領域の名前空間・作業スペースの方針を URL パスから確定する
// (`/` は練習、`/class` `/assignment` `/exam` は各モード、`/w/class/…` は授業・課題の配布物の作業スペース = #646、
// `/w/exam/…` は試験の作業スペース = #889 / ADR-0063。どれも先頭に SEB 用の `/seb` が付いていてよい = #1049)。
// sticky は持たない — path はリロードで永続し、試験の整合性は封印の暗号束縛 (ADR-0006) が担保する。
// **名前空間は最初期に確定**させる — 以降の storage 参照が storageKeys の getter を使うため。mode もタブを作る前に
// 決まっていないといけない (typing-proof@1 は root に束縛する)。
// 未知パス・壊れた作業スペースの URL は 'not-found' で、entry.ts が NotFoundPage だけを描きこのモジュールを
// 読み込まない (#302 / #644)。ここで null になるのは entry.ts を通らずに読まれたときだけで、別の名前空間に倒さず止める。
const resolvedLocation = resolveEditorLocation(window.location.pathname);
if (!resolvedLocation) throw new Error(`Unknown editor path: ${window.location.pathname}`);
const editorLocation: EditorLocation = resolvedLocation;
const mode = editorLocation.mode;
setStorageNamespace(editorLocation.namespace);
const examMode = mode === 'exam';

// 機能別アクセント (要望): 作成アプリは data-feature=editor、色はモードで切替 (data-mode)。
document.documentElement.setAttribute('data-feature', 'editor');
document.documentElement.setAttribute('data-mode', mode);
// 状態契約 (packages/editor/AGENTS.md「状態契約」): アプリの段階。boot / initializeApp が進める。
setAppState('initializing');

// URL を開くだけで保存データが消える経路は持たない (#323。旧 ?reset の全消去は撤去した)。
// 消去は設定メニューのリセットを確認ダイアログで確定したときの、現在のモードだけ (app/resetDialog.ts)。

import * as monaco from 'monaco-editor';
import './styles/main.css';
import {
  Fingerprint,
  setSharedDebug,
  decodeExamPlaintext,
  computeProblemContentHash,
  computeBundleProblemHash,
  computeHash,
  type ExamSessionContext,
  type ExamBundleProblem,
  type ExamPackageManifest,
  type HumanAttestationEventData,
  type RecordEventInput,
} from '@typedcode/shared';
import {
  acceptsClassPolicy,
  allowsPageExits,
  capabilitiesWithPolicy,
  capabilitiesWithSeb,
  decideSebMode,
  instanceGuardName,
  resolveEditorLocation,
  type EditorLocation,
  type SebMode,
} from './core/mode.js';
import { classWorkspaceFor, policyForPackage } from './core/workspace.js';
import {
  setAppState,
  getAppState,
  buildTestSnapshot,
  setCapabilityContract,
  setSebContract,
} from './core/stateContract.js';
import { renderModeBadge } from './ui/components/ModeBadge.js';
import { renderBetaNotice } from './ui/components/BetaNotice.js';
import { showTermsNotice } from './ui/components/TermsNotice.js';
import { showSebOutsideNotice } from './ui/components/SebOutsideNotice.js';
import { setStorageNamespace, tabsKey, sessionActiveKey } from './core/storageKeys.js';
import { OperationDetector } from './tracking/OperationDetector.js';
import { CompositionTracker } from './tracking/CompositionTracker.js';
import { KeystrokeTracker } from './tracking/KeystrokeTracker.js';
import { MouseTracker } from './tracking/MouseTracker.js';
import { initializeTrackers } from './tracking/TrackersInitializer.js';
import { removeLegacyDeviceId } from './utils/legacyStorage.js';
import { ThemeManager } from './editor/ThemeManager.js';
import {
  TabManager,
  type CreateTabOptions,
  type ExamBindingV1,
  type SyncStatus,
  type TabState,
} from './ui/tabs/TabManager.js';
import type { MonacoEditor } from './editor/types.js';
import {
  isTurnstileConfigured,
  loadTurnstileScript as preloadTurnstile,
  type VerificationResult,
} from './services/TurnstileService.js';
import {
  SingleInstanceGuard,
  showDuplicateInstanceOverlay,
  showUnsupportedBrowserOverlay,
} from './services/SingleInstanceGuard.js';
import { enterInstanceConflictReadOnly, startInstanceConflictMonitor } from './services/InstanceConflictMonitor.js';
import { showInstanceConflictOverlay } from './ui/dialogs/InstanceConflictDialogs.js';
import { CTerminal } from '@typedcode/code-runtime/terminal';
import '@xterm/xterm/css/xterm.css';

// モジュールのインポート
import { configureMonacoWorkers } from '@typedcode/app-ui/monaco-config';
import { DARK_MONACO_THEME, defineMonacoThemes } from '@typedcode/app-ui/monaco-themes';
import { WindowTracker } from './tracking/WindowTracker.js';
import { VisibilityTracker } from './tracking/VisibilityTracker.js';
import { NetworkTracker } from './tracking/NetworkTracker.js';
import { EnvironmentTracker } from './tracking/EnvironmentTracker.js';
import { buildEditorAssistDeclaration } from './tracking/editorAssist.js';
import { ScreenshotTracker } from './tracking/ScreenshotTracker.js';
import { ProcessingDialog } from './ui/components/ProcessingDialog.js';
import { showStaticDialog } from '@typedcode/app-ui/dialog-a11y';
import { ProofStatusDisplay } from './ui/components/ProofStatusDisplay.js';
import { CursorTracker } from './editor/CursorTracker.js';
import { FindReplaceTracker } from './tracking/FindReplaceTracker.js';
import { EditorController } from './editor/EditorController.js';
import { SettingsDropdown } from './ui/components/SettingsDropdown.js';
import { MainMenuDropdown } from './ui/components/MainMenuDropdown.js';
import { TerminalPanel } from './ui/components/TerminalPanel.js';
import { RunArgsButton } from './ui/components/RunArgsButton.js';
import { ClangLoadingOverlay } from './ui/components/ClangLoadingOverlay.js';
import { RunArgsStore } from './services/RunArgsStore.js';
import { RunFilesButton } from './ui/components/RunFilesButton.js';
import { RunFiles, runOutputMessage } from './execution/RunFiles.js';
import { ClassRunFiles, prepareClassRun } from './execution/ClassRunFiles.js';
import { classMaterialsUnavailableMessage } from './execution/classMaterialsMessage.js';
import { ClassMaterialStore } from './services/ClassMaterialStore.js';
import type { ClassProblems } from './services/classMaterials.js';
import { ProgramSourcesButton } from './ui/components/ProgramSourcesButton.js';
import { ProgramSourcesStore } from './services/ProgramSourcesStore.js';
import { resolveProgramSources } from './execution/programSources.js';
import { programSourcesIssueMessage } from './execution/programSourcesMessage.js';
import { CodeExecutionController, type ExecutionProgram } from '@typedcode/code-runtime/execution';
import { P5Executor } from '@typedcode/code-runtime/p5';
import { recordToOwnerTab } from './execution/codeExecutionRecording.js';
import { clearErrorsInOwnerTab, showErrorsInOwnerTab, type ExecutionMarker } from './execution/compilerMarkers.js';
import { ProofExporter } from './export/ProofExporter.js';
import { createRescueExporter, downloadBlobAsFile, type RescueExporter } from './export/RescueExporter.js';
import { RuntimeManager } from './execution/RuntimeManager.js';
import { saveSketchImage } from './execution/saveSketchImage.js';
import { stopSketch } from './execution/stopSketch.js';
import { DrawingPanel } from './ui/components/DrawingPanel.js';
import { monacoLanguageOf } from './config/SupportedLanguages.js';
import { TabUIController, tabDisplayParts, tabFullFilename } from './ui/tabs/TabUIController.js';
import { LogViewerPanel } from './ui/components/LogViewerPanel.js';
import { ProblemPanel } from './ui/components/ProblemPanel.js';
import { ExamStartGate, type ExamGatePlace } from './ui/components/ExamStartGate.js';
import { ExamPackageStore } from './services/ExamPackageStore.js';
import { ClassProblemLoader } from './ui/components/ClassProblemLoader.js';
import { ClassProblemStore } from './services/ClassProblemStore.js';
import { ClassPolicyStore } from './services/ClassPolicyStore.js';
import { PendingClassPackageStore } from './services/PendingClassPackageStore.js';
import { PendingExamPackageStore, type PickedExamPackage } from './services/PendingExamPackageStore.js';
import { sealedExamPackageRequiresSeb, type SealedExamPackage } from './services/sealedExamPackage.js';
import {
  ClassMaterialIndexError,
  moveToClassWorkspace,
  openClassProblems,
  storeClassMaterialsHere,
} from './app/classWorkspace.js';
import {
  examRequiresSeb,
  hasExamLeftAtEntry,
  isBoundToAnotherPackage,
  moveToExamWorkspace,
  receivedExamPackage,
} from './app/examWorkspace.js';
import { blockPageExits } from './app/pageExits.js';
import { problemFileExtension, problemTabFile } from './app/problemFiles.js';
import { FullscreenTracker } from './tracking/FullscreenTracker.js';
import { EventRecorder, SessionContentRegistry } from './core/index.js';
import type { AppContext } from './core/AppContext.js';
import { t, getI18n, initDOMi18n } from './i18n/index.js';
import { showAboutDialog } from './ui/components/AboutDialog.js';
import { TitlebarClock } from './ui/components/TitlebarClock.js';
import { IdleTimeoutManager } from './tracking/IdleTimeoutManager.js';
import {
  showIdleWarningDialog,
  showIdleSuspendedOverlay,
  hideIdleSuspendedOverlay,
} from './ui/dialogs/IdleTimeoutDialogs.js';
import {
  requestScreenCaptureWithRetry,
  showScreenCaptureLockOverlay,
  hideScreenCaptureLockOverlay,
  showScreenShareChoiceDialog,
  showScreenShareOptOutConfirmDialog,
  showScreenShareOptOutBanner,
  hideScreenShareOptOutBanner,
} from './ui/dialogs/ScreenCaptureDialogs.js';
import { initSessionStorageService, SessionStorageBlockedError } from './services/SessionStorageService.js';
import {
  probeStorageCapacity,
  resolveStorageProbeBytes,
  type StorageProbeResult,
} from './services/StorageCapacityProbe.js';
import { showSessionRecoveryDialog } from './ui/dialogs/SessionRecoveryDialog.js';
import { showUnprovenContentDialog } from './ui/dialogs/UnprovenContentDialog.js';
import { showBootFailure } from './app/bootFailure.js';
import { preventBrowserSave } from './app/browserSaveShortcut.js';
import { detectUnsupportedBrowser, isInsideSafeExamBrowser } from './app/browserSupport.js';
import { canChangeTabLanguage, languagePolicyFor, syncLanguageSelector } from './app/examLanguageGuard.js';
import { examProblemIdOf } from './app/examBinding.js';
import {
  isExamPackageV2Enabled,
  isLegacyWritingEnabled,
  recordsSebEvidence,
  resolveExamTokenSpec,
} from './config/proofSpec.js';
import { closedTabPolicyFor, setupClosedTabsMenu, shouldClearScreenshotsWhenAllTabsClosed } from './app/closedTabs.js';
import { startNewSession } from './app/sessionStart.js';

// shared ライブラリのトレースログは dev サーバ時のみ有効化 (本番は no-op)。
setSharedDebug(import.meta.env.DEV);

// App モジュールからのインポート
import {
  showNotification,
  initializeLogViewer,
  updateProofStatus,
  showLanguageDescriptionInTerminal,
  handleTabChange,
  documentTitleFor,
  setupStaticEventListeners,
  showWelcomeScreen,
  hideWelcomeScreen,
  hasAcceptedTerms,
  markTermsAccepted,
  showTermsModal,
  handleTemplateImport,
} from './app/index.js';
import type { WelcomeScreen } from './ui/components/WelcomeScreen.js';

// i18n初期化（DOM翻訳を適用）
initDOMi18n();

// Safe Exam Browser (#1054 / ADR-0064 の Decision 4・5): 開く試験の問題パッケージが SEB を求めるかと、SEB の中かから
// 起動時に 1 回だけ決める (方針と同じく起動後に変えない = #646。ゲートで指定の違うファイルを選んだら読み込み直す)。
// SEB の中なら撮影・画面共有・フルスクリーンを省き (能力)、外なら警告して `sebAbsent` を記録する。
const insideSeb = isInsideSafeExamBrowser(
  navigator.userAgent,
  (window as { SafeExamBrowser?: unknown }).SafeExamBrowser
);
const sebMode: SebMode = decideSebMode(
  examRequiresSeb(editorLocation.examWorkspace, { acceptsV2: isExamPackageV2Enabled() }),
  insideSeb
);
// 別のページへ移る導線は、SEB 用の入口 (`/seb/…`) と SEB モードでは出さない (SEB には戻るボタンが無い)
const pageExitsAllowed = allowsPageExits(editorLocation.entryPrefix, sebMode);
setSebContract(sebMode, pageExitsAllowed);
if (!pageExitsAllowed) blockPageExits();

// 今のモードの表示 (#644): titlebar に現在モードの名前とアイコンを出すだけ (別モードへの切替メニューは持たない)。
renderModeBadge(mode);
// beta のビルドなら、その印と安定版へのリンクを titlebar に出す (#1103)
renderBetaNotice(pageExitsAllowed);
// SEB で受ける指定の試験を SEB の外で開いた: 締め出さず、常時の警告を出す (ADR-0008 の「止めない」)
if (sebMode === 'outside') showSebOutsideNotice();

// Monaco Editor の Worker 設定
configureMonacoWorkers();
defineMonacoThemes(monaco.editor);

/**
 * IndexedDB同期状態のUIを更新
 */
function updateSyncStatusUI(status: SyncStatus): void {
  const syncStatusItem = document.getElementById('sync-status-item');
  const syncStatusText = document.getElementById('sync-status');

  if (!syncStatusItem || !syncStatusText) return;

  // クラスをリセット
  syncStatusItem.classList.remove('synced', 'syncing', 'pending', 'degraded', 'failed');
  syncStatusItem.classList.add(status);
  // 状態契約: class と同じ値を data-state にも出す (E2E はこちらを読む)
  syncStatusItem.dataset.state = status;

  // テキストを更新
  const statusTexts: Record<SyncStatus, string> = {
    synced: t('statusBar.synced'),
    syncing: t('statusBar.syncing'),
    pending: t('statusBar.pending'),
    degraded: t('statusBar.degraded'),
    failed: t('statusBar.failed'),
  };
  syncStatusText.textContent = statusTexts[status];
}

// 利用規約関連の定数
const TERMS_ACCEPTED_KEY = 'typedcode-terms-accepted';

// DOM要素の取得
const editorContainer = document.getElementById('editor');
if (!editorContainer) {
  throw new Error('Editor container not found');
}

// エディタの初期化
const editor: MonacoEditor = monaco.editor.create(editorContainer, {
  value: '',
  language: 'c',
  theme: DARK_MONACO_THEME,
  automaticLayout: true,
  minimap: { enabled: true },
  fontSize: 14,
  lineNumbers: 'on',
  scrollBeyondLastLine: false,
  wordWrap: 'on',
  wrappingIndent: 'indent',
  // 外からの文字列のドロップは app-ui の attachExternalTextDrop が入れる (標準のドロップはコードを壊す。#1167)
  dropIntoEditor: { enabled: false },
});

// E2E テスト専用フック (dev ビルドのみ。本番では import.meta.env.DEV=false で除去される)。
// Copilot/Cursor や snippet 展開のように「1 つの編集でコード全体を一気に投入する」挙動を
// 再現するため、現在の選択位置に単一の executeEdits を適用する。通常のキー入力 API では
// Monaco が 1 文字ずつに分解してしまい、この一括投入経路を E2E で再現できないため用意する。
if (import.meta.env.DEV) {
  window.__tcTestInsertBlock = (text: string) => {
    const selection = editor.getSelection();
    if (!selection) return;
    editor.focus();
    editor.executeEdits('e2e-bulk-insert', [{ range: selection, text, forceMoveMarkers: true }]);
  };

  // Monaco が変更イベントに載せる編集の原因 (`detailedReasons`。公開の型に無い) を E2E が操作ごとに読むための参照 (#1139)。
  window.__tcTestEditor = editor;
}

// アプリケーションコンテキストの初期化
const ctx: AppContext = {
  // Monaco Editor
  editor,
  themeManager: new ThemeManager(editor),

  // Tab Management (後で初期化)
  tabManager: null,
  tabUIController: null,

  // Logging (後で初期化)
  logViewer: null,

  // Trackers
  trackers: {
    window: new WindowTracker(),
    visibility: new VisibilityTracker(),
    keystroke: new KeystrokeTracker(),
    mouse: new MouseTracker({ throttleMs: 100 }),
    network: new NetworkTracker(),
    environment: new EnvironmentTracker(),
    cursor: new CursorTracker({
      onCursorPositionUpdate: (lineNumber, column) => {
        const lineEl = document.getElementById('cursor-line');
        const colEl = document.getElementById('cursor-col');
        if (lineEl) lineEl.textContent = String(lineNumber);
        if (colEl) colEl.textContent = String(column);
      },
    }),
    operation: new OperationDetector(),
    findReplace: new FindReplaceTracker({
      isInternalContent: (text) => ctx.contentRegistry.isInternalContent(text),
      getActiveProof: () => ctx.tabManager?.getActiveProof() ?? null,
      record: (event) => ctx.eventRecorder?.record(event),
    }),
    screenshot: null, // 許可取得後に初期化
  },
  editorController: new EditorController({
    operationDetector: new OperationDetector(),
    compositionTracker: new CompositionTracker(),
    debug: import.meta.env.DEV,
  }),

  // Terminal & Execution
  terminal: null,
  codeExecution: new CodeExecutionController({ translate: (key, params) => t(`notifications.${key}`, params) }),
  runtime: new RuntimeManager(),

  // Recording
  eventRecorder: null,
  proofExporter: new ProofExporter(),

  // UI Dialogs & Controls
  processingDialog: new ProcessingDialog(),
  proofStatusDisplay: new ProofStatusDisplay(),
  settingsDropdown: new SettingsDropdown(),
  mainMenuDropdown: new MainMenuDropdown(),
  terminalPanel: new TerminalPanel(),
  problemPanel: new ProblemPanel(),
  fullscreenTracker: new FullscreenTracker(),

  // Flags
  skipBeforeUnload: false,
  skipUnloadConfirm: false,
  examMode,
  mode,
  classWorkspace: editorLocation.classWorkspace,
  examWorkspace: editorLocation.examWorkspace,
  // 作業スペースは URL の方針 (#646)、`/class` `/assignment` は #646 より前に読み込んだ問題の方針 (#645) を重ねる。
  // 試験は方針を持たない。SEB モードの能力 (#1054) をその上に重ねる
  capabilities: capabilitiesWithSeb(
    capabilitiesWithPolicy(
      mode,
      editorLocation.classWorkspace?.policy ?? (acceptsClassPolicy(mode) ? ClassPolicyStore.get() : null)
    ),
    sebMode,
    insideSeb
  ),

  // Welcome Screen
  welcomeScreen: null as WelcomeScreen | null,

  // Titlebar Clock
  titlebarClock: new TitlebarClock(),

  // Idle Timeout Manager
  idleTimeoutManager: null,

  // Session Content Registry (for internal paste detection)
  contentRegistry: new SessionContentRegistry(),
};

// E2E テスト専用フック (dev ビルドのみ。__tcTestInsertBlock と同じく本番では除去される)。
// DOM の状態契約 (data-*) と突き合わせるための内部状態の写しを返す。E2E の `expectConsistent()` が
// 両者の一致を確かめる (packages/editor/AGENTS.md「状態契約」)。
if (import.meta.env.DEV) {
  window.__tcTestSnapshot = () => buildTestSnapshot(ctx.tabManager, getAppState());

  // 改造クライアントの再現 (#718): アクティブタブに任意内容の templateInjection を記録し、
  // contentChange を記録せずにモデルを差し替える。自己申告の contentHash / contentLength は
  // content と整合させる (照合が再生に使われる content だけを見ることを E2E で確かめるため)。
  // EditorController を外している間の差し替えなので、内容変更のイベントは proof に載らない。
  window.__tcTestForgeTemplateInjection = async (content: string) => {
    const tab = ctx.tabManager?.getActiveTab();
    if (!tab) throw new Error('No active tab');
    const contentHash = await computeHash(content);
    await tab.typingProof.recordTemplateInjection({
      templateName: 'forged',
      templateHash: contentHash,
      filename: tab.filename,
      content,
      contentHash,
      contentLength: content.length,
      totalFilesInTemplate: 1,
      injectionSource: 'file_import',
    });
    ctx.editorController.detach();
    try {
      tab.model.setValue(content);
    } finally {
      ctx.editorController.attach(editor);
    }
  };

  // export の容量の測定 (#628) 専用: アクティブなタブのイベント列を水増しする (検証には通らない。devCapacityHook.ts)
  void import('./export/devCapacityHook.js').then((hook) => hook.installCapacityHook(() => ctx.tabManager));
}

// editor-assist 宣言 (ADR-0019): Monaco の解決済みオプションから支援機能の実効状態を
// environmentProbe (起動時ワンショット) に焼く。recordInitial より前に provider を設定する。
ctx.trackers.environment.setAssistDeclarationProvider(() => {
  const opts = editor.getOptions();
  const EO = monaco.editor.EditorOption;
  return buildEditorAssistDeclaration({
    quickSuggestions: opts.get(EO.quickSuggestions),
    suggestOnTriggerCharacters: opts.get(EO.suggestOnTriggerCharacters),
    // wordBasedSuggestions は IGlobalEditorOptions 所属で、実行時に実効値を読み出す API が
    // Monaco に無い。読めない値は捏造しない (graceful absence) — 明示設定する日が来たら
    // その設定値をここに渡す。
    wordBasedSuggestions: undefined,
    snippetSuggestions: opts.get(EO.snippetSuggestions),
    inlineSuggest: opts.get(EO.inlineSuggest),
    tabCompletion: opts.get(EO.tabCompletion),
    acceptSuggestionOnEnter: opts.get(EO.acceptSuggestionOnEnter),
    parameterHints: opts.get(EO.parameterHints),
    autoClosingBrackets: opts.get(EO.autoClosingBrackets),
    autoClosingQuotes: opts.get(EO.autoClosingQuotes),
    autoSurround: opts.get(EO.autoSurround),
    formatOnType: opts.get(EO.formatOnType),
    formatOnPaste: opts.get(EO.formatOnPaste),
  });
});

// 方針 (#645) が決める能力を状態契約に出す (E2E が入口と方針の組み合わせを見る)。
setCapabilityContract(ctx.capabilities);

// proof に生成時のモードを記録する (ADR-0011: 自己申告ラベル、全モード共通)。
ctx.proofExporter.setMode(ctx.mode);
// export 前認証の best-effort 化はモード能力で決まる (ADR-0006: exam のみ。サーバを critical path に置かない)。
ctx.proofExporter.setPreExportBestEffort(ctx.capabilities.preExportBestEffort);
// 提出前セルフレビュー (ADR-0022): 自分の過程を確認し任意の振り返りを残す (exam は off)。
ctx.proofExporter.setSelfReviewEnabled(ctx.capabilities.selfReview);
// 問題文の同梱 (#778): 授業・課題 (平文の問題を読み込むモード) だけ、問題を読み込んだタブの問題文を ZIP に入れる。
// 問題は filename キーで保存しているので ClassProblemStore を filename で引く。試験 (封印) と練習には入れない。
if (ctx.capabilities.problemPanel && !ctx.capabilities.sealedProblem) {
  ctx.proofExporter.setProblemStatementResolver((tab) => ClassProblemStore.get(tab.filename)?.statement ?? null);
}

// exam 固有のクロム (タブ追加/削除・左のダウンロードボタンの非表示、unify) は body.exam-mode が駆動する。
if (ctx.examMode) {
  document.body.classList.add('exam-mode');
}

// 救出 (#544 / ADR-0042): 証明ではない救出ファイルで、メモリ上の最新のコードと記録を出す。
// 保存先・認証・PoSW の排出のどれも待たない (それらが壊れているときに押すボタンなので)。
// 導線は設定メニュー (#rescue-download-btn) と問題パネル (#problem-rescue-btn)。
// #779 でダウンロードをメニューの無い 1 ボタンにしたので、設定メニューへ移した
let rescueExporter: RescueExporter | null = null;
function rescueCode(): void {
  const tabManager = ctx.tabManager;
  if (!tabManager) return;
  rescueExporter ??= createRescueExporter(tabManager, { mode: ctx.mode, notify: showNotification });
  void rescueExporter.rescueAll();
}
document.getElementById('rescue-download-btn')?.addEventListener('click', () => {
  ctx.settingsDropdown.close();
  // 設定メニューは項目をタブの有無で無効にしないので、ここで知らせて戻る
  if (!ctx.tabManager?.hasAnyTabs()) {
    showNotification(t('export.noTabs'));
    return;
  }
  rescueCode();
});

// 問題表示モード (exam / class / assignment): 問題パネルを配線する。Monaco は automaticLayout: true
// なのでパネル出現に伴う再レイアウトは自動。class/assignment は封印なしの平文配布 (ADR-0014/0015)。
if (ctx.capabilities.problemPanel) {
  // 問題パネルのトグルボタン (左 Activity Bar) を出すための CSS フック。
  document.body.classList.add('has-problem-panel');
  // ProblemPanel.initialize() がリサイズ/クローズ/トグルを内部で配線する。
  // **パネルはここでは開かない** — 問題が読み込まれた時だけ開く (ADR-0015。授業で未読込なのに
  // exam の見た目で出る不具合を解消)。見出しはモードに合わせる (試験/授業/課題)。
  if (ctx.problemPanel.initialize()) {
    ctx.problemPanel.setTitle(t(`feature.${ctx.mode}`));
  }
  // 提出用ログのダウンロード導線 (全タブ ZIP = 証明 + コード)。提出は Moodle で行うため
  // TypedCode 側に「提出」操作は持たない。exam では unify で左のダウンロードボタン (#download-btn) を隠し一本化する。
  document.getElementById('download-log-btn')?.addEventListener('click', () => {
    void ctx.proofExporter.exportAllTabsAsZip();
  });
  document.getElementById('problem-rescue-btn')?.addEventListener('click', () => {
    rescueCode();
  });
}

// 「問題を読み込む」: 平文 `.tcclass` をいつでも取り込める (ADR-0015)。練習 (`/`) にも出す (#646。問題は配布物の
// 作業スペースで開くので、練習に問題パネルは要らない)。exam は封印ゲートで入るので出さない (sealedProblem で判別)。
if (!ctx.capabilities.sealedProblem) {
  document.body.classList.add('can-load-problem');
  document.getElementById('load-problem-btn')?.addEventListener('click', () => {
    void runClassLoad(ctx);
  });
}

// ========================================
// 初期化オーバーレイ
// ========================================

const initOverlay = document.getElementById('init-overlay');
const initMessage = initOverlay?.querySelector('.init-message');

function updateInitMessage(message: string): void {
  if (initMessage) {
    initMessage.textContent = message;
  }
}

function hideInitOverlay(): void {
  if (initOverlay) {
    initOverlay.classList.add('hidden');
    setTimeout(() => initOverlay.remove(), 300);
  }
}

// ========================================
// 初期化処理
// ========================================

async function initializeDeviceInfo(): Promise<{
  fingerprintHash: string;
  fingerprintComponents: Awaited<ReturnType<typeof Fingerprint.collectComponents>>;
}> {
  updateInitMessage(t('notifications.gettingDeviceInfo'));
  // 旧版が書いた端末 ID を消す (収集は #412 でやめた)
  removeLegacyDeviceId();
  const fingerprintComponents = await Fingerprint.collectComponents();
  const fingerprintHash = await Fingerprint.generate();
  return { fingerprintHash, fingerprintComponents };
}

/**
 * TabManager と関連 UI/コールバックの配線を行う。
 * recoverySessionId が渡された場合は IndexedDB からのセッション復旧として読み込む。
 * 通常初期化と復旧で配線を共有する (分岐をコピペすると #141 のような配線漏れが再発する)。
 */
async function initializeTabManager(
  fingerprintHash: string,
  fingerprintComponents: Awaited<ReturnType<typeof Fingerprint.collectComponents>>,
  recoverySessionId?: string
): Promise<boolean> {
  ctx.tabManager = new TabManager(ctx.editor);
  // 言語変更の境界。新しく選べない言語 (#953。全モード) と試験の許可言語 (#727) を、UI の選択肢を
  // 経ない変更もここで止める
  ctx.tabManager.setLanguageGuard((tab, language) => canChangeTabLanguage(languagePolicyFor(ctx), tab, language));
  // 閉じたタブは残して「閉じたタブ」から開き直せるようにする (#317)。exam だけ従来どおり削除する
  ctx.tabManager.setClosedTabPolicy(closedTabPolicyFor(ctx.mode));
  // typing-proof@1 のタブの root に束縛する mode (#935)。タブを作るより前に渡す
  ctx.tabManager.setProofMode(ctx.mode);

  const editorTabsContainer = document.getElementById('editor-tabs');
  if (editorTabsContainer) {
    ctx.tabUIController = new TabUIController({
      container: editorTabsContainer,
      tabManager: ctx.tabManager,
      basePath: import.meta.env.BASE_URL,
    });
  }

  // 閉じるタブで描いているスケッチ (#1295) は止める。タブがまだあるうちに止めて、aborted をそのタブに記録する
  ctx.tabManager.setOnTabClosing((tabId) => stopSketch(ctx.codeExecution, tabId));

  // ProofExporterの初期化
  ctx.proofExporter.setTabManager(ctx.tabManager);
  ctx.proofExporter.setProcessingDialog(ctx.processingDialog);
  ctx.proofExporter.setCallbacks({ onNotification: showNotification, onProofChanged: () => updateProofStatus(ctx) });
  if (ctx.trackers.screenshot) {
    ctx.proofExporter.setScreenshotTracker(ctx.trackers.screenshot);
  }

  // ProofStatusDisplay はアクティブなタブの proof を読む。読むのは events を走査しない getRecordingStatus だけで、
  // 種別の集計 (getStats) は打鍵のたびの更新では呼ばない (#1080)
  ctx.proofStatusDisplay.setProofSource(() => ctx.tabManager?.getActiveProof() ?? null);

  ctx.proofStatusDisplay.setSnapshotCallback(
    // EventRecorder を通して記録する。IndexedDB へは他のイベントと同じく確定の通知で確定順に append される (#873 / #877)
    (content) => ctx.eventRecorder?.recordContentSnapshot(content) ?? Promise.reject(new Error('No active proof')),
    () => ctx.editor.getValue()
  );

  // proof が変わったら (EventRecorder を通らない直接の記録を含む) ステータスバーを追従させる (#521)。
  // 非アクティブなタブの変化でも呼ばれるが、update はアクティブなタブを読むので害は無く、
  // タブ 0 本では proof が無い (null) ので reset 後の表示を上書きしない。
  ctx.tabManager.setOnProofChange(() => updateProofStatus(ctx));

  // タブ変更コールバックを設定
  ctx.tabManager.setOnTabChange((tab, previousTab) => {
    console.log('[TypedCode] Tab switched:', previousTab?.filename, '->', tab.filename);
    handleTabChange(ctx, tab);

    // ScreenshotTrackerのstartTimeを新しいタブのTypingProofに合わせて更新
    if (ctx.trackers.screenshot) {
      ctx.trackers.screenshot.setProofStartTime(tab.typingProof.startTime);
    }
  });

  ctx.tabManager.setOnTabUpdate(() => {
    ctx.tabUIController?.updateUI();
    const activeTab = ctx.tabManager?.getActiveTab();
    if (activeTab) {
      document.title = documentTitleFor(activeTab);
    }
    // 一緒にコンパイルするタブ (#713) の数と押せるかは、ほかのタブの改名・言語の変更・閉じるでも変わる
    ctx.programSourcesButton?.refresh();
    // 閉じたタブの授業の生成物を捨てる (ADR-0715)
    ctx.classRunFiles?.refresh();
  });

  ctx.tabManager.setOnVerification(() => {
    ctx.tabUIController?.updateUI();
  });

  // 同期状態変更コールバックを設定
  ctx.tabManager.setOnSyncStatusChange((status: SyncStatus) => {
    updateSyncStatusUI(status);
  });

  // 保存が容量切れで失敗したら救出を勧める (#626)。セッション中 1 回だけ (TabManager が抑える)。
  // 同期状態の表示 (degraded / failed) はそのまま
  ctx.tabManager.setOnStorageFull(() => {
    showNotification(t('notifications.storageFull'), 'storage-full');
  });

  let initialized: boolean;
  if (recoverySessionId) {
    // セッション復旧モード: IndexedDBからタブを読み込む
    updateInitMessage(t('sessionRecovery.resuming'));
    initialized = await ctx.tabManager.loadFromIndexedDB(recoverySessionId, fingerprintHash, fingerprintComponents);
  } else {
    updateInitMessage(t('notifications.initializingEditor'));
    initialized = await ctx.tabManager.initialize(fingerprintHash, fingerprintComponents);
  }

  // ContentRegistryに全タブのコンテンツ取得コールバックを設定
  // これにより、ペースト時に全タブのコンテンツから内部ペーストを判定できる
  ctx.contentRegistry.setGetAllContentsCallback(() => {
    const tabs = ctx.tabManager?.getAllTabs() ?? [];
    return tabs.map((tab) => tab.model.getValue());
  });

  return initialized;
}

function initializeEventRecorder(): void {
  ctx.eventRecorder = new EventRecorder({
    tabManager: ctx.tabManager!,
    getLogViewer: () => ctx.logViewer,
    onStatusUpdate: () => updateProofStatus(ctx),
    onError: (msg) => showNotification(msg),
    getTermsAcceptedEvent: buildTermsAcceptedEvent,
    probeEnvironment: () => ctx.trackers.environment.probe('start'),
  });
  ctx.eventRecorder.setInitialized(true);

  // 後から作ったタブに起動時ワンショットを流し直す (#405)。ここより前 (Phase 4 まで) に作られた
  // タブ (casual の既定タブ・exam の開封タブ・復元タブ) は対象外で、従来どおり Phase 5 / 5.5 の
  // recordToAllTabs と起動時の recordTermsAcceptance で載る (二重に載らない)。
  ctx.tabManager!.setOnTabCreated((tab) => {
    void ctx.eventRecorder?.recordSessionSnapshotTo(tab);
  });

  // 閉じたタブの記録中イベントが片付いてから、行を書き / 消して PoSW Worker を終了する (#342。append の完了は TabManager が別に待つ = #877)
  ctx.tabManager!.setTabSettleBarrier((tabId) => ctx.eventRecorder?.whenTabSettled(tabId) ?? Promise.resolve());
}

function initializeIdleTimeoutManager(): void {
  // 開発モードでは短いタイムアウトでテスト可能
  const DEBUG_MODE = import.meta.env.DEV && false; // 必要に応じてtrueに変更

  ctx.idleTimeoutManager = new IdleTimeoutManager({
    idleTimeoutMs: DEBUG_MODE ? 10 * 1000 : 60 * 60 * 1000, // 10秒 vs 1時間
    warningTimeoutMs: DEBUG_MODE ? 30 * 1000 : 5 * 60 * 1000, // 30秒 vs 5分
  });

  // UIコールバック設定
  ctx.idleTimeoutManager.setUICallbacks({
    showWarningDialog: () => showIdleWarningDialog(DEBUG_MODE ? 30 * 1000 : 5 * 60 * 1000),
    showSuspendedOverlay: () =>
      showIdleSuspendedOverlay(() => {
        ctx.idleTimeoutManager?.resume();
      }),
    hideSuspendedOverlay: hideIdleSuspendedOverlay,
  });

  // 記録制御コールバック設定
  ctx.idleTimeoutManager.setCallbacks({
    onSuspend: () => {
      // 記録を一時停止
      ctx.eventRecorder?.setEnabled(false);
      // スクリーンショット撮影を停止
      ctx.trackers.screenshot?.setCaptureEnabled(false);
      // エディタを read-only にして「記録されない編集」を防ぐ。記録停止中に打鍵されると
      // content replay が最終内容と一致せず proof が無効化されるため (overlay の裏で打てる穴を塞ぐ)。
      editor.updateOptions({ readOnly: true });
      console.log('[TypedCode] Recording suspended due to idle timeout');
    },
    onResume: () => {
      // 記録を再開
      ctx.eventRecorder?.setEnabled(true);
      // エディタの編集を再開
      editor.updateOptions({ readOnly: false });
      // スクリーンショット撮影を再開（タブがある場合のみ）
      if (ctx.tabManager?.hasAnyTabs()) {
        ctx.trackers.screenshot?.setCaptureEnabled(true);
      }
      console.log('[TypedCode] Recording resumed');
    },
    onStateChange: (state) => {
      console.log('[TypedCode] Idle state changed:', state);
    },
  });

  console.log('[TypedCode] IdleTimeoutManager initialized');
}

function initializeTerminal(): void {
  ctx.settingsDropdown.initialize({
    buttonId: 'settings-btn',
    dropdownId: 'settings-dropdown',
  });

  ctx.mainMenuDropdown.initialize({
    buttonId: 'main-menu-btn',
    dropdownId: 'main-menu-dropdown',
  });

  // メインメニューのイベントハンドラー
  const newFileBtn = document.getElementById('new-file-btn');
  newFileBtn?.addEventListener('click', async () => {
    ctx.mainMenuDropdown.close();
    if (ctx.capabilities.tabLock) return; // タブ固定モード (試験) では新規ファイル不可 (ADR-0010/0011)
    if (!ctx.tabManager) return;

    if (isTurnstileConfigured()) {
      showNotification(t('notifications.authRunning'));
    }

    const num = ctx.tabUIController?.getNextUntitledNumber() ?? 1;
    const newTab = await ctx.tabManager.createTab(`Untitled-${num}`, 'c', '');

    if (!newTab) {
      showNotification(t('notifications.authFailed'));
      return;
    }

    await ctx.tabManager.switchTab(newTab.id);
    showNotification(t('notifications.newTabCreated'));
  });

  // テンプレートインポートボタン
  const importTemplateBtn = document.getElementById('import-template-btn');
  importTemplateBtn?.addEventListener('click', async () => {
    ctx.mainMenuDropdown.close();
    if (!ctx.tabManager) return;

    try {
      await handleTemplateImport(ctx);
    } catch (error) {
      console.error('[TemplateImport] Error:', error);
      showNotification(t('template.error'));
    }
  });

  // 閉じたタブの一覧と開き直し (#317。exam では項目を出さない)
  setupClosedTabsMenu(ctx, {
    notify: showNotification,
    afterReopen: () => {
      initializeLogViewer(ctx);
      notifyRestoreDivergences();
    },
  });

  const themeToggleBtn = document.getElementById('theme-toggle-btn');
  if (themeToggleBtn) {
    const updateThemeIcon = (): void => {
      const icon = themeToggleBtn.querySelector('i');
      if (icon) {
        icon.className = ctx.themeManager.isLight() ? 'fas fa-sun' : 'fas fa-moon';
      }
    };

    themeToggleBtn.addEventListener('click', () => {
      ctx.themeManager.toggle();
      updateThemeIcon();
      ctx.settingsDropdown.close();
    });

    updateThemeIcon();
  }

  // 言語切り替えボタン
  const languageToggleBtn = document.getElementById('language-toggle-btn');
  const currentLanguageLabel = document.getElementById('current-language-label');
  if (languageToggleBtn && currentLanguageLabel) {
    // 現在の言語を表示
    const i18n = getI18n();
    currentLanguageLabel.textContent = i18n.getLocaleDisplayName(i18n.getLocale());

    languageToggleBtn.addEventListener('click', () => {
      const currentLocale = i18n.getLocale();
      const newLocale = currentLocale === 'ja' ? 'en' : 'ja';
      // リロードしても同じセッションが続く (切替前に sessionStorage へ保存される) ので、離脱確認は出さない (#445)
      ctx.skipUnloadConfirm = true;
      i18n.setLocale(newLocale);
      ctx.settingsDropdown.close();
      window.location.reload();
    });
  }

  // About ボタン
  const aboutBtn = document.getElementById('about-btn');
  if (aboutBtn) {
    aboutBtn.addEventListener('click', () => {
      ctx.settingsDropdown.close();
      showAboutDialog(getI18n(), { returnFocusTo: document.getElementById('settings-btn') });
    });
  }

  ctx.terminalPanel.initialize({
    panelId: 'terminal-panel',
    toggleButtonId: 'toggle-terminal-btn',
    closeButtonId: 'close-terminal-btn',
    resetButtonId: 'reset-runtime-btn',
    resizeHandleId: 'terminal-resize-handle',
    workbenchUpperSelector: '.workbench-upper',
    workbenchSelector: '.workbench',
    onFit: () => ctx.terminal?.fit(),
    // 描画の場所はパネルの中にあるので、パネルを閉じたらスケッチも止める (見えないまま描き続けない。#1295)
    onVisibilityChange: (visible) => {
      if (!visible) stopSketch(ctx.codeExecution);
    },
    onResetRuntime: async () => {
      const activeTab = ctx.tabManager?.getActiveTab();
      if (activeTab && (activeTab.language === 'c' || activeTab.language === 'cpp')) {
        ctx.terminal?.writeInfo(t('terminal.runtimeResetting') + '\n');
        try {
          await ctx.runtime.resetCRuntime();
          ctx.terminal?.writeSuccess(t('terminal.runtimeResetComplete') + '\n');
          ctx.runtime.updateIndicator(activeTab.language);
        } catch (error) {
          ctx.terminal?.writeError(`Reset failed: ${error}\n`);
        }
      } else {
        ctx.terminal?.writeInfo('No runtime reset needed for this language.\n');
      }
    },
  });

  const xtermContainer = document.getElementById('xterm-container');
  if (xtermContainer) {
    ctx.terminal = new CTerminal(xtermContainer);

    const initialTab = ctx.tabManager?.getActiveTab();
    const initialLanguage = initialTab?.language ?? 'c';
    showLanguageDescriptionInTerminal(ctx, initialLanguage);
    ctx.runtime.updateIndicator(initialLanguage);

    ctx.terminal.setInputCallback((input: string) => {
      ctx.eventRecorder?.record({
        type: 'terminalInput',
        description: `${t('events.terminalInput')}: ${input}`,
      });
    });

    // 「入力終了」(#707): stdin を読めるあいだだけ出し、押すと残りの行を確定してから EOF を送る
    const stdinEofBtn = document.getElementById('stdin-eof-btn') as HTMLButtonElement | null;
    if (stdinEofBtn) {
      const terminal = ctx.terminal;
      terminal.setStdinStateListener((state) => {
        stdinEofBtn.hidden = state !== 'open';
      });
      stdinEofBtn.addEventListener('click', () => {
        terminal.endInput();
        terminal.focus();
      });
    }
  }

  // プログラムの引数 (#712): アクティブなタブの引数を編集する。タブの切替・言語の変更で refresh する
  const runArgsBtn = document.getElementById('run-args-btn') as HTMLButtonElement | null;
  if (runArgsBtn) {
    ctx.runArgsButton = new RunArgsButton(runArgsBtn, {
      getActiveTab: () => ctx.tabManager?.getActiveTab() ?? null,
    });
  }
}

/**
 * 授業・課題の教材を実行に渡すもの (ADR-0715 / #1257)。タブの ID から問題を引き (結び付けの無い前からのタブは
 * ファイル名から)、その問題の教材の中身をこの作業スペースの IndexedDB から読む
 */
function createClassRunFiles(): ClassRunFiles {
  const tabOf = (tab: TabState | null) => (tab ? { id: tab.id, filename: tab.filename, language: tab.language } : null);
  return new ClassRunFiles({
    materialsOfTab: (tab) => ClassProblemStore.materialsOfTab(tab),
    readMaterial: (sha256) => ClassMaterialStore.get(sha256),
    getTab: (tabId) => tabOf(ctx.tabManager?.getTab(tabId) ?? null),
    getActiveTab: () => tabOf(ctx.tabManager?.getActiveTab() ?? null),
  });
}

function initializeCodeExecution(): void {
  const runCodeBtn = document.getElementById('run-code-btn');
  const stopCodeBtn = document.getElementById('stop-code-btn');
  const clangLoadingRoot = document.getElementById('clang-loading-overlay');
  // C / C++ の読み込みの表示 (#1069)。取得の進み具合と、取得に失敗したときの「再試行 / 編集に戻る」
  let retryClangRun: (() => void) | null = null;
  const clangLoading = clangLoadingRoot
    ? new ClangLoadingOverlay(clangLoadingRoot, {
        translate: (key, params) => t(`clangDialog.${key}`, params),
        onRetry: () => retryClangRun?.(),
        onBack: () => ctx.editor.focus(),
      })
    : null;

  // マーカーは表示中のタブではなく run を始めたタブのモデルに付ける・消す (#741)
  const setModelMarkers = (model: monaco.editor.ITextModel, owner: string, markers: ExecutionMarker[]): void => {
    monaco.editor.setModelMarkers(
      model,
      owner,
      markers.map((marker) => ({
        ...marker,
        severity:
          marker.severity === 'error'
            ? monaco.MarkerSeverity.Error
            : marker.severity === 'warning'
              ? monaco.MarkerSeverity.Warning
              : monaco.MarkerSeverity.Info,
      }))
    );
  };

  // 入力ファイルと生成物 (#705)。自由利用だけで、無ければボタンを出さず、実行にも渡さない (従来の実行のまま)
  const runFiles = ctx.capabilities.runFiles ? new RunFiles() : null;
  const runFilesBtn = document.getElementById('run-files-btn') as HTMLButtonElement | null;
  if (runFiles && runFilesBtn) {
    new RunFilesButton(runFilesBtn, {
      files: runFiles,
      getActiveLanguage: () => ctx.tabManager?.getActiveTab()?.language ?? null,
      download: downloadBlobAsFile,
    });
  }

  // 授業・課題の教材 (ADR-0715 / #1257)。配布物の作業スペースだけ (教材は作業スペースの IndexedDB にしか無い)。
  // アクティブなタブの問題に教材があるときだけボタンを出し、教材の無い問題の実行は従来のまま
  const classRunFiles = editorLocation.classWorkspace ? createClassRunFiles() : null;
  ctx.classRunFiles = classRunFiles ?? undefined;
  // 提出 ZIP の教材の一覧と生成物 (#1258)。教材と同じ引き方でタブの問題を決め、問題の教材と最後の実行の生成物を渡す。
  // 教材のある問題のタブが無ければ export は何も足さない
  if (classRunFiles && editorLocation.classWorkspace) {
    const { classId } = editorLocation.classWorkspace;
    ctx.proofExporter.setClassAttachmentResolver((tab) => {
      const problemId = ClassProblemStore.problemOfTab(tab);
      if (!problemId) return null;
      const materials = ClassProblemStore.materialsOf(problemId);
      return { classId, problemId, materials, run: classRunFiles.exportedRunOf(tab.id) };
    });
  }
  if (classRunFiles && runFilesBtn) {
    new RunFilesButton(runFilesBtn, {
      files: classRunFiles,
      getActiveLanguage: () => ctx.tabManager?.getActiveTab()?.language ?? null,
      download: downloadBlobAsFile,
    });
  }

  // 一緒にコンパイルするファイル (#713)。自由利用だけで、それ以外ではボタンを出さず、実行は単一ファイルのまま
  const programSourcesBtn = document.getElementById('program-sources-btn') as HTMLButtonElement | null;
  if (ctx.capabilities.programSources && programSourcesBtn) {
    ctx.programSourcesButton = new ProgramSourcesButton(programSourcesBtn, {
      getActiveTab: () => ctx.tabManager?.getActiveTab() ?? null,
      getAllTabs: () => ctx.tabManager?.getAllTabs() ?? [],
    });
  }

  ctx.codeExecution.setTerminal(ctx.terminal!);
  // p5.js の描画の場所 (#1295)。自由利用だけで、それ以外では渡さない (実行の経路ごと無い)
  const drawingPanel = ctx.capabilities.sketch
    ? DrawingPanel.fromDocument({
        onClose: () => stopSketch(ctx.codeExecution),
        onSaveImage: async () => {
          const ownerTabId = ctx.codeExecution.runningTarget?.ownerTabId;
          const owner = ownerTabId ? ctx.tabManager?.getTab(ownerTabId) : null;
          if (!sketch || !owner) return;
          await saveSketchImage(tabDisplayParts(owner).name, {
            requestImage: () => sketch.saveImage(),
            download: downloadBlobAsFile,
            notify: showNotification,
          });
        },
        // 再実行では隠して出すのが同じフレームに収まり、ターミナルの ResizeObserver が鳴らない
        onToggle: () => ctx.terminal?.fit(),
      })
    : null;
  // save() と saveCanvas() (#1297) は、保存の代わりにボタンの案内を出す
  const sketch =
    drawingPanel && new P5Executor(drawingPanel, () => ctx.terminal?.writeInfo(`${t('drawing.saveUnsupported')}\n`));
  if (sketch) ctx.codeExecution.setSketchExecutor(sketch);
  // 試験の許可言語 (#727): 実行開始の境界。復元や直接の状態変更で非許可の言語になったタブも止める
  ctx.codeExecution.setLanguageGate((language) => {
    const activeTab = ctx.tabManager?.getActiveTab();
    return activeTab ? languagePolicyFor(ctx).isAllowed(activeTab, language) : false;
  });
  ctx.codeExecution.setCallbacks({
    onRunStart: (ownerTabId) => {
      runCodeBtn?.classList.add('running');
      stopCodeBtn?.classList.remove('hidden');
      ctx.terminalPanel.show();
      runFiles?.beginRun();
      // 授業の生成物はタブごと。始めたタブの前の生成物だけを捨てる (ADR-0715)。controller は run の開始の await より前に
      // ここを呼ぶので、タブの今の中身が run に渡したコード。提出 ZIP の一覧が、生成物を出したソースの版を示すのに使う (#1258)
      const owner = ownerTabId ? ctx.tabManager?.getTab(ownerTabId) : null;
      classRunFiles?.beginRun(ownerTabId, owner?.model.getValue() ?? '');
    },
    onRunEnd: () => {
      runCodeBtn?.classList.remove('running');
      stopCodeBtn?.classList.add('hidden');
    },
    onNotification: showNotification,
    onRuntimeStatusChange: (language, state) => {
      ctx.runtime.setStatus(language, state);
      const currentLanguage = (document.getElementById('language-selector') as HTMLSelectElement)?.value;
      if (currentLanguage === language || (language === 'c' && currentLanguage === 'cpp')) {
        ctx.runtime.updateIndicator(currentLanguage);
      }
    },
    onShowClangLoading: () => clangLoading?.show(),
    onHideClangLoading: () => clangLoading?.hide(),
    onClangProgress: (progress) => clangLoading?.update(progress),
    // 取得の失敗 (#1069): 表示を失敗の選択に切り替える。再試行は run を始めたタブの今のコードで新しい run を始める
    // (取得に失敗した run は start / result を記録して終わっている。通常の「実行」と同じ経路)
    onClangFetchFailed: (failure, ownerTabId) => {
      retryClangRun = () => {
        const owner = ownerTabId ? ctx.tabManager?.getTab(ownerTabId) : null;
        // run を始めなかった (一緒にコンパイルするファイルの名前で断った。#713) ときは、表示を残さない
        if (owner) void runTab(owner).then((started) => started || clangLoading?.hide());
        else clangLoading?.hide();
      };
      clangLoading?.showFetchFailure(failure);
    },
    // 記録先は表示中のタブではなく、run を始めたタブ (#698)
    onRecordEvent: (event, ownerTabId) => recordToOwnerTab(ctx.eventRecorder, event, ownerTabId),
    // マーカーの付け先は controller が決めたタブ: 単一ファイルの run は所有タブ、複数のソースの run (#713) は診断の
    // ファイルのタブ (開始時に固定した「ファイル名 → タブ」の表)。消すのは開始時に、所有タブと選んだファイルのタブ
    onShowErrors: (errors, tabId) => showErrorsInOwnerTab(ctx.tabManager, tabId, errors, setModelMarkers),
    onClearErrors: (tabId) => clearErrorsInOwnerTab(ctx.tabManager, tabId, setModelMarkers),
    // 生成物 (#705)。proof には記録しない
    onOutputFiles: (output, ownerTabId) => {
      const owner = ownerTabId ? ctx.tabManager?.getTab(ownerTabId) : null;
      runFiles?.receiveOutput(output, { tabId: ownerTabId, tabName: owner ? tabFullFilename(owner) : null });
      classRunFiles?.receiveOutput(output, { tabId: ownerTabId, tabName: owner ? tabFullFilename(owner) : null });
      const message = runOutputMessage(output);
      if (message) ctx.terminal?.writeInfo(`${message}\n`);
    },
  });

  // 「実行」・Ctrl+Enter・取得の失敗の再試行 (#1069) はどれもここを通る (同じタブなら同じ集合 = #713 で走る)。
  // run を始める前に断ったときだけ false
  const runTab = async (tab: TabState): Promise<boolean> => {
    let inputFiles = runFiles?.inputFilesFor(tab.language);
    // 授業の教材 (ADR-0715)。実行のたびに IndexedDB から読み、SHA-256 を確かめる。読めない・合わない教材があれば
    // 実行せずに理由を知らせる (教材なしで走らせて、プログラムの失敗に見せない)。何も記録しない
    if (classRunFiles) {
      const prepared = await prepareClassRun(classRunFiles, tab, (issues) =>
        showNotification(classMaterialsUnavailableMessage(issues), 'class-materials-unavailable')
      );
      if (!prepared) return false;
      inputFiles = prepared.inputFiles;
    }
    // 一緒にコンパイルするファイル (#713)。自由利用だけ。開始時に今あるタブを引き直して名前と内容を写す
    // (controller がさらに複製して固定する)。名前の検査に引っかかったら run を始めずに通知し、何も記録しない
    let program: ExecutionProgram | undefined;
    if (ctx.capabilities.programSources) {
      const resolution = resolveProgramSources(
        tab,
        ProgramSourcesStore.get(tab.id),
        (id) => ctx.tabManager?.getTab(id),
        inputFiles?.map(({ path }) => path)
      );
      if (resolution.kind === 'rejected') {
        showNotification(programSourcesIssueMessage(resolution.issues[0]!), 'program-sources-rejected');
        return false;
      }
      if (resolution.kind === 'program') program = resolution.program;
    }
    // 描き続けているスケッチ (#1295) は自分では終わらないので、断らずに止めてから次の run を始める
    stopSketch(ctx.codeExecution);
    await ctx.codeExecution.run({
      language: tab.language,
      filename: tab.filename,
      code: tab.model.getValue(),
      ownerTabId: tab.id,
      // プログラムの引数 (#712)。実行の入力で proof には記録しない。controller が開始時に複製して固定する
      args: RunArgsStore.get(tab.id),
      // 入力ファイル (#705)。これも proof には記録せず、controller が開始時に中身ごと複製して固定する
      inputFiles,
      // 一緒にコンパイルするファイル (#713)。記録は入口 (このタブ) の start の sources だけ
      ...(program ? { program } : {}),
    });
    return true;
  };

  const handleRunCode = async (): Promise<void> => {
    const activeTab = ctx.tabManager?.getActiveTab();
    if (!activeTab) {
      showNotification(t('notifications.noActiveTab'));
      return;
    }
    await runTab(activeTab);
  };

  const handleStopCode = (): void => {
    ctx.codeExecution.abort();
  };

  runCodeBtn?.addEventListener('click', () => void handleRunCode());
  stopCodeBtn?.addEventListener('click', handleStopCode);

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && e.key === 'Enter') {
      e.preventDefault();
      void handleRunCode();
    }
  });

  // LogViewerPanelの初期化
  new LogViewerPanel({
    getLogViewer: () => ctx.logViewer,
    editorContainer: editorContainer!,
    toggleButtonId: 'toggle-log-btn',
    closeButtonId: 'close-log-btn',
    resizeHandleId: 'log-resize-handle',
    panelId: 'log-viewer',
    eventCountSelector: '.status-item[title="Total events recorded"]',
  });

  const copyCodeBtn = document.getElementById('copy-code-btn');
  copyCodeBtn?.addEventListener('click', async () => {
    try {
      const code = ctx.editor.getValue();
      await navigator.clipboard.writeText(code);
      copyCodeBtn.classList.add('copied');
      showNotification(t('notifications.codeCopied'));
      setTimeout(() => copyCodeBtn.classList.remove('copied'), 2000);
    } catch (error) {
      console.error('[TypedCode] Copy failed:', error);
      showNotification(t('notifications.copyFailed'));
    }
  });
}

/**
 * localStorage の利用規約同意から termsAccepted イベントを組み立てる (同意が無い・壊れていれば null)。
 * 起動時の recordTermsAcceptance と、後から作ったタブへの流し直し (#405) で共用する。
 */
function buildTermsAcceptedEvent(): RecordEventInput | null {
  const termsData = localStorage.getItem(TERMS_ACCEPTED_KEY);
  if (!termsData) return null;

  try {
    const parsed = JSON.parse(termsData);
    return {
      type: 'termsAccepted',
      data: {
        version: parsed.version,
        timestamp: parsed.timestamp,
        agreedAt: parsed.agreedAt,
      },
      description: `Terms v${parsed.version} accepted`,
    };
  } catch (err) {
    console.error('[TypedCode] Failed to parse terms data:', err);
    return null;
  }
}

/**
 * 練習 (casual) の規約の通知 (#644)。「OK」か、通知から開いた規約モーダルでの同意で閉じたら、
 * 同意フラグを書き (モーダル経由なら handleAgree が書き済み)、開いている全タブに termsAccepted を記録する。
 * フラグを書くのと記録を同じ同期区間で行うので、この後に作るタブには #405 の流し直しで載り、二重にならない。
 *
 * 通知の文言どおり「利用を開始したら同意」なので、通知を押さずに書き始めたときも、最初の入力で同意として閉じる (#908)。
 * EditorController の変更前コールバックは、その入力の contentChange を記録するより先に同期で呼ばれ、
 * recordTermsAcceptedToAllTabs も各タブの recordEvent を同期で呼ぶので、どのタブでも termsAccepted が
 * 最初の contentChange より前に並ぶ。
 */
function showCasualTermsNotice(): void {
  const editorController = ctx.editorController;
  const notice = showTermsNotice({
    openTerms: showTermsModal,
    onAccepted: () => {
      editorController.setBeforeChangeCallback(null);
      if (!hasAcceptedTerms()) markTermsAccepted();
      void ctx.eventRecorder?.recordTermsAcceptedToAllTabs();
    },
  });
  if (notice) {
    editorController.setBeforeChangeCallback(() => notice.accept());
  }
}

function recordTermsAcceptance(): void {
  const activeProofForTerms = ctx.tabManager?.getActiveProof();
  if (!activeProofForTerms) return;

  const termsEvent = buildTermsAcceptedEvent();
  if (!termsEvent) return;

  const hasTermsEvent = activeProofForTerms.events.some((e: { type: string }) => e.type === 'termsAccepted');
  if (!hasTermsEvent) {
    activeProofForTerms
      .recordEvent(termsEvent)
      .then(() => {
        console.log('[TypedCode] Terms acceptance recorded to hash chain');
        ctx.tabManager?.saveToStorage();
      })
      .catch((err: unknown) => {
        console.error('[TypedCode] Failed to record terms acceptance:', err);
      });
  }
}

// ========================================
// 試験モード (ADR-0006) の解錠フロー
// ========================================

/** 開始ゲートに、いまの作業スペースと、ファイルを選んだときの行き先を渡す (#889)。 */
function examGatePlace(appCtx: AppContext): ExamGatePlace {
  const workspace = appCtx.examWorkspace;
  return {
    workspace,
    keep: (picked) => {
      if (!workspace) return;
      PendingExamPackageStore.put(workspace.namespace, picked);
      // SEB の指定が起動時の判定 (`sebMode`) と違うファイルを、この作業スペースの URL を直に開いたゲートで選んだ (#1054)。
      // 能力は起動後に切り替えないので、残したファイルで起動し直して決め直す (解錠の前なので、記録はまだ始まっていない)
      if (sealedExamPackageRequiresSeb(picked.file) !== (sebMode !== 'off')) {
        appCtx.skipUnloadConfirm = true;
        window.location.reload();
      }
    },
    moveTo: (picked, target) =>
      moveToExamWorkspace(appCtx, picked, target, {
        navigate: (path) => window.location.assign(path),
        entryPrefix: editorLocation.entryPrefix,
      }),
  };
}

/**
 * `/exam` で試験を始めるところか (#889 / ADR-0063)。ここではファイルだけを選ばせ、選んだ試験の作業スペースへ移る。
 * dev で legacy に上書きした editor だけは、legacy の `.tcexam` を従来どおり `/exam` のゲートで開く。
 */
function startsExamsInWorkspace(appCtx: AppContext): boolean {
  return appCtx.examMode && !appCtx.examWorkspace && !isLegacyWritingEnabled();
}

/** `/exam` の入口でファイルを選ぶ段を出す。ページごと移るので、初期化はここで終える。 */
function showExamFileStep(appCtx: AppContext): void {
  hideInitOverlay();
  setAppState('gate');
  new ExamStartGate(examGatePlace(appCtx)).showFileStep();
}

/**
 * 初回入場: ブロック型ゲートで封印問題を開封し、exam タブを生成する。`received` は入口で選ばれたファイル (#889)。
 * 平文を decode し、N問バンドル (ADR-0012) なら **1問 = 1タブ**で N タブを v2 束縛で開く。
 * 旧来の単一 markdown は 1 タブ (v1) で従来どおり。問題本文は ProblemPanel に表示し、
 * リロード再表示用に ExamPackageStore へ (problemId キーで) 保存する。
 */
async function runExamUnlock(appCtx: AppContext, received: PickedExamPackage | null): Promise<void> {
  const gate = new ExamStartGate(examGatePlace(appCtx));
  setAppState('gate');
  const unlocked = gate.prompt(received); // 解錠まで block (オーバーレイはここで描かれる)

  // #236: ゲートの表示中に Turnstile + session/start を並行して先行取得する (widget はゲートの中)。
  // 得た token は #0 の verified の印と署名専用 token (ADR-0027) に使う。解錠はこれを待たない (ADR-0006)。
  const slot = gate.attestationSlot();
  const preAttestation = slot
    ? (appCtx.tabManager?.startExamPreAttestation(
        {
          ...slot,
          onStateChange: (state) => gate.setAttestationState(state),
        },
        resolveExamTokenSpec(received?.file.specVersion ?? null)
      ) ?? null)
    : null;

  const unlockedPackage = await unlocked;
  const { plaintext, packageHash, startToken } = unlockedPackage;
  setAppState('initializing');
  // 解錠の瞬間に決着していなければ null (待ち猶予 0 秒。#0 は合成の印になり、遅れて届いた token は署名にだけ使う)
  const examVerification = preAttestation?.takeResult() ?? null;

  const decoded = decodeExamPlaintext(plaintext);
  if (unlockedPackage.format === 'exam-package@1' || unlockedPackage.format === 'exam-package@2') {
    // 新仕様の平文はバンドルだけ (ゲートの復号が保証する)
    if (decoded.kind !== 'bundle') throw new Error(`${unlockedPackage.format} plaintext is not a bundle`);
    await openSealedBundleTabs(
      appCtx,
      unlockedPackage.manifest,
      packageHash,
      startToken,
      decoded.bundle.problems,
      examVerification
    );
    return;
  }
  const manifest = unlockedPackage.manifest;
  if (decoded.kind === 'bundle') {
    await openBundleTabs(appCtx, manifest, packageHash, startToken, decoded.bundle.problems, examVerification);
  } else {
    await openLegacyExamTab(appCtx, manifest, packageHash, startToken, decoded.statement, examVerification);
  }
}

/** 旧来の単一問題 (v1): 1 タブ・root は packageHash + startToken のみ。 */
async function openLegacyExamTab(
  appCtx: AppContext,
  manifest: ExamPackageManifest,
  packageHash: string,
  startToken: string,
  statement: string,
  examVerification: VerificationResult | null
): Promise<void> {
  const language = manifest.allowed.languages[0] ?? 'c';
  const filename = `answer.${problemFileExtension(language)}`;
  const problemContentHash = await computeProblemContentHash(statement);
  const examContext: ExamSessionContext = {
    examId: manifest.examId,
    problemId: manifest.problemId,
    variant: manifest.variant,
    packageHash,
    problemContentHash,
    startToken,
  };
  // タブを作る前に保存する: タブの許可言語 (#727) はこのストアの manifest から引くので、作成時の
  // タブ切替で言語セレクタを合わせる時点でパッケージが引けないと全言語が塞がる
  ExamPackageStore.save(manifest.problemId, { manifest, plaintext: statement });
  await appCtx.tabManager?.createTab(filename, language, '', { examContext, examVerification });
  appCtx.problemPanel.setProblem(statement);
  if (!appCtx.problemPanel.isVisible) appCtx.problemPanel.show();
}

/**
 * N問バンドル (v2): 各問を 1 タブで開く。先頭タブで humanAttestation を確定し、
 * 2 番目以降は共有して Turnstile を再実行しない (TemplateImporter と同じ発想)。
 * 各タブは per-problem hash で root v2 束縛し、starter があれば注入してイベント記録する。
 */
async function openBundleTabs(
  appCtx: AppContext,
  manifest: ExamPackageManifest,
  packageHash: string,
  startToken: string,
  problems: ExamBundleProblem[],
  examVerification: VerificationResult | null
): Promise<void> {
  let sharedAttestation: HumanAttestationEventData | null = null;

  for (let i = 0; i < problems.length; i++) {
    const problem = problems[i]!;
    const { language, filename } = problemTabFile(problem, manifest.allowed.languages);
    const starterContent = problem.starter?.content ?? '';
    const problemContentHash = await computeBundleProblemHash(problem);

    const examContext: ExamSessionContext = {
      examId: manifest.examId,
      problemId: problem.problemId,
      variant: manifest.variant,
      packageHash,
      problemContentHash,
      startToken,
      rootBinding: 'v2',
    };

    // タブを作る前に保存する (許可言語 #727 をこのストアから引くため。openLegacyExamTab と同じ)。
    // starter の言語は manifest の allowed.languages に無くてもその問題で許可される (shared の規則)
    ExamPackageStore.save(problem.problemId, {
      manifest,
      plaintext: problem.statement,
      ...(problem.examples ? { examples: problem.examples } : {}),
      ...(problem.starter ? { starterLanguage: problem.starter.language } : {}),
    });

    const tab: TabState | null =
      (await appCtx.tabManager?.createTab(filename, language, starterContent, {
        examContext,
        // 先頭タブの #0 をゲート中の先行取得の結果で作り、2 番目以降はそれを共有する (#236)
        ...(i > 0 && sharedAttestation ? { sharedAttestation } : { examVerification }),
      })) ?? null;

    if (i === 0 && tab) {
      sharedAttestation = tab.typingProof.getHumanAttestation();
    }

    // starter コードは「与えられた雛形 (タイプされていない)」なので注入イベントで明示し、
    // verifier の純タイピング判定が starter を異常としないようにする (テンプレート機能と同じ)。
    if (tab && starterContent.length > 0) {
      const contentHash = await computeHash(starterContent);
      await tab.typingProof.recordTemplateInjection({
        templateName: `${manifest.examId}/${problem.problemId}`,
        templateHash: problemContentHash,
        filename,
        content: starterContent,
        contentHash,
        contentLength: starterContent.length,
        totalFilesInTemplate: 1,
        injectionSource: 'file_import',
      });
    }
  }

  // 先頭タブをアクティブにし、その問題文を表示する。
  const first = appCtx.tabManager?.getAllTabs()[0];
  if (first) await appCtx.tabManager?.switchTab(first.id);
  appCtx.problemPanel.setProblem(problems[0]?.statement ?? '', problems[0]?.examples);
  if (!appCtx.problemPanel.isVisible) appCtx.problemPanel.show();
}

/** 試験のタブの束縛を、問題パッケージの版に合うオプションで渡す (タブの仕様はそこから決まる) */
function sealedExamTabOptions(
  file: SealedExamPackage,
  binding: ExamBindingV1
): Pick<CreateTabOptions, 'examV1' | 'examV2'> {
  switch (file.specVersion) {
    case 1:
      return { examV1: binding };
    case 2:
      return { examV2: binding };
  }
}

/**
 * 新仕様の問題パッケージ (exam-package@1 → typing-proof@1 = #935、exam-package@2 → typing-proof@2 = #1144): 各問を
 * 1 タブで開く。構造は `openBundleTabs` と同じ (先頭タブの #0 を共有、
 * starter は templateInjection)。束縛は root の exam anchor (`packageHash` + 監督コード + その問題の hash) で、
 * 言語の決定 (`languageSet`) は TabManager がタブ作成時に #0 の後へ記録する (starter の注入はその後)。
 */
async function openSealedBundleTabs(
  appCtx: AppContext,
  file: SealedExamPackage,
  packageHash: string,
  startToken: string,
  problems: ExamBundleProblem[],
  examVerification: VerificationResult | null
): Promise<void> {
  let sharedAttestation: HumanAttestationEventData | null = null;

  for (let i = 0; i < problems.length; i++) {
    const problem = problems[i]!;
    const { language, filename } = problemTabFile(problem, file.allowed.languages);
    const starterContent = problem.starter?.content ?? '';
    const problemContentHash = await computeBundleProblemHash(problem);

    // タブを作る前に保存する (許可言語 #727 をこのストアから引くため)
    ExamPackageStore.save(problem.problemId, {
      manifest: file,
      plaintext: problem.statement,
      ...(problem.examples ? { examples: problem.examples } : {}),
      ...(problem.starter ? { starterLanguage: problem.starter.language } : {}),
    });

    const tab: TabState | null =
      (await appCtx.tabManager?.createTab(filename, language, starterContent, {
        ...sealedExamTabOptions(file, {
          examId: file.examId,
          problemId: problem.problemId,
          variant: file.variant,
          packageHash,
          startToken,
          problemContentHash,
        }),
        ...(i > 0 && sharedAttestation ? { sharedAttestation } : { examVerification }),
      })) ?? null;

    if (i === 0 && tab) {
      sharedAttestation = tab.typingProof.getHumanAttestation();
    }

    if (tab && starterContent.length > 0) {
      const contentHash = await computeHash(starterContent);
      await tab.typingProof.recordTemplateInjection({
        templateName: `${file.examId}/${problem.problemId}`,
        templateHash: problemContentHash,
        filename,
        content: starterContent,
        contentHash,
        contentLength: starterContent.length,
        totalFilesInTemplate: 1,
        injectionSource: 'file_import',
      });
    }
  }

  const first = appCtx.tabManager?.getAllTabs()[0];
  if (first) await appCtx.tabManager?.switchTab(first.id);
  appCtx.problemPanel.setProblem(problems[0]?.statement ?? '', problems[0]?.examples);
  if (!appCtx.problemPanel.isVisible) appCtx.problemPanel.show();
}

/**
 * SEB で受ける指定の試験を SEB の外で開いたことを、SEB の記録を持つ仕様のタブ (typing-proof@2) に記録する (#1054)。
 * SEB の指定を持てる `exam-package@2` のタブは typing-proof@2 なので、ほかの仕様のタブはここに来ない (来ても記録しない)
 */
function recordSebAbsent(): void {
  for (const tab of ctx.tabManager?.getAllTabs() ?? []) {
    if (!recordsSebEvidence(tab.typingProof.spec)) continue;
    ctx.eventRecorder?.recordToTabId(tab.id, { type: 'sebAbsent', data: {}, description: t('events.sebAbsent') });
  }
}

/** リロード時: 復元タブの束縛 (examContext / exam anchor) に対応する問題本文を ExamPackageStore から再表示する。 */
function restoreExamProblemDisplay(appCtx: AppContext): void {
  const problemId = examProblemIdOf(appCtx.tabManager?.getActiveTab()?.typingProof);
  const pkg = problemId ? ExamPackageStore.get(problemId) : ExamPackageStore.getAny();
  if (!pkg) return;
  appCtx.problemPanel.setProblem(pkg.plaintext, pkg.examples);
  if (!appCtx.problemPanel.isVisible) appCtx.problemPanel.show();
}

/**
 * 「問題を読み込む」(ADR-0014/0015 / #646)。非ブロッキングの問題ローダで平文 `.tcclass` を取り込む。
 * 配布物の作業スペースの中で読み込んだら (改訂版) そのまま開き、それ以外はその作業スペースへ移る。
 * スキップ時 (resolve(null)) は何もしない。
 */
async function runClassLoad(appCtx: AppContext): Promise<void> {
  const loader = new ClassProblemLoader();
  const pkg = await loader.prompt();
  if (!pkg) return; // スキップ = 現状維持
  const workspace = classWorkspaceFor(pkg.classId, policyForPackage(pkg.policy, editorLocation));
  if (!workspace) throw new Error('No workspace for this classId (ClassProblemLoader rejects such packages)');
  if (workspace.namespace === editorLocation.namespace) {
    // 改訂版: 教材の中身を先にこの作業スペースの IndexedDB へ書く。書けなければ開かない (ADR-0715)
    const problems = await storeClassMaterialsHere(pkg, workspace.namespace, { notify: showNotification });
    if (problems) await showClassProblemsOrNotify(appCtx, problems);
    return;
  }
  await moveToClassWorkspace(appCtx, pkg, workspace, {
    navigate: (path) => window.location.assign(path),
    entryPrefix: editorLocation.entryPrefix,
    notify: showNotification,
  });
}

/** 作業スペースの中で問題のタブを開き、エディタの表示をタブのある状態にする (ウェルカム画面からの取込を含む)。 */
/**
 * 問題を開く。教材の対応 (ADR-0715) を書けなかったら、問題を開かずに知らせる (教材なしで実行させない。配布物を読み込み
 * 直せば戻る)。起動時の受け取りで投げて起動の失敗にしないように、ここで受け止める
 */
async function showClassProblemsOrNotify(appCtx: AppContext, problems: ClassProblems): Promise<void> {
  try {
    await showClassProblems(appCtx, problems);
  } catch (error) {
    if (!(error instanceof ClassMaterialIndexError)) throw error;
    console.error('[TypedCode] Failed to save the class materials index:', error);
    showNotification(t('notifications.classMaterialsSaveFailed'), 'class-materials-save-failed');
    if ((appCtx.tabManager?.getAllTabs().length ?? 0) === 0) showWelcomeScreen(appCtx);
  }
}

async function showClassProblems(appCtx: AppContext, problems: ClassProblems): Promise<void> {
  hideWelcomeScreen(appCtx);
  try {
    await openClassProblems(appCtx, problems);
  } finally {
    // 教材が変わった問題のタブの生成物を捨て、「ファイル」のボタンを出し直す (ADR-0715)
    appCtx.classRunFiles?.refresh();
  }
  if (!appCtx.tabManager?.hasAnyTabs()) {
    // 1 つも開けなかった: 新規タブの認証失敗と同じくウェルカム画面に戻す
    showWelcomeScreen(appCtx);
    showNotification(t('notifications.authFailed'));
    return;
  }
  // 問題タブができたのでキャプチャ再有効化・LogViewer 初期化・UI 更新
  appCtx.trackers.screenshot?.setCaptureEnabled(true);
  initializeLogViewer(appCtx);
  appCtx.tabUIController?.updateUI();
}

/** リロード時: 復元タブの filename に対応する問題本文を ClassProblemStore から再表示する。 */
function restoreClassProblemDisplay(appCtx: AppContext): void {
  const filename = appCtx.tabManager?.getActiveTab()?.filename;
  const problem = filename ? ClassProblemStore.get(filename) : ClassProblemStore.getAny();
  if (!problem) return;
  appCtx.problemPanel.setProblem(problem.statement, problem.examples);
  if (!appCtx.problemPanel.isVisible) appCtx.problemPanel.show();
}

// ========================================
// 画面共有の選択 (起動時)
// ========================================

/** 画面共有を再開 (または初めて有効化) する。ロック画面とオプトアウトのバナーのボタンから呼ぶ。 */
async function resumeScreenShare(): Promise<boolean> {
  const tracker = ctx.trackers.screenshot;
  if (!tracker) return false;
  const success = await requestScreenCaptureWithRetry(tracker);
  if (success) {
    // オプトアウトから画面共有に切り替え成功
    tracker.setOptedOut(false);
    hideScreenShareOptOutBanner();
    // ストリーム停止時のコールバックを設定（重要：再開後もストリーム停止を検知）
    tracker.setStreamStoppedCallback(() => {
      showScreenCaptureLockOverlay(resumeScreenShare, continueWithoutScreenShare);
    });
  }
  return success;
}

/** 画面共有なしで継続 (オプトアウトに切り替え)。ロック画面のボタンから呼ぶ。 */
async function continueWithoutScreenShare(): Promise<boolean> {
  const tracker = ctx.trackers.screenshot;
  if (!tracker) return false; // オーバーレイを閉じない
  // ロックオーバーレイを一時的に非表示にして確認ダイアログを表示
  hideScreenCaptureLockOverlay();
  const confirmed = await showScreenShareOptOutConfirmDialog();
  if (confirmed) {
    tracker.setOptedOut(true);
    tracker.emitScreenShareOptOutEvent();
    showScreenShareOptOutBanner(resumeScreenShare);
    return true; // オーバーレイは既に非表示
  }
  // キャンセルされた場合はロックオーバーレイを再表示
  showScreenCaptureLockOverlay(resumeScreenShare, continueWithoutScreenShare);
  return false;
}

/**
 * 起動時の画面共有の選択ダイアログ (「画面共有を開始」/「画面共有なしで使用」) を出し、選ばれたとおりに始める。
 * 許可が得られなかったらロック画面を出して false を返す (オプトアウトを確定したときは true)。
 * 選択の間だけ初期化オーバーレイを隠し、許可要求の進み具合をそこに出す。
 */
async function promptScreenShareChoice(tracker: ScreenshotTracker): Promise<boolean> {
  const hideInitOverlay = (): void => initOverlay?.classList.add('hidden');
  const showInitOverlay = (): void => {
    initOverlay?.classList.remove('hidden');
    updateInitMessage(t('app.initializing'));
  };
  const requestAndWatch = async (): Promise<boolean> => {
    const permissionGranted = await requestScreenCaptureWithRetry(tracker, updateInitMessage);
    if (!permissionGranted) {
      showScreenCaptureLockOverlay(resumeScreenShare, continueWithoutScreenShare);
      return false;
    }
    // ストリーム停止時のコールバックを設定
    tracker.setStreamStoppedCallback(() => {
      showScreenCaptureLockOverlay(resumeScreenShare, continueWithoutScreenShare);
    });
    return true;
  };

  // 選択ダイアログを表示：「画面共有を開始」または「画面共有なしで使用」
  hideInitOverlay();
  const choice = await showScreenShareChoiceDialog();
  showInitOverlay();

  if (choice !== 'optOut') {
    // 「画面共有を開始」を選択、またはキャンセル (従来どおり画面共有を要求)
    return requestAndWatch();
  }
  // オプトアウトの確認ダイアログを表示
  hideInitOverlay();
  const confirmed = await showScreenShareOptOutConfirmDialog();
  showInitOverlay();
  if (!confirmed) {
    // キャンセルされた場合は画面共有を要求
    return requestAndWatch();
  }
  // オプトアウト確定
  tracker.setOptedOut(true);
  // 注: オプトアウトイベントは記録のコールバックが設定されてから発火する (Phase 5.5)
  // バナーを表示（途中から画面共有を有効にするボタン付き）
  showScreenShareOptOutBanner(resumeScreenShare);
  console.log('[TypedCode] Screen sharing opted out');
  return true;
}

/**
 * 起動時の空き容量の試験を 1 回走らせ、結果と所要時間を console に残す (#626)。
 * 結果はハッシュチェーンには記録しない。
 */
async function runStorageProbe(): Promise<StorageProbeResult> {
  const startedAt = performance.now();
  const bytes = resolveStorageProbeBytes();
  const result = await probeStorageCapacity({ bytes });
  const elapsedMs = Math.round(performance.now() - startedAt);
  const detail = result.kind === 'inconclusive' ? ` (${result.reason})` : '';
  const message = `[TypedCode] Storage probe: ${result.kind}${detail}, ${bytes} bytes in ${elapsedMs}ms`;
  if (result.kind === 'ok') {
    console.log(message);
  } else {
    // console.error にしない (容量不足は起動を止める失敗ではない)
    console.warn(message, 'error' in result ? result.error : '');
  }
  return result;
}

/**
 * 空き容量の試験で書けなかったときの警告 (`[data-dialog="storage-low"]`。#626)。
 * 「このまま続ける」で閉じて起動を続ける。「もう一度確かめる」で試験をやり直し、書けたら閉じて続ける
 * (書けなければ開いたまま)。試験が判定できなかったとき (`inconclusive`) も閉じる (容量不足と言えない)。
 */
function showStorageLowDialog(): Promise<void> {
  const overlay = document.getElementById('storage-low-overlay');
  const continueBtn = document.getElementById('storage-low-continue-btn') as HTMLButtonElement | null;
  const retryBtn = document.getElementById('storage-low-retry-btn') as HTMLButtonElement | null;
  if (!overlay || !continueBtn || !retryBtn) return Promise.resolve();

  const description = document.getElementById('storage-low-description');
  if (description) {
    const size = Math.round(resolveStorageProbeBytes() / (1024 * 1024));
    description.textContent = t('storageLow.description', { size });
  }

  return new Promise((resolve) => {
    // a11y (#305): 名前付きの modal dialog・Tab の閉じ込め。Escape では閉じない (選ばせる警告)
    const dialog = showStaticDialog(overlay, { closeOnEscape: false, initialFocus: continueBtn });
    const close = () => {
      continueBtn.removeEventListener('click', onContinue);
      retryBtn.removeEventListener('click', onRetry);
      dialog.close();
      resolve();
    };
    const onContinue = () => close();
    const onRetry = async () => {
      continueBtn.disabled = true;
      retryBtn.disabled = true;
      const result = await runStorageProbe();
      continueBtn.disabled = false;
      retryBtn.disabled = false;
      if (result.kind !== 'insufficient') close();
      else retryBtn.focus(); // disabled の間に外れたフォーカスを、押したボタンへ戻す
    };
    continueBtn.addEventListener('click', onContinue);
    retryBtn.addEventListener('click', onRetry);
  });
}

// ========================================
// メイン初期化関数
// ========================================

async function initializeApp(): Promise<void> {
  // Phase 0: 複数インスタンスの検出 (入口・作業スペースごと: 別の保存領域のタブを誤ブロックしない)
  const instanceGuard = new SingleInstanceGuard(instanceGuardName(editorLocation));
  const hasExistingInstance = await instanceGuard.checkForExistingInstance();

  if (hasExistingInstance) {
    // 別のタブですでに起動中 - このタブをブロック
    console.log('[TypedCode] Another instance is already running, blocking this tab');
    initOverlay?.classList.add('hidden');
    showDuplicateInstanceOverlay();

    // 「このタブを閉じる」ボタンのイベントリスナー
    const closeBtn = document.getElementById('duplicate-instance-close-btn');
    closeBtn?.addEventListener('click', () => {
      window.close();
      // window.close() が効かない場合（ユーザーが開いたタブの場合）は空白ページに
      // リダイレクト。外へ移る導線を出さない所 (SEB。#1054) では、戻れない空白ページへは移らない
      if (pageExitsAllowed) window.location.href = 'about:blank';
    });

    return; // 初期化を中止
  }

  // Phase 0.5: 未対応ブラウザの検出 (#596)
  // E2E で確かめている Chromium 系だけで記録させ、Safari (WebKit)・Firefox (Gecko) などは止める。
  // Safe Exam Browser の中の WebKit だけは通す (#1048。app/browserSupport.ts)
  const unsupportedBrowser = detectUnsupportedBrowser(navigator.userAgent);

  if (unsupportedBrowser) {
    console.log(`[TypedCode] Unsupported browser detected (${unsupportedBrowser}), blocking`);
    initOverlay?.classList.add('hidden');
    showUnsupportedBrowserOverlay();
    return; // 初期化を中止
  }

  // Phase 1: 利用規約の確認 (ADR-0015)。
  // casual は「すぐ書ける」入口なので**モーダルを出さない**。未同意なら起動の最後に受動的な通知を出し、
  // 閉じたら同意として記録する (#644。showCasualTermsNotice)。同意済みなら `termsAccepted` は後段で記録される。
  // 他モード (class/assignment/exam) は従来どおり未同意ならモーダルを出す。
  if (ctx.mode !== 'casual' && !hasAcceptedTerms()) {
    initOverlay?.classList.add('hidden');
    await showTermsModal();
    initOverlay?.classList.remove('hidden');
    updateInitMessage(t('app.initializing'));
  }

  // Phase 1.1: 試験の入口 (#889 / ADR-0063)。`/exam` に続きを開ける試験が残っていなければ、ファイルだけを選ばせて
  // 試験の作業スペースへ移る。空き容量の試験と画面共有の選択は移った先で 1 回だけ行うので、それより前に出す
  if (startsExamsInWorkspace(ctx) && !(await hasExamLeftAtEntry(await initSessionStorageService()))) {
    showExamFileStep(ctx);
    return;
  }

  // Phase 1.2: 空き容量の試験 (#626)。セッション DB とは別の DB に約 200MB を書いて消す。
  // 書けなければ警告を出し、続行は選べる (起動は止めない)。判定できなかったときは何も出さない。
  // 未知パス (not-found) は entry.ts が main.ts を読まないので走らない
  const storageProbe = await runStorageProbe();
  if (storageProbe.kind === 'insufficient') {
    initOverlay?.classList.add('hidden');
    await showStorageLowDialog();
    initOverlay?.classList.remove('hidden');
    updateInitMessage(t('app.initializing'));
  }

  // Phase 1.5: Screen Capture許可の取得（画面全体のみ許可）
  // セッション復旧の可能性を事前にチェック（IndexedDBにセッションが存在する場合、またはリロードの場合）
  const sessionService = await initSessionStorageService();
  // 接続を失ったら再読み込みを案内する (#325)。保存の失敗表示は TabManager の既存の経路 (degraded / failed) に任せる
  sessionService.setOnConnectionLost((reason) => {
    showNotification(
      t(reason === 'versionchange' ? 'notifications.storageVersionChange' : 'notifications.storageConnectionLost')
    );
  });
  const isReload = sessionStorage.getItem(sessionActiveKey()) === 'true';
  const hasExistingSession = await sessionService.hasExistingSession();

  if (!ctx.capabilities.screenshots) {
    // このモードでは画面キャプチャを使わない (課題モード = 自宅・プライバシー。ADR-0011)。
    // 画面共有の選択ダイアログも出さず、screenshot tracker を作らない。
    console.log('[TypedCode] Screenshots disabled for mode:', ctx.mode);
  } else if (ScreenshotTracker.isSupported()) {
    // ScreenshotTrackerはSessionStorageServiceを使用してスクリーンショットを保存
    const screenshotTracker = new ScreenshotTracker(sessionService);

    if (!ctx.capabilities.promptScreenShareAtStart) {
      // 通常モード (casual, ADR-0015): 起動時に画面共有を**勧誘しない**。opt-out 状態で始め、
      // 「画面共有を有効にする」バナー (onResume) から後でオプトインできる。ダイアログは一切出さない。
      // opt-out イベントは後段 (コールバック設定後) に emitScreenShareOptOutEvent で記録される。
      screenshotTracker.setOptedOut(true);
      showScreenShareOptOutBanner(resumeScreenShare);
      console.log('[TypedCode] Screen-share not prompted at start (opt-in via banner) for mode:', ctx.mode);
    } else if (!(await promptScreenShareChoice(screenshotTracker))) {
      return;
    }

    ctx.trackers.screenshot = screenshotTracker;
  } else {
    // 非対応ブラウザでは続行を許可するが警告を表示
    showNotification(t('screenCapture.notSupported') ?? 'Screen Capture not supported in this browser');
  }

  // Phase 2: バックグラウンド初期化
  // ランタイム状態変更時のコールバックを設定
  ctx.runtime.setCallbacks({
    onStatusChange: (language, _state) => {
      const languageSelector = document.getElementById('language-selector') as HTMLSelectElement | null;
      const currentLanguage = languageSelector?.value;
      if (currentLanguage === language || (language === 'c' && currentLanguage === 'cpp')) {
        ctx.runtime.updateIndicator(currentLanguage);
      }
    },
  });

  // C / C++ の実行系 (Wasmer + clang) は起動時に取らない。最初の C / C++ の実行で初期化する (#617)

  if (isTurnstileConfigured()) {
    preloadTurnstile().catch(() => {
      // Turnstile preload failed, but continue
    });
  }

  // Phase 2.5: セッション復旧チェック
  // sessionServiceは Phase 1.5 で初期化済み
  // isReload, hasExistingSession も Phase 1.5 で取得済み
  updateInitMessage(t('app.initializing'));
  let sessionRecovered = false;
  let sessionId: string | null = null;

  // フラグをクリア（次回のためにリセット）
  sessionStorage.removeItem(sessionActiveKey());

  if (hasExistingSession) {
    const sessionSummary = await sessionService.getSessionSummary();

    if (sessionSummary && sessionSummary.tabs.length > 0) {
      if (isReload) {
        // リロード - sessionStorageから復元（IndexedDBより確実に最新）
        // sessionRecoveredをfalseのままにしてsessionStorageから読み込む
        const session = await sessionService.resumeSession(sessionSummary.sessionId);
        sessionId = session.sessionId;
        // sessionRecovered = false のままで、initializeTabManager()を使う
        console.log('[TypedCode] Session will be restored from sessionStorage (reload):', sessionId);
      } else {
        // タブを閉じた後の再開 - ダイアログを表示
        initOverlay?.classList.add('hidden');
        // exam 以外は「新規」の後に「前のファイルを残す (既定) / 完全に削除する」を選ばせる (#317)
        const result = await showSessionRecoveryDialog(sessionSummary, {
          offerKeep: closedTabPolicyFor(ctx.mode) === 'archive',
        });
        initOverlay?.classList.remove('hidden');
        updateInitMessage(t('app.initializing'));

        if (result.choice === 'resume') {
          // セッションを再開
          const session = await sessionService.resumeSession(sessionSummary.sessionId);
          sessionId = session.sessionId;
          sessionRecovered = true;
          console.log('[TypedCode] Session recovered:', sessionId);
        } else {
          // 新規セッションを開始。「前のファイルを残す」は前のタブを閉じたタブにする (events・スクリーンショットは残る)。
          // 「完全に削除する」と exam は clearSession() で全ストア (スクリーンショットを含む) を消す (#317)
          const newSession = await startNewSession(
            sessionService,
            sessionSummary.sessionId,
            result.choice === 'fresh-keep' ? 'keep' : 'delete'
          );
          sessionId = newSession.sessionId;
          console.log('[TypedCode] Fresh session started:', sessionId);
        }
      }
    } else {
      // 開いているタブがない場合は自動的に新規セッション。exam は従来どおり全ストアを消し、それ以外は
      // 閉じたタブ・記録・スクリーンショットを残す (利用者の明示の操作なしに消さない。#317)
      const newSession = await startNewSession(
        sessionService,
        null,
        closedTabPolicyFor(ctx.mode) === 'archive' ? 'keep' : 'delete'
      );
      sessionId = newSession.sessionId;
    }
  } else {
    // 既存セッションなし - 新規セッション作成
    const newSession = await sessionService.createSession();
    sessionId = newSession.sessionId;
    console.log('[TypedCode] New session created:', sessionId);
  }

  // ScreenshotTrackerにセッションIDを設定
  if (ctx.trackers.screenshot && sessionId) {
    ctx.trackers.screenshot.setSessionId(sessionId);
  }

  // Phase 3: デバイス情報取得
  const { fingerprintHash, fingerprintComponents } = await initializeDeviceInfo();

  // Phase 4: TabManager初期化
  // セッション復旧時は IndexedDB から読み込み、通常時は sessionStorage から読み込み or 新規作成。
  // 配線は initializeTabManager に共通化 (復旧分岐のコピペは #141 の配線漏れを生んだ)
  const initialized = await initializeTabManager(
    fingerprintHash,
    fingerprintComponents,
    sessionRecovered && sessionId ? sessionId : undefined
  );

  if (!initialized) {
    updateInitMessage(t('notifications.authFailedReload'));
    showNotification(t('notifications.authFailedReload'));
    return;
  }

  hideInitOverlay();

  // 作業スペースへ移ってきた配布物 (#646)。タブは Phase 10 の後で開く (起動時ワンショットを全タブに流し直せるように)
  const pendingClassPackage = editorLocation.classWorkspace ? PendingClassPackageStore.get() : null;

  // 入口で選ばれ、この作業スペースへ届いている問題パッケージ (#889)。前の記録を開いたときに、別の内容なら知らせる
  const receivedExam = receivedExamPackage(ctx.examWorkspace);
  let resumedAnotherExamPackage = false;

  // 試験モード (ADR-0006): 初回入場 (タブ無し) は解錠ゲートで封印問題を開封してから
  // exam タブを 1 つ生成する (1問1タブ, ADR-0010)。genesis = 監督コード入力の瞬間。
  // リロード時は復元済みタブ (examContext 付き) があるので、問題本文だけ再表示する。
  if (ctx.examMode) {
    if (ctx.tabManager?.hasAnyTabs()) {
      restoreExamProblemDisplay(ctx);
      const resumedProof = ctx.tabManager.getActiveTab()?.typingProof;
      resumedAnotherExamPackage = receivedExam !== null && isBoundToAnotherPackage(resumedProof, receivedExam);
    } else if (startsExamsInWorkspace(ctx)) {
      // `/exam` に残っていた試験の復旧で「新規」を選んだ: 新しい試験はその試験の作業スペースで始める
      showExamFileStep(ctx);
      return;
    } else {
      await runExamUnlock(ctx, receivedExam);
    }
    // 開き終えるまでは残し、ゲートでリロードしても選び直さずに済むようにする
    if (ctx.tabManager?.hasAnyTabs()) PendingExamPackageStore.clear();
  } else if (ctx.mode === 'class' || ctx.mode === 'assignment') {
    // 授業/課題 (ADR-0014/0015): 起動時に問題ローダを**強制しない**。問題は左の
    // 「問題を読み込む」(`#load-problem-btn`) からいつでも平文 `.tcclass` を取り込める。
    // リロード時は復元済みタブの filename に対応する問題本文を再表示する (未読込なら何もしない)。
    if (ctx.tabManager?.hasAnyTabs()) {
      restoreClassProblemDisplay(ctx);
    }
  } else if (ctx.mode === 'casual' && !ctx.tabManager?.hasAnyTabs()) {
    // 通常モード (ADR-0015): ウェルカム画面を出さず、既定タブを 1 つ開いて即編集できるようにする。
    await ctx.tabManager?.createTab('Untitled-1', 'c', '');
  }

  // タブがない場合はウェルカム画面を表示、ある場合は通常のエディタ表示
  if (!ctx.tabManager?.hasAnyTabs()) {
    // 届いている配布物があれば、この後すぐ問題のタブを開くのでウェルカム画面は挟まない
    if (!pendingClassPackage) showWelcomeScreen(ctx);
    // スクリーンショットのキャプチャを無効化（タブがないので保存先がない）
    ctx.trackers.screenshot?.setCaptureEnabled(false);
  } else {
    ctx.tabUIController?.updateUI();

    // 言語セレクタを更新 (値と、試験の許可言語に絞った選択肢。#727)
    const activeTab = ctx.tabManager?.getActiveTab();
    if (activeTab) {
      syncLanguageSelector(ctx, activeTab);
    }

    updateProofStatus(ctx);

    // 利用規約同意をハッシュチェーンに記録
    recordTermsAcceptance();
  }

  // タブ固定モード (試験): 初期問題タブ確定後、タブの追加・削除を源流でロックする (ADR-0010/0011)。
  if (ctx.capabilities.tabLock) {
    ctx.tabManager?.setExamLock(true);
  }

  // 全タブ閉じた時にウェルカム画面を表示するコールバックを設定
  ctx.tabManager?.setOnAllTabsClosed(() => {
    showWelcomeScreen(ctx);
    ctx.tabUIController?.updateUI();
    // ステータスバーをリセット
    ctx.proofStatusDisplay.reset();
    // 引数のボタンをタブなしの状態 (数 0・押せない) にする (#712。タブの切替の handleTabChange はここを通らない)
    ctx.runArgsButton?.refresh();
    ctx.programSourcesButton?.refresh();
    ctx.classRunFiles?.refresh();
    // スクリーンショットのキャプチャを無効化（タブがないので保存先がない）
    ctx.trackers.screenshot?.setCaptureEnabled(false);
    // 既存のスクリーンショットは消さない (利用者の明示の操作なしに記録を消さない。#317)。
    // exam は従来どおり消す (exam はタブロックで閉じられないので、ここには来ない)
    if (shouldClearScreenshotsWhenAllTabsClosed(ctx.mode)) {
      ctx.trackers.screenshot?.clearStorage().catch((err) => {
        console.error('[TypedCode] Failed to clear screenshots:', err);
      });
    }
  });

  // Phase 4.9: EventRecorder の初期化 (#132)。
  // 必ず Phase 5 (initializeTrackers) より前に生成する。Phase 5 の recordInitial 群
  // (environmentProbe = ADR-0007 Tier0 / editorAssist = ADR-0019 / 初期 windowResize /
  // networkStatusChange) と Phase 5.5 の screenShareOptOut は起動時ワンショットで、
  // recorder 未生成だと optional chaining により**無音でドロップ**し、全 proof から
  // 永久に欠落する (「捕捉は不可逆」原則への違反)。EventRecorder は tabManager が
  // あれば生成できるので、ここまで前倒しして問題ない (logViewer は lazy getter)。
  initializeEventRecorder();

  // 前の記録を再開した起動か。リロード検出は Phase 1.5 で取得済みの isReload (sessionActiveKey 由来、beforeunload で
  // 'true' を立てる) を使う。タブデータが sessionStorage に残っていればリロードによる再開
  const wasReloaded = () => isReload && sessionStorage.getItem(tabsKey()) !== null;

  // Phase 5: トラッカーの初期化
  initializeTrackers({
    ctx,
    editorContainer: editorContainer!,
    recordEvent: (event) => ctx.eventRecorder?.record(event),
    recordEventToAllTabs: (event) => ctx.eventRecorder?.recordToAllTabs(event) ?? Promise.resolve(),
    recordEventToV2Tabs: (event) => ctx.eventRecorder?.recordToV2Tabs(event) ?? Promise.resolve(),
    isResumed: sessionRecovered || wasReloaded(),
    onProofStatusUpdate: () => updateProofStatus(ctx),
    onStorageSave: () => ctx.tabManager?.saveToStorage(),
    onFocusRegained: () => {
      // フォーカス復帰時にLogViewerを更新（フォーカス喪失中に記録されたイベントを反映）
      // focusChangeイベントの記録完了後に呼ばれるので、即座にrefresh可能
      console.debug(
        `[main] onFocusRegained: logViewer=${ctx.logViewer ? 'set' : 'null'}, isVisible=${ctx.logViewer?.isVisible}`
      );
      if (ctx.logViewer?.isVisible) {
        console.debug('[main] Refreshing LogViewer');
        ctx.logViewer.refreshLogs();
      }
    },
  });

  // Phase 5.5: 画面共有オプトアウトイベントの発火（コールバック設定後）
  // オプトアウトを選択した場合、ここでイベントを発火する
  if (ctx.trackers.screenshot?.isOptedOut()) {
    ctx.trackers.screenshot.emitScreenShareOptOutEvent();
  }
  // 起動時の選択ダイアログで共有を始めた場合、開始は callback より前だったのでここで記録する (#978)。
  // 後から作るタブへは EventRecorder のスナップショットが流し直す
  ctx.trackers.screenshot?.emitPendingScreenShareStartEvent();

  // Phase 6: LogViewerの初期化 (EventRecorder は Phase 4.9 で生成済み #132)
  initializeLogViewer(ctx);

  // フルスクリーン追跡 (ADR-0008/0014、能力 fullscreenTracking)。eventRecorder 準備後に配線する。
  // exam は警告バナー + 要求ボタン (fullscreenBanner=true、ボタンが開始ジェスチャ)。
  // class は受動記録のみ (fullscreenBanner=false、状態は記録するがバナーは出さない)。
  if (ctx.capabilities.fullscreenTracking) {
    ctx.fullscreenTracker.setRecordCallback((event) => {
      void ctx.eventRecorder?.recordToAllTabs(event);
    });
    ctx.fullscreenTracker.initialize(ctx.capabilities.fullscreenBanner);
  }

  // Phase 7: ターミナルとコード実行の初期化
  initializeTerminal();
  initializeCodeExecution();

  // Phase 8: セッション再開イベントの記録（リロード時またはIndexedDBからの復旧時）
  // (旧実装は未 set の screenshot-session フラグを見ていて常に false だった — ADR-0011 後の修正)
  if (wasReloaded() || sessionRecovered) {
    // セッション再開イベントを全タブに記録
    ctx.eventRecorder?.recordToAllTabs({
      type: 'sessionResumed',
      data: {
        timestamp: performance.now(),
        previousEventCount: ctx.tabManager?.getActiveProof()?.events.length ?? 0,
        recoveredFromIndexedDB: sessionRecovered,
      },
      description: t('events.sessionResumed'),
    });
    console.log('[TypedCode] Session resumed', sessionRecovered ? 'from IndexedDB' : 'after reload');
  }

  // Phase 8.5: SEB で受ける指定の試験を SEB の外で開いた記録 (#1054 / system-spec §4.12)。初めて開いたときも、再開した
  // ときも (起動のたびに) 記録する。検証は 1 件でもあれば「SEB の外で開いた」と判定するので、重ねても判定は変わらない。
  // 試験のタブはこの時点で開き終えている (解錠も復元も Phase 4.9 より前)
  if (sebMode === 'outside') recordSebAbsent();

  // Phase 9: タイトルバー時計の開始
  ctx.titlebarClock.start();

  // Phase 10: IdleTimeoutManagerの初期化
  initializeIdleTimeoutManager();

  // 届いている配布物の問題を開く (#646)。前の作業が復元されていれば、改訂版として問題文だけ差し替わる。
  // 開き終えてから消すので、途中でリロードしても足りないタブから続く。失敗したら起動失敗の画面を出し、次は持ち越さない
  if (pendingClassPackage) {
    try {
      await showClassProblemsOrNotify(ctx, pendingClassPackage);
    } finally {
      PendingClassPackageStore.clear();
    }
  }

  // 状態契約: ここから編集できる (タブ 0 本ならウェルカム画面)
  setAppState('ready');

  // 同じ試験の別の版を選んで前の記録を再開した (#889)。記録は元の問題のまま続くので、選んだ内容とは違うと知らせる
  if (resumedAnotherExamPackage) {
    showNotification(t('notifications.examPackageChanged'), 'exam-package-changed');
  }

  // 練習で規約に未同意なら、規約の通知を出す (#644)。EventRecorder (Phase 4.9) の後なので、閉じたときに記録できる
  if (ctx.mode === 'casual' && !hasAcceptedTerms()) {
    showCasualTermsNotice();
  }

  // 復元で証明と食い違った元のコードを保全したタブがあれば知らせる (#413)。待たない (編集は止めない)
  notifyRestoreDivergences();

  // 同じセッションを別のタブに再開されたら (ガードをすり抜けた二重インスタンス)、このタブが譲って
  // 読み取り専用になり、救出ボタン付きの画面を出す (#237。判定と停止は services/InstanceConflictMonitor)
  startInstanceConflictMonitor({
    guard: instanceGuard,
    ownership: sessionService,
    documentTarget: document,
    windowTarget: window,
    onYield: () =>
      enterInstanceConflictReadOnly({
        eventRecorder: ctx.eventRecorder,
        tabManager: ctx.tabManager,
        screenshotTracker: ctx.trackers.screenshot,
        guard: instanceGuard,
        setEditorReadOnly: () => editor.updateOptions({ readOnly: true }),
        showConflictScreen: () =>
          showInstanceConflictOverlay({
            onRescue: rescueCode,
            onClose: () => {
              window.close();
              // 外へ移る導線を出さない所 (SEB。#1054) では、戻れない空白ページへは移らない
              if (pageExitsAllowed) window.location.href = 'about:blank';
            },
          }),
      }),
  });

  console.log('[TypedCode] App initialized successfully');
}

/**
 * 今回の復元で、証明に載らなかった編集をエディタから外したタブを知らせる (#413。ADR-0042 段階 2)。
 * 元のコードは TabManager が IndexedDB の `unprovenContents` に保全済み。差分は Monaco の diff editor
 * (読み取り専用) で、左が証明に載っている版、右が元のコード
 */
function notifyRestoreDivergences(): void {
  const divergences = ctx.tabManager?.takeRestoreDivergences() ?? [];
  if (divergences.length === 0) return;
  void showUnprovenContentDialog(divergences, {
    createDiffView: (container, divergence) => {
      const proofModel = monaco.editor.createModel(divergence.chainContent, monacoLanguageOf(divergence.language));
      const originalModel = monaco.editor.createModel(divergence.original, monacoLanguageOf(divergence.language));
      const diffEditor = monaco.editor.createDiffEditor(container, {
        readOnly: true,
        originalEditable: false,
        automaticLayout: true,
        renderSideBySide: true,
        // ダイアログの幅では既定 (900px 未満で inline) に倒れるので、左右に並べたままにする
        useInlineViewWhenSpaceIsLimited: false,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
      });
      diffEditor.setModel({ original: proofModel, modified: originalModel });
      return {
        dispose: () => {
          diffEditor.dispose();
          proofModel.dispose();
          originalModel.dispose();
        },
      };
    },
    download: downloadBlobAsFile,
  });
}

// ブート (ランディングは entry.ts が描くので、ここに来るのはエディタのときだけ。#302)
function boot(): void {
  // 開始画面が出ている間も効くように、初期化を待たずに取り付ける (#1203)
  preventBrowserSave();
  // 静的イベントリスナーを設定（DOM準備後）
  setupStaticEventListeners(ctx);
  // 起動のどこで reject しても、スピナーのまま止めずにエラー画面を出す (#325)
  initializeApp().catch((error: unknown) =>
    showBootFailure(error, { storageBlocked: error instanceof SessionStorageBlockedError })
  );
}

// DOMContentLoaded または即座に実行
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}

// エディタインスタンスをエクスポート（拡張用）
export { editor, monaco };
