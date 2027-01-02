import type { InputFileIssueCode, OutputFileIssueCode } from '@typedcode/code-runtime/files';
import type { ShellMessageKey } from '@typedcode/code-runtime/shell';
import type { ClassMaterialIssueCode } from '@typedcode/shared';
import type { ProgramSourceIssueCode } from '@typedcode/code-runtime/program-sources';

/**
 * Supported locales
 */
export type SupportedLocale = 'ja' | 'en';

/**
 * Translation structure - organized by feature/component
 */
export interface TranslationKeys {
  // Index signature for dynamic key access
  [key: string]: unknown;

  // Common UI elements
  common: {
    cancel: string;
    close: string;
    save: string;
    error: string;
    retry: string;
    retrying: string;
  };

  // App-level strings
  app: {
    description: string;
    preparing: string;
    initializing: string;
  };

  // 機能バッジ (ぱっと見で機能/モードを判別)
  feature: {
    casual: string;
    class: string;
    assignment: string;
    exam: string;
  };

  // beta のビルドの印・注意書き・安定版へのリンク (#1103)
  beta: {
    badge: string;
    message: string;
    openStable: string;
  };

  // 未知パスの「このページはありません」画面 (#644)
  notFound: {
    title: string;
    body: string;
    openEditor: string;
  };

  // 練習で規約に未同意のときの通知バナー (#644)
  termsNotice: {
    text: string; // 「利用を開始すると利用規約に同意したものとみなします」
    link: string; // 規約モーダルを開くボタン
    ok: string;
  };

  // どのモードでも証明しないことの注記 (#240 の D3。#644 で練習の規約通知と規約モーダルの冒頭へ移した)
  scopeNote: {
    text: string;
  };

  // Settings menu
  settings: {
    /** 使い方のページ (`/help/`) へのリンク */
    help: string;
    verifyProof: string;
    github: string;
    toggleTheme: string;
    language: string;
    about: string;
    /** 救出 (証明ではないコードの退避。#544。#779 でダウンロードメニューから設定メニューへ移した) */
    rescue: string;
    resetAll: string;
  };

  // Activity bar tooltips
  /** タイトルバーの欄と Ctrl/Cmd+P (#1636) */
  quickOpen: {
    label: string;
    placeholder: string;
    empty: string;
  };
  activityBar: {
    toggleTerminal: string;
    toggleLogPanel: string;
    runCode: string;
    stopExecution: string;
    /** 全タブの証明 ZIP を書き出すボタン (メニューを持たない。#779) */
    download: string;
    settings: string;
    newTab: string;
    loadProblem: string;
    /** ファイルの一覧を開閉するボタン (#1394) */
    toggleExplorer: string;
  };

  // Explorer (#1394)
  explorer: {
    title: string;
    newFile: string;
    /** 見出しの「…」。中に下の 2 つが並ぶ (#1513) */
    moreActions: string;
    importTemplate: string;
    /** 削除したファイルと、取り込みなどで外れたファイルの一覧を開く項目 (#317 / #1513) */
    deletedFiles: string;
    /** 右の境目の名前 (支援技術だけに伝わる。#1608) */
    resize: string;
    /** ファイルが 1 つも無いとき */
    empty: string;
    /** タブを閉じたファイルの行に添える印 (#1311) */
    closed: string;
    delete: string;
  };

  // Reset confirmation dialog
  resetDialog: {
    title: string;
    warning: string;
    /** 消えるモード名 (`${mode}`) とそのモードのタブ数 (`${count}`) を差し込む */
    scope: string;
    /** 配布物の作業スペース (#646) での scope。配布物の ID (`${classId}`)・モード名・タブ数を差し込む */
    scopeWorkspace: string;
    itemTabs: string;
    itemLogs: string;
    itemProofs: string;
    itemData: string;
    confirmButton: string;
    failed: string;
  };

  // Confirmation for removing a file from the list and the submission (#1311)
  deleteFileDialog: {
    title: string;
    warning: string;
    kept: string;
    confirm: string;
  };

  // Shown instead of the editor when files remain but no tab is open (#1311)
  noOpenFile: {
    title: string;
    description: string;
    openList: string;
  };

  // Processing dialog (PoSW generation)
  processingDialog: {
    title: string;
    description: string;
    status: string;
    statusWithProgress: string;
  };

  // C compiler loading overlay (#1069: 取得の進み具合と、取得に失敗したときの選択)
  clangDialog: {
    title: string;
    description: string;
    /** 段階ごとの文言 (Worker・Wasmer の起動 / 取得中 / 取得後の読み込み / 動作確認) */
    preparing: string;
    downloading: string;
    loading: string;
    checking: string;
    /** 並べて見せる段階の名前 (#1531) */
    stepDownload: string;
    stepLoad: string;
    stepCheck: string;
    /** 取得の量 (${size} は圧縮後の大きさ = 通信量の MB、${percent} は割合。#1527) */
    downloadProgress: string;
    /** 総量が分からないときの取得の量 (${received} は展開後の MB) */
    downloadReceived: string;
    failedTitle: string;
    /** 取得の失敗の種類 (`ClangFetchFailureKind`)。http は ${status} */
    failedHttp: string;
    failedNetwork: string;
    failedInterrupted: string;
    /** 次にできる操作の案内 */
    failedHint: string;
    retry: string;
    back: string;
  };

  // Human verification modal
  verification: {
    title: string;
    stepPrepare: string;
    stepChallenge: string;
    stepVerify: string;
    networkError: string;
    retryAttempt: string;
    retryCountdown: string;
  };

  // Terms of Service modal
  terms: {
    title: string;
    intro: string;

    // Operation Logging
    operationLogTitle: string;
    operationLogDesc: string;
    operationLogDetailHeading: string;
    operationLogKeystrokes: string;
    operationLogCursor: string;
    operationLogMouse: string;
    operationLogContent: string;
    operationLogClipboard: string;
    operationLogSearch: string;
    operationLogWindow: string;
    operationLogNote: string;

    // Hash Chain and Proof
    hashChainTitle: string;
    hashChainDesc: string;
    hashChainDetailHeading: string;
    hashChainSha256: string;
    hashChainCheckpoint: string;
    hashChainPosw: string;
    hashChainFingerprint: string;
    hashChainSeb: string;
    hashChainNote: string;

    // Bot Detection
    botDetectionTitle: string;
    botDetectionDesc: string;
    botDetectionDetailHeading: string;
    botDetectionInit: string;
    botDetectionExport: string;
    botDetectionNote: string;

    // Data Storage
    dataStorageTitle: string;
    dataStorageDesc: string;
    dataStorageDetailHeading: string;
    dataStorageCode: string;
    dataStorageEvents: string;
    dataStorageHash: string;
    dataStorageScreenshots: string;
    dataStorageSettings: string;
    dataStorageNote: string;

    // Screen Capture
    screenCaptureTitle: string;
    screenCaptureDesc: string;
    screenCaptureDetailHeading: string;
    screenCapturePermission: string;
    screenCaptureInterval: string;
    screenCaptureFocus: string;
    screenCaptureHash: string;
    screenCaptureStorage: string;
    screenCaptureNote: string;

    // Proof File Export
    exportTitle: string;
    exportDesc: string;
    exportDetailHeading: string;
    exportJson: string;
    exportScreenshots: string;
    exportManifest: string;
    exportReadme: string;
    exportNote: string;

    // Privacy and Considerations
    privacyTitle: string;
    privacyDesc: string;
    privacyDetailHeading: string;
    privacyBrowserInfo: string;
    privacyTypedContent: string;
    privacyScreenshots: string;
    privacyLocalOnly: string;
    privacyAnalytics: string;
    privacyExportWarning: string;
    privacyNote: string;

    agreeCheckbox: string;
    agreeButton: string;
  };

  // Screen capture
  /** 画面の上端の 1 行の帯 (#1559)。`brief` は帯に出す短い文 */
  notices: {
    more: string;
    details: string;
    brief: {
      saveFailed: string;
      sebOutside: string;
      externalTextInserted: string;
      externalTextRefused: string;
      inputConditionsUnknown: string;
    };
  };
  screenCapture: {
    requesting: string;
    permissionDenied: string;
    notSupported: string;
    captured: string;
    capturedPeriodic: string;
    capturedFocusLost: string;
    capturedFocusRegained: string;
    capturedManual: string;
    lockTitle: string;
    lockDescription: string;
    resumeButton: string;
    guideText: string;
    guideHint: string;
    // Error dialog
    errorTitle: string;
    errorUnknown: string;
    errorNotAllowed: string;
    errorNotAllowedDesc: string;
    errorNotSupported: string;
    errorNotSupportedDesc: string;
    errorNotReadable: string;
    errorNotReadableDesc: string;
    errorOverconstrained: string;
    errorOverconstrainedDesc: string;
    errorAborted: string;
    errorAbortedDesc: string;
    errorSecurityError: string;
    errorSecurityErrorDesc: string;
    errorOutOfMemory: string;
    errorOutOfMemoryDesc: string;
    errorMonitorRequired: string;
    errorMonitorRequiredDesc: string;
    errorStorageInitFailed: string;
    errorStorageInitFailedDesc: string;
    // Error solutions
    solutionTitle: string;
    solutionRefresh: string;
    solutionCloseOtherTabs: string;
    solutionCheckPermissions: string;
    solutionUseChrome: string;
    solutionSelectMonitor: string;
    solutionClearBrowserData: string;
    solutionRestartBrowser: string;
    solutionCheckHttps: string;
    solutionFreeMemory: string;
    // Screen share choice dialog
    choiceTitle: string;
    choiceDescription: string;
    startScreenShare: string;
    startScreenShareDesc: string;
    useWithoutScreenShare: string;
    useWithoutScreenShareDesc: string;
    // Opt-out confirmation dialog
    optOutConfirmTitle: string;
    optOutConfirmDescription: string;
    optOutWarning1: string;
    optOutWarning2: string;
    optOutWarning3: string;
    optOutConfirm: string;
    // Opt-out banner
    optedOutBanner: string;
    enableScreenShare: string;
    // Continue without screen share (lock overlay)
    continueWithoutButton: string;
  };

  // Status bar
  statusBar: {
    recording: string;
    events: string;
    line: string;
    column: string;
    synced: string;
    syncing: string;
    pending: string;
    /** 保存先の片方 (IndexedDB か sessionStorage) にだけ保存できた (#543) */
    degraded: string;
    /** どちらにも保存できなかった (#543) */
    failed: string;
    /** 言語の選択 (`#language-selector`) の名前 (aria-label) と、それを囲む `#language-status` の title (#736) */
    selectLanguage: string;
    /** ステータスバーの各項目の title (ツールチップ。#739) */
    proofStatusTitle: string;
    eventCountTitle: string;
    clockTitle: string;
    hashTitle: string;
    syncTitle: string;
    cursorPositionTitle: string;
  };

  // Tab management
  tabs: {
    verifiedTooltip: string;
    failedTooltip: string;
    failureTimeout: string;
    failureNetworkError: string;
    failureChallengeFailed: string;
    failureTokenFailed: string;
    failureUnknown: string;
  };

  // Notifications
  notifications: {
    authRunning: string;
    authFailed: string;
    authFailedReload: string;
    newTabCreated: string;
    defaultLanguageUnavailable: string;
    pasteDetected: string;
    internalPasteDetected: string;
    dropDetected: string;
    copyDetected: string;
    gettingDeviceInfo: string;
    initializingEditor: string;
    noActiveTab: string;
    alreadyRunning: string;
    languageNotExecutable: string;
    languageNotAllowed: string;
    /** 新しく選べない言語 (html / css。#953) へ変えようとした */
    languageNotSelectable: string;
    /** いまの作業を保存できず、問題の作業スペースへ移らなかった (#646) */
    workspaceMoveFailed: string;
    /** 授業の教材を保存できず、問題を開かなかった (作業スペースへ移らなかった。ADR-0715) */
    classMaterialsSaveFailed: string;
    /** 授業の教材を渡せないので実行しなかった (ADR-0715) */
    classMaterialsUnavailable: {
      /** 教材を読めない ({name}) */
      unreadable: string;
      /** 教材の中身が配布時と違う ({name}) */
      'sha256-mismatch': string;
      /** ほかにも渡せない教材がある ({count}) */
      others: string;
      /** 配布ファイルを読み込み直す案内 */
      reload: string;
    };
    /** 前の記録を再開したが、選んだ問題パッケージの内容はその記録の試験と違う (#889) */
    examPackageChanged: string;
    runtimeNotFound: string;
    executionFailed: string;
    compilationStarted: string;
    executionStarted: string;
    codeExecution: string;
    /** 新しい版が別のタブで開かれ、IndexedDB の接続を閉じた (#325) */
    storageVersionChange: string;
    /** IndexedDB の接続が強制的に閉じられ、開き直せなかった (#325) */
    storageConnectionLost: string;
    /** 保存が容量切れらしい失敗 (`isStorageFullError`) になった。セッション中 1 回だけ出す (#626) */
    storageFull: string;
  };

  // Export
  // 提出前セルフレビュー (ADR-0022)
  selfReview: {
    title: string;
    lead: string;
    duration: string;
    edits: string;
    runs: string;
    pauses: string;
    /** ZIP に入るファイルの見出し (#1311) */
    files: string;
    fileClosed: string;
    noteLabel: string;
    notePlaceholder: string;
    noteHint: string;
    cancel: string;
    proceed: string;
    recorded: string;
  };

  export: {
    preAuthFailed: string;
    cancelled: string;
    /** 書き出した全タブの proof.json が自己検証に通った (#586 / #779)。`${count}` = 証明の件数。検証の範囲 (証明だけ) も言う (#1184) */
    zipSuccessVerified: string;
    /** 自己検証で 1 つでも invalid があった (#586)。ダウンロードは済んでいる */
    verifyFailed: string;
    /** 自己検証が例外で終わり、合否が分からない (#1184)。ダウンロードは済んでいる */
    verifyUnavailable: string;
    /**
     * 授業の生成物が合計の上限 (5 MiB) を超え、入れなかったタブがある (#1258)。検証の結果の通知と 1 つの通知にする。
     * `${message}` = 検証の結果の文 (`zipSuccessVerified` / `verifyFailed` / `verifyUnavailable`。句点で終わらない)。
     * 文のつなぎ方 (en は ". "、ja は「。」) はこの文が持つ。`${files}` = 入れなかったタブのソースの名前 (", " 区切り)
     */
    classOutputsOmitted: string;
    zipFailed: string;
    /** 書き出すタブが無い (#779) */
    noTabs: string;
    /** 救出 ZIP を出した (#544) */
    rescueSuccess: string;
    /** ZIP を作れず単一 JSON で救出した (#544) */
    rescueJsonFallback: string;
    /** 救出ファイルを作れなかった (#544) */
    rescueFailed: string;
    progressTitle: string;
    phaseVerification: string;
    phasePreparing: string;
    phaseScreenshots: string;
    phaseGenerating: string;
    statusVerification: string;
    statusPreparing: string;
    statusScreenshots: string;
    statusGenerating: string;
    statusComplete: string;
    /** 記録キュー排出待ちの進捗 (#225)。`${count}` = 残件数 */
    statusDraining: string;
    /** 排出できず export を中止したときの通知 (#225) */
    queueNotDrained: string;
  };

  // Terminal / Runtime
  terminal: {
    title: string;
    cRuntime: string;
    cppRuntime: string;
    jsRuntime: string;
    tsRuntime: string;
    pythonRuntime: string;
    p5Runtime: string;
    notAvailable: string;
    runHint: string;
    resetRuntime: string;
    runtimeResetComplete: string;
    runtimeResetting: string;
    /** 「入力終了」ボタンの文字 (#707) */
    endInput: string;
    /** 「入力終了」ボタンの title (EOF の説明) */
    endInputTitle: string;
    /** p5.js の描画の見出しと iframe の title (#1295) */
    drawing: string;
    closeDrawing: string;
  };

  // ターミナルのコマンド行 (#1619)
  shell: Record<ShellMessageKey, string> & {
    /** 言語の説明の下に出す案内 */
    hint: string;
  };

  // p5.js の canvas の保存 (#1297)
  drawing: {
    saveImage: string;
    noCanvas: string;
    saveTimeout: string;
    saveFailed: string;
    /** `save()` か `saveCanvas()` を呼んだときに、ターミナルに 1 回だけ出す案内 */
    saveUnsupported: string;
  };

  // Log viewer
  logViewer: {
    position: string;
    rangeLength: string;
    deleted: string;
    inserted: string;
    direction: string;
    multiLine: string;
    contentChange: string;
    cursorMove: string;
    selectionChange: string;
    externalInput: string;
    editorInit: string;
    snapshot: string;
    mouseOperation: string;
    rangeSelection: string;
    characterInput: string;
    codeExecStart: string;
    codeExecResult: string;
    outcomeSuccess: string;
    outcomeFailure: string;
    outcomeError: string;
    outcomeAborted: string;
    outcomeTimeout: string;
    codeExecFile: string;
    codeExecExit: string;
    codeExecElapsed: string;
    reflectionNote: string;
    languageSet: string;
  };

  // Event descriptions (for tracking)
  events: {
    keyDown: string;
    keyUp: string;
    dwellTime: string;
    tabActive: string;
    tabInactive: string;
    windowFocused: string;
    windowBlurred: string;
    windowResize: string;
    initialWindowSize: string;
    networkOnline: string;
    networkOffline: string;
    initialNetworkState: string;
    environmentProbe: string;
    online: string;
    offline: string;
    mousePosition: string;
    paste: string;
    drop: string;
    selectionClear: string;
    selectionCount: string;
    terminalInput: string;
    screenShareStart: string;
    screenShareStop: string;
    screenShareResumed: string;
    screenShareOptOut: string;
    screenshotFailed: string;
    /** SEB で開く指定の問題を SEB の外で開いた (#1054 / #1051) */
    sebAbsent: string;
    /** SEB の中で読んだ設定の値を、サーバが署名した (#1052) */
    sebAttestation: string;
    sessionResumed: string;
  };

  // Operation types (input detection)
  operations: {
    input: string;
    enter: string;
    delete: string;
    multiCharDelete: string;
    tab: string;
    imeInput: string;
    multiLineChange: string;
    paste: string;
    drop: string;
    bulkDelete: string;
    undo: string;
    redo: string;
    replace: string;
    internalPaste: string;
  };

  // About dialog
  about: {
    appVersion: string;
    proofVersion: string;
    storageVersion: string;
    commit: string;
    lastUpdate: string;
    buildDate: string;
    viewOnGithub: string;
    licenses: string;
  };

  // Duplicate instance detection
  duplicateInstance: {
    title: string;
    description: string;
    hint: string;
    closeThisTab: string;
  };

  // 別のタブに同じセッションを再開され、このタブが読み取り専用になった (#237)
  instanceConflict: {
    title: string;
    description: string;
    hint: string;
    rescue: string;
    closeThisTab: string;
  };

  // 起動失敗の画面 (#325)
  bootFailure: {
    title: string;
    description: string;
    blockedHint: string;
    reload: string;
    detail: string;
  };

  // 起動時の空き容量の試験で書けなかったときの警告 (#626)
  storageLow: {
    title: string;
    description: string;
    hint: string;
    continue: string;
    retry: string;
  };

  // Unsupported browser detection
  unsupportedBrowser: {
    title: string;
    description: string;
    untestedNote: string;
    hint: string;
  };

  // Welcome screen
  welcome: {
    title: string;
    tagline: string;
    startSection: string;
    newFile: string;
    importTemplate: string;
  };

  // Idle timeout
  idleTimeout: {
    warningTitle: string;
    warningMessage: string;
    countdownLabel: string;
    continueButton: string;
    suspendedTitle: string;
    suspendedMessage: string;
    suspendedHint: string;
    resumeButton: string;
    titleFlash: string;
  };

  // Template import
  template: {
    confirmTitle: string;
    templateName: string;
    fileCount: string;
    author: string;
    description: string;
    filesToCreate: string;
    warningExistingTabs: string;
    import: string;
    importing: string;
    success: string;
    partialSuccess: string;
    error: string;
    readError: string;
    invalidFormat: string;
    unnamedTemplate: string;
    dropTitle: string;
    dropHint: string;
  };

  // Session recovery dialog
  sessionRecovery: {
    title: string;
    message: string;
    lastActive: string;
    tabs: string;
    eventCount: string;
    warning: string;
    resume: string;
    startFresh: string;
    resuming: string;
    clearing: string;
    /** exam 以外の注意書き (「新規」の後に残すか消すかを選べる。#317) */
    warningKeep: string;
    /** 「新規」の 2 段目 (#317) */
    freshMessage: string;
    keepHint: string;
    deleteHint: string;
    keepPrevious: string;
    deleteAll: string;
    back: string;
    starting: string;
  };

  // 閉じたタブの一覧 (#317)
  closedTabs: {
    title: string;
    description: string;
    empty: string;
    /** ${language} / ${count} / ${time} */
    itemMeta: string;
    reopen: string;
    close: string;
    loadFailed: string;
    reopenFailed: string;
  };

  // 復元時に証明と食い違った元のコードの通知 (#413)
  unprovenContent: {
    title: string;
    message: string;
    messageSequenceGap: string;
    messageRetiredSpec: string;
    tabSummary: string;
    showDiff: string;
    download: string;
    diffLabel: string;
    note: string;
    close: string;
  };

  // Exam mode (ADR-0006 / ADR-0008)
  exam: {
    problemPlaceholder: string;
    /** 再開した試験の問題文を読めないとき (#1322) */
    problemUnavailable: string;
    fullscreenWarning: string;
    /** SEB で開く指定の問題を SEB の外で開いたときの常時の警告 (#1054 / #1051) */
    sebOutsideWarning: string;
    /** 試験の入力条件 (#1322 / ADR-1017)。前の 2 つは監督コードを入れる前の画面にも出す */
    inputConditions: {
      sebRequired: string;
      externalTextDenied: string;
      externalTextAllowed: string;
      assistOff: string;
      assist: { completion: string; brackets: string; indent: string; separator: string };
      unknown: string;
    };
    /** 試験中に条件と合わない状態が続くとき (#1326 / ADR-1027)。文は決定 2 のとおり */
    consultation: {
      externalTextRefused: string;
      externalTextInserted: string;
      saveFailed: string;
      savedHere: string;
      recheck: string;
      unchanged: string;
      details: string;
      dismiss: string;
      whatHappened: string;
      reasons: Record<'seb-outside' | 'external-text-inserted' | 'external-text-refused', string>;
      when: string;
      lastSaved: string;
      notSavedYet: string;
      examName: string;
      copy: string;
      copied: string;
      copyFailed: string;
    };
    enterFullscreen: string;
    fsEntered: string;
    fsExited: string;
    fsDenied: string;
    fsUnavailable: string;
    submitNote: string;
    downloadButton: string;
    /** 問題パネルの救出ボタン (#544) */
    rescueButton: string;
    toggleProblem: string;
    gate: {
      title: string;
      description: string;
      /** 監督コードなしの試験 (#1624) を読み込んだとき */
      descriptionWithoutCode: string;
      /** `/exam` の入口でファイルだけを選ぶ段 (#889) */
      fileStepTitle: string;
      fileStepDescription: string;
      packageLabel: string;
      dropHint: string;
      codeLabel: string;
      startButton: string;
      unlocking: string;
      errorNoFile: string;
      errorNoCode: string;
      errorInvalidFile: string;
      errorNewerFormat: string;
      errorUnsupportedFormat: string;
      /** 旧い形式 (legacy) の `.tcexam`。既定の editor は開かない (#937 / #916 の決定 3) */
      errorLegacyFormat: string;
      /** examId か variant を作業スペースの URL にできない (#889) */
      errorUnusableId: string;
      /** 保存領域に書けず、試験の作業スペースへ移れなかった (#889) */
      errorMoveFailed: string;
      /** 試験を開くリンクから、問題パッケージを読めなかった (#1603) */
      errorInvalidLink: string;
      errorUntrusted: string;
      errorWrongCode: string;
      errorUnlockFailed: string;
      /** ゲート内の人間確認 (Turnstile の先行取得。#236) */
      attestationPending: string;
      attestationVerified: string;
      attestationFailed: string;
      /** 解錠の前に確かめた入力環境 (#1325 / ADR-1024) */
      environment: {
        sebOutside: string;
        automationSigns: string;
        notChecked: string;
        /** 続けて確かめられなかったとき */
        notCheckedAgain: string;
        canStart: string;
        recheck: string;
        checking: string;
        cleared: string;
      };
    };
  };

  // プログラムの引数 (#712)。ターミナルの見出しのボタンとダイアログ。引数は proof に記録しない
  runArgs: {
    /** ボタンの文字 */
    button: string;
    /** ボタンの title (C / C++ のタブ) */
    buttonTitle: string;
    /** ボタンの title (引数を渡せない言語のタブ。ボタンは押せない) */
    unsupportedTitle: string;
    dialogTitle: string;
    /** ダイアログの説明 (シェルの解釈をしない・空の欄は空文字列・記録しない) */
    description: string;
    /** 上限の案内 ({maxCount} / {maxLength}) */
    limits: string;
    /** 引数が 1 つも無いときの表示 */
    empty: string;
    add: string;
    /** 行の削除ボタンの aria-label ({index} は 1 始まり) */
    remove: string;
    /** 入力欄の aria-label ({index} は 1 始まり) */
    argLabel: string;
    /** 保存しなかった理由 ({max} / {index}) */
    errorTooMany: string;
    errorTooLong: string;
    errorNul: string;
    /** 検査は通ったが localStorage に書き込めず、保存しなかった (容量切れ・使えない環境) */
    errorStorage: string;
  };

  // 入力ファイルと生成物 (#705)。ターミナルの見出しのボタンとダイアログ。ファイルはメモリにだけ持ち、proof に記録しない
  runFiles: {
    /** アクティブなタブの言語では使われないことの案内 */
    unsupported: string;
    inputsHeading: string;
    add: string;
    /** 一覧から外すボタンの名前 ({name}) */
    remove: string;
    /** 追加を断ったときの見出し (下に理由の一覧) */
    notAdded: string;
    /** どのタブの実行か ({name}) */
    outputsOwner: string;
    /** 使い方のページへのリンク (案内か理由が出ている間だけ) */
    help: string;
    /** ダウンロードのボタンの名前 ({name}) */
    download: string;
    /** 回収できなかったときの見出し (下に理由の一覧) */
    notCollected: string;
    /** 次の実行に渡せないときの見出し (下に理由の一覧。理由は `inputIssues`。#1306) */
    notCarried: string;
    /** どこに置かれ、いつ消え、何に入らないか */
    storage: string;
    /** ターミナルに出す行 ({count}) */
    terminalFiles: string;
    terminalIssues: string;
    /** 追加を断った理由 (code-runtime の検査の理由と、ブラウザが読めなかった `read-failed`) */
    inputIssues: Record<InputFileIssueCode | 'read-failed', string>;
    /** 回収できなかった理由 */
    outputIssues: Record<OutputFileIssueCode, string>;
    /** 授業・課題の作業スペースで、入力の代わりに出す配られた教材 (ADR-0715。読み取り専用) */
    materials: {
      inputsHeading: string;
      /** 教材の行の title ({name}) */
      readOnly: string;
      /** 教材を読めなかったときの見出し (下に理由の一覧) */
      notRead: string;
      /** 教材と生成物がどこに置かれ、いつ消え、何に入らないか */
      storage: string;
      /** 教材を読めなかった理由 */
      issues: {
        unreadable: string;
        'sha256-mismatch': string;
      };
    };
  };

  // 一緒にコンパイルするファイル (#713 / ADR-0066)。ターミナルの見出しのボタンとダイアログ、実行を断ったときの通知。
  // 選んだ集合はタブの ID でモード別の localStorage に持ち、proof には記録しない (実行の start の sources だけが残る)
  programSources: {
    /** ボタンの文字 */
    button: string;
    /** ボタンの title (入口になれる C のタブ) */
    buttonTitle: string;
    /** ボタンの title (C 以外のタブ・タブなし。ボタンは押せない) */
    unsupportedTitle: string;
    /** ボタンの title (C のヘッダ `.h` のタブ。ボタンは押せず、保存した選択は無視してこのタブだけを実行する) */
    headerTitle: string;
    dialogTitle: string;
    /** 入口のタブの名前 ({name}) */
    entry: string;
    /** 何を選ぶか・.c と .h の扱い・選ばないとき・記録は入口のタブだけ */
    description: string;
    /** 候補の一覧の見出し */
    candidatesHeading: string;
    /** ほかに C のタブが無いときの案内 (新しいタブの言語を C にして add.c / add.h と名付ける) */
    noCandidates: string;
    /** 選べる数を超えた ({max}。入口を除く数) */
    errorTooMany: string;
    /** localStorage に書き込めず、保存しなかった (容量切れ・使えない環境) */
    errorStorage: string;
    /** 名前の検査で実行を断ったときの通知 ({name} はタブの名前、{max} は入口を含む上限) */
    issues: Record<ProgramSourceIssueCode, string>;
  };

  // 問題パネルの入出力例 (#648 / ADR-0048)。判定はせず、受講者が自分で見比べる
  problemExamples: {
    heading: string;
    instructions: string;
    input: string;
    output: string;
    noInput: string;
    copy: string;
    copied: string;
  };

  // 授業モード (/class, ADR-0014)
  class: {
    loader: {
      title: string;
      description: string;
      packageLabel: string;
      dropHint: string;
      loadButton: string;
      skipButton: string;
      errorInvalidFile: string;
      /** このエディタより新しい版の配布物 (ADR-0715) */
      errorNewerVersion: string;
      /** 教材が規則に合わない (下に一覧。ADR-0715) */
      errorInvalidMaterials: string;
      /** 教材の誤りの理由 (shared の `ClassMaterialIssueCode`) */
      materialIssues: Record<ClassMaterialIssueCode, string>;
    };
  };
}
