import type {
  AvailableRecordedOperations,
  CharacterOrigin,
  ClassSebEvidence,
  RecordedAssistState,
  RecordedEnvironmentProbe,
  RecordedSearch,
  SebMatchCode,
  ExternalInputCode,
  TypingAssistCode,
  TypingAssistItem,
} from '@typedcode/shared';
import type { RecordKind, TimeKind } from '../services/submissionRows.js';

/**
 * Translation keys for Verify application
 */
export interface VerifyTranslationKeys {
  // Index signature for dynamic key access
  [key: string]: unknown;

  // Common
  common: {
    cancel: string;
    close: string;
    delete: string;
    files: string;
    file: string;
    reset: string;
  };

  // beta のビルドの印・注意書き・安定版へのリンク (#1103)
  beta: {
    badge: string;
    message: string;
    openStable: string;
  };

  // Settings
  settings: {
    language: string;
    about: string;
    verifyMode: string;
  };

  // Activity bar
  /** タイトルバーの欄と Ctrl/Cmd+P (#1636) */
  quickOpen: {
    label: string;
    placeholder: string;
    empty: string;
  };
  activityBar: {
    explorer: string;
    /** タイトルバーの、エクスプローラーの開閉 (#1636) */
    toggleSidebar: string;
    settings: string;
    themeToggle: string;
    openEditor: string;
    github: string;
  };

  // Sidebar
  sidebar: {
    title: string;
    addFile: string;
    addFolder: string;
    emptyMessage: string;
    removeFile: string;
    removeFolder: string;
    removeTitle: string;
    removeConfirm: string;
  };

  // Welcome panel
  welcome: {
    title: string;
    subtitle: string;
    dropText: string;
    dropHint: string;
    browseButton: string;
    shortcutOpen: string;
  };

  // Verification progress
  progress: {
    verifying: string;
    metadataStep: string;
    metadataDesc: string;
    chainStep: string;
    chainDesc: string;
    samplingStep: string;
    samplingDesc: string;
    completeStep: string;
    completeDesc: string;
    statusRunning: string;
    statusDone: string;
    statusError: string;
    statusSkipped: string;
    statusFallback: string;
    statusNoCheckpoints: string;
    chainDetail: string;
    samplingDetail: string;
    samplingDetailWithTotal: string;
    /** 進捗表示のキャンセルボタン (#331) */
    cancel: string;
    /** キャンセル後の再検証ボタン (#331) */
    retry: string;
    /** キャンセルしたタブの見出し (#331) */
    cancelled: string;
  };

  // Result panels
  result: {
    statusVerifying: string;
    /** 最上部の見出し (整合性)。選び方は `services/verdictHeadline.ts`。`headlineBrokenChain` は `${index}` を受ける (#1441) */
    headlineIntact: string;
    headlineBrokenChain: string;
    headlineContentMismatch: string;
    headlineRootMismatch: string;
    headlineMetadataMismatch: string;
    headlineRecordMismatch: string;
    headlineScreenshotMismatch: string;
    headlineExamMismatch: string;
    headlineNotEvaluated: string;
    /** 見出しの下の、時刻の文 (shared の `TemporalLevel` ごと) */
    timeAnchored: string;
    timePartial: string;
    timeUnanchored: string;
    timeExamT0: string;
    typingPure: string;
    typingExternal: string;
    typingUnverifiedInternalPaste: string;
    timesCount: string;
    externalInputYes: string;
    externalInputNo: string;
    externalInputUnverified: string;
    externalInputMixed: string;
    internalPasteVerified: string;
    eventsUnit: string;
    screenshotsMissing: string;
    screenshotsMissingAndTampered: string;
    imageLoadFailed: string;
    sourceMismatchBanner: string;
    statEvents: string;
    statTime: string;
    statSpeed: string;
    typing: string;
    pasteCount: string;
    internalPasteCount: string;
    externalInput: string;
    hashChain: string;
    verificationMethod: string;
    eventCount: string;
    screenshotVerification: string;
    screenshotsAllVerified: string;
    screenshotsSomeInvalid: string;
    screenshotsChainOnly: string;
    monitoringEvidence: string;
    monitoringScreenshotsVerified: string;
    monitoringScreenshotsIncomplete: string;
    monitoringScreenshotsNone: string;
    monitoringScreenshotsNotInspectable: string;
    monitoringShareNotRecorded: string;
    monitoringShareOptedOut: string;
    monitoringShareContinuous: string;
    monitoringShareGaps: string;
    monitoringObservation: string;
    monitoringAbsences: string;
    monitoringAbsencesWithoutCapture: string;
    monitoringLongestCaptureInterval: string;
    monitoringObservationNote: string;
    monitoringNote: string;
    screenshotsNotChecked: string;
    posw: string;
    poswSkipped: string;
    poswFull: string;
    poswFailed: string;
    poswNotReached: string;
    poswNone: string;
    iterations: string;
    totalTime: string;
    analysis: string;
    anchoring: string;
    anchoringStatus: string;
    anchoringCoverage: string;
    anchoringTemporal: string;
    anchoringVerified: string;
    anchoringInvalid: string;
    anchoringUnavailable: string;
    anchoringNone: string;
    anchoringPostHoc: string;
    anchoringSparse: string;
    anchoringUnsignedTail: string;
    anchoringLastSigned: string;
    // 詳細展開セクション
    anchoringDetailsToggle: string;
    anchoringSectionKeys: string;
    anchoringSectionRange: string;
    anchoringSectionTemporal: string;
    anchoringSectionChecks: string;
    anchoringSectionFailures: string;
    anchoringKeyStatus: string;
    anchoringKeyStatusActive: string;
    anchoringKeyStatusRevoked: string;
    anchoringKeyStatusUnknown: string;
    anchoringKeyAlgorithm: string;
    anchoringKeyDescription: string;
    anchoringKeyValidFrom: string;
    anchoringKeyValidUntil: string;
    anchoringKeyRevokedAt: string;
    anchoringFirstSeenAt: string;
    anchoringInitialChainHash: string;
    anchoringFirstAnchor: string;
    anchoringLastAnchor: string;
    anchoringAnchorAt: string;
    anchoringAnchorTimestamp: string;
    anchoringServerSpan: string;
    anchoringEventSpan: string;
    anchoringEventLead: string;
    anchoringClientSpan: string;
    anchoringRatio: string;
    anchoringPostHocCriteria: string;
    anchoringPostHocFlagged: string;
    anchoringPostHocClear: string;
    anchoringTotalCheckpoints: string;
    anchoringSignedCount: string;
    anchoringValidCount: string;
    anchoringNoFailures: string;
    anchoringFailedAt: string;
    anchoringWarningRevoked: string;
    // 仕様と言語の履歴 (typing-proof@2。#934)
    specTitle: string;
    specId: string;
    specLanguageHistory: string;
    specHistoryEvent: string;
    specHistoryEmpty: string;
    specHistoryUnavailable: string;
    // 試験束縛 (ADR-0006)
    examBinding: string;
    examProblem: string;
    examSelfReported: string;
    examRootBinding: string;
    examProctorCode: string;
    examNoProctorCode: string;
    examSignature: string;
    examPackageHash: string;
    examContentHash: string;
    examTimeBox: string;
    examStarter: string;
    examStarterNotEvaluated: string;
    examLanguage: string;
    examLanguageNotEvaluated: string;
    examSeb: string;
    examSebMatch: string;
    examSebOpenedOutside: string;
    examSebMismatch: string;
    examSebNotRecorded: string;
    examPackageNote: string;
    examLoadPackage: string;
    examPass: string;
    examFail: string;
    examRootBound: string;
    examRootUnbound: string;
    examBound: string;
    examFailed: string;
  };

  // Chain panel
  chain: {
    valid: string;
    invalid: string;
    errorDetails: {
      header: string;
      position: string;
      type: string;
      message: string;
      expectedHash: string;
      computedHash: string;
      timestampDetail: string;
      errorTypes: {
        sequence: string;
        timestamp: string;
        previousHash: string;
        posw: string;
        hash: string;
        segmentEnd: string;
        unknown: string;
      };
    };
  };

  // Metadata panel
  metadata: {
    pureTyping: string;
    externalInputDetected: string;
    noPasteDetected: string;
    pasteDropCount: string;
  };

  // Screenshot capture type labels (lightbox / overlay / chart tooltips)
  screenshot: {
    typePeriodic: string;
    typeFocusLost: string;
    typeFocusRegained: string;
    typeManual: string;
    typeOther: string;
  };

  // Screenshot lightbox
  lightbox: {
    /** ダイアログの名前 (画面には出さず、読み上げだけに使う) */
    title: string;
    /** 画像の代替テキスト */
    alt: string;
    close: string;
    prev: string;
    next: string;
    type: string;
    time: string;
    resolution: string;
    hashVerification: string;
    verified: string;
    unverified: string;
  };

  // Status bar
  statusBar: {
    /** 左端の、アプリの名前 (#1432) */
    app: string;
    ready: string;
    verifying: string;
    /** `${checked}` = キャンセルを除いた件数 (検証完了後の集約。#282)。合格とは言わない (#1441) */
    summary: string;
    /** `${failed}` (失敗を含むときだけ summary に併記) */
    summaryFailed: string;
    /** `${cancelled}` (キャンセルした proof があるときだけ summary に併記。#331) */
    summaryCancelled: string;
  };

  // Charts
  charts: {
    integrated: string;
    timeline: string;
    mouseTrajectory: string;
    mouseNone: string;
    keys: string;
    dwell: string;
    flight: string;
    mouse: string;
    eventFilter: string;
    axisTime: string;
    secondsShort: string;
    datasets: {
      typingSpeed: string;
      internalPaste: string;
      periodicCapture: string;
      focusLostCapture: string;
      focusRegainedCapture: string;
      manualCapture: string;
      otherCapture: string;
      humanAttestation: string;
      preExportAttestation: string;
      networkStatusChange: string;
      contentSnapshot: string;
    };
    tooltips: {
      screenshotMissing: string;
      screenshotTampered: string;
      screenshotVerified: string;
      screenshotNotChecked: string;
      humanAttestation: string;
      externalInput: string;
      internalPaste: string;
      termsAccepted: string;
      preExportAttestation: string;
      editorInitialized: string;
      networkStatusChange: string;
      codeExecution: string;
      terminalInput: string;
      screenShareStart: string;
      screenShareStop: string;
      templateInjection: string;
      windowResize: string;
      contentSnapshot: string;
    };
    categories: {
      content: string;
      cursor: string;
      input: string;
      window: string;
      system: string;
      auth: string;
      execution: string;
      capture: string;
    };
    events: {
      contentChange: string;
      contentSnapshot: string;
      externalInput: string;
      cursorPositionChange: string;
      selectionChange: string;
      keyDown: string;
      keyUp: string;
      mousePositionChange: string;
      focusChange: string;
      visibilityChange: string;
      windowResize: string;
      editorInitialized: string;
      networkStatusChange: string;
      humanAttestation: string;
      preExportAttestation: string;
      termsAccepted: string;
      codeExecution: string;
      terminalInput: string;
      screenshotCapture: string;
      screenShareStart: string;
      screenShareStop: string;
      screenShareOptOut: string;
      templateInjection: string;
      copyOperation: string;
      sessionResumed: string;
      fullscreenChange: string;
      environmentProbe: string;
      examOpened: string;
      languageSet: string;
      reflectionNote: string;
      searchPerformed: string;
      replacePerformed: string;
      screenshotFailed: string;
      checkpointReceived: string;
      sebAttestation: string;
      sebAbsent: string;
    };
  };

  // Trust calculation
  trust: {
    screenShareOptOut: string;
    /** 結果は不合格なのに、どの検査の issue にも当たらないときの理由 */
    issueUnspecified: string;
    issueMetadataInvalid: string;
    issueChainInvalid: string;
    issueScreenshotsTampered: string;
    issueScreenshotsMissing: string;
    issueScreenshotsChainOnly: string;
    issueSubmissionMismatch: string;
    issueSubmissionMissing: string;
    issueSubmissionAmbiguous: string;
    issueSubmissionUncheckable: string;
    issueAnchoringInvalid: string;
    issueAnchoringMissing: string;
    issueAnchoringPostHoc: string;
    issueAnchoringSparse: string;
    issueSessionTokenMismatch: string;
    /** 検証できない session start token (#329)。code ごとの文言。unknownKey は `${keyId}` を受ける。 */
    issueSessionTokenUntrusted: {
      unknownKey: string;
      invalid: string;
      fingerprintMismatch: string;
    };
    issueRootNotAnchored: string;
    /**
     * 信頼しない環境 (staging / beta) の鍵の時刻証拠 (#321 / #845)。`${environment}` (鍵の環境) と `${keyId}`
     * (registry の keyId) を受ける。どちらも複数はカンマ区切り。
     * root (session start token) と署名 cp で文言を分ける。
     */
    issueRootUntrustedKeyEnvironment: string;
    issueAnchoringUntrustedKeyEnvironment: string;
    issueNotPureTyping: string;
    issueExamBindingFailed: string;
    issueExamUnverified: string;
    issueExamPackageNotApplicable: string;
    issuePoswSkipped: string;
    issueVersionUnsupported: string;
    issueVersionMalformed: string;
    issueStructureInvalid: string;
    components: {
      metadata: string;
      version: string;
      chain: string;
      posw: string;
      screenshots: string;
      source: string;
      anchoring: string;
      exam: string;
      typing: string;
    };
  };

  // Typing pattern analysis
  // プロセス要約 (Phase 8 W3)
  // 検証 1 件の画面の枠 (#1442)
  layout: {
    code: string;
    panel: string;
    side: string;
    viewProcess: string;
    viewEvidence: string;
    viewScreens: string;
    checked: string;
    writing: string;
    writingNote: string;
    /** 検査していない答案 (対応していない版・構造不正) の、タイムラインと「書き方」に添える */
    notChecked: string;
    showEvidence: string;
    togglePanel: string;
    toggleSide: string;
    processUnreadable: string;
    operationsNone: string;
  };
  /** 提出物の一覧 (#1443)。`record` と `anchor` は、行の印の種類ごとの短い文 */
  submissions: {
    title: string;
    open: string;
    filter: string;
    attentionOnly: string;
    attentionNote: string;
    checking: string;
    intact: string;
    shown: string;
    noMatch: string;
    keyboardHint: string;
    columnName: string;
    columnFiles: string;
    columnProcess: string;
    processSpan: string;
    processNote: string;
    columnTime: string;
    timeNote: string;
    columnLength: string;
    lengthNote: string;
    columnRecord: string;
    columnAnchor: string;
    length: string;
    lane: string;
    notCheckedValues: string;
    moreFiles: string;
    ofFiles: string;
    record: Record<RecordKind, string>;
    anchor: Record<TimeKind, string>;
  };
  timeline: {
    title: string;
    empty: string;
  };
  lanes: {
    title: string;
    inserted: string;
    deleted: string;
    runs: string;
    copies: string;
    away: string;
    scaleNote: string;
  };
  screens: {
    none: string;
    verified: string;
    missing: string;
    mismatch: string;
    unverified: string;
  };
  process: {
    title: string;
    duration: string;
    inserted: string;
    deleted: string;
    deletionRatio: string;
    executions: string;
    pauses: string;
    focusLosses: string;
    externalInputs: string;
    unverifiedInternalPastes: string;
    reflectionNotes: string;
    chars: string;
    kindFirstRun: string;
    kindFirstFailedRun: string;
    kindFirstSuccessAfterFailure: string;
    kindLongestPause: string;
    kindLargestDeletion: string;
    kindLargestInsertion: string;
    kindFocusBurst: string;
    kindExternalInput: string;
    kindUnverifiedInternalPaste: string;
    // 再生して見る場所の候補 (#1019)。不正の判定に見える言い方をしない
    intervals: {
      title: string;
      split: string;
      unsplit: string;
      candidatesNote: string;
      noCandidates: string;
      noInput: string;
      failed: string;
      rest: string;
      noInputCount: string;
      lackingSamplesCount: string;
      unattributed: string;
      jump: string;
      events: string;
      between: string;
      checkpoint: string;
      recordStart: string;
      recordEnd: string;
      deviceDuration: string;
      otherEvidence: string;
      lackingSamples: string;
    };
  };

  // 入力条件の照合 (#1324・#1315)。値の名前は shared の照合の結果のコードそのもの
  inputConditions: {
    title: string;
    notVerified: string;
    externalInput: string;
    externalCodes: Record<ExternalInputCode, string>;
    externalPositions: string;
    unconfirmedPastes: string;
    more: string;
    assistCodes: Record<TypingAssistCode, string>;
    assistTurnedOff: string;
    assistDifferences: string;
  };
  // 授業の教材の照合 (ADR-0715 / #1258)。値の名前は shared の `ClassAttachmentCheck` のコードそのもの
  classMaterials: {
    title: string;
    load: string;
    howTo: string;
    unavailable: string;
    badgeNotCompared: string;
    badgeUnavailable: string;
    problem: string;
    codes: {
      match: string;
      mismatch: string;
      unlisted: string;
      'problem-mismatch': string;
      'not-applicable': string;
      unidentified: string;
    };
    descriptions: {
      match: string;
      mismatch: string;
      unlisted: string;
      'problem-mismatch': string;
      'not-applicable': string;
      unidentified: string;
    };
    /** `unlisted` の理由 */
    listings: {
      'not-listed': string;
      'no-list': string;
      'invalid-list': string;
    };
    differences: {
      missing: string;
      extra: string;
      changed: string;
    };
    outputs: string;
    outputStatuses: {
      none: string;
      included: string;
      omitted: string;
    };
    amount: string;
    more: string;
    omitted: string;
    otherSource: string;
    /** SEB の記録と Config Key の照合 (#1639)。値の名前は shared の `ClassSebEvidence` のコードそのもの */
    seb: {
      title: string;
      codes: Record<ClassSebEvidence['code'], string>;
      /** カードのバッジの文 (知らせることがあるときだけ) */
      badges: Record<Exclude<SebMatchCode, 'seb-match'>, string>;
      mismatched: string;
      absent: string;
      untrusted: string;
      matchNote: string;
      attentionNote: string;
    };
    advisory: string;
  };

  // 署名チェックポイントを受け取った記録から読める時刻の範囲 (#1147)。「A の発行より後、B の発行より前」とだけ書き、理由は書かない
  receipts: {
    title: string;
    valueNotRecorded: string;
    valueNotShown: string;
    valueNoRecord: string;
    notRecordedBySpec: string;
    checkFailed: string;
    noRecord: string;
    count: string;
    events: string;
    after: string;
    before: string;
    unbounded: string;
    longestOnly: string;
    missingCheckpoint: string;
    untrustedEnvironment: string;
  };

  // 操作の記録 (typing-proof@2 で増えた記録。#1145)。内部の名前 (`edit.kind` など) は画面に出さず、この表の言葉で出す
  operations: {
    title: string;
    characterOrigins: string;
    /** 累計と残りの数え方 */
    originsNote: string;
    /** 残った文字の合計が答案の長さと合わなかった (0 文字ではない) */
    originsNotCounted: string;
    originCount: string;
    origins: Record<CharacterOrigin | 'total', string>;
    /** 内部コピーの内訳 (写した元の由来) */
    copySources: { external: string; unknown: string };
    editCauses: string;
    replacementSources: string;
    findReplace: string;
    others: string;
    screenshotFailures: string;
    lastProbe: string;
    /** この版では記録しない (0 件ではない) */
    notRecordedBySpec: string;
    /** 検査を通らなかったので中身を出さない */
    chainCheckFailed: string;
    /** 記録する版だが、記録が無い */
    noRecord: string;
    badgeNotRecorded: string;
    badgeNotShown: string;
    badgeGaps: string;
    edits: string;
    insertedChars: string;
    times: string;
    matchCount: string;
    matchCountUnknown: string;
    unrecorded: string;
    truncated: string;
    empty: string;
    sinceStart: string;
    optionRegex: string;
    optionMatchCase: string;
    optionWholeWord: string;
    optionPreserveCase: string;
    action: { search: string; replace: string };
    kinds: Record<AvailableRecordedOperations['editCauses'][number]['kind'], string>;
    sources: Record<RecordedSearch['querySource'], string>;
    failureReasons: Record<AvailableRecordedOperations['screenshotFailures']['reasons'][number]['reason'], string>;
    probeTriggers: Record<RecordedEnvironmentProbe['trigger'], string>;
    probeStatuses: Record<RecordedEnvironmentProbe['status'], string>;
    typingAssist: string;
    assistItems: Record<TypingAssistItem, string>;
    assistStates: Record<RecordedAssistState, string>;
  };

  // 三層保証語彙 (ADR-0020)
  assurance: {
    integrity: string;
    temporal: string;
    provenance: string;
    integrityProven: string;
    integrityPartial: string;
    integrityFailed: string;
    temporalAnchored: string;
    temporalPartial: string;
    temporalUnanchored: string;
    temporalExamT0: string;
    pureTypingYes: string;
    pureTypingNo: string;
    unverifiedInternalPaste: string;
    signals: string;
    modeLabel: string;
    modeSelfAsserted: string;
    integrityHint: string;
    integrityPartialHint: string;
    notEvaluated: string;
    notEvaluatedHint: string;
    temporalHint: string;
    provenanceHint: string;
    mode: {
      casual: string;
      class: string;
      assignment: string;
      exam: string;
    };
  };

  // 分析層 (ADR-0009) — advisory レポートカード
  analysis: {
    advisory: string;
    noSignals: string;
    reviewPriority: string;
    evidence: string;
    score: string;
    confidence: string;
    analyzers: string;
    /** #301: どの分析器も結果を返せなかったときのバッジ */
    unavailable: string;
    /** #301: 一部の分析器が結果を返せず、要確認の手掛かりも無いときのバッジ */
    partiallyUnavailable: string;
    unavailableNote: string;
    partialNote: string;
    notEvaluatedNote: string;
    statusFailed: string;
    statusTimeout: string;
    statusInvalidOutput: string;
    severityInfo: string;
    severityNotice: string;
    severityReview: string;
    dimensionAutomation: string;
    dimensionKeystrokeContent: string;
    dimensionTranscriptionTopology: string;
    dimensionFocusBurst: string;
    summary: {
      externalInput: string;
      unverifiedInternalPaste: string;
      externalInputAndUnverifiedInternalPaste: string;
      templateInjection: string;
    };
    /** #721: 分析の材料がどれだけあったか (所見でも判定でもない中立の節) */
    coverage: {
      title: string;
      keystrokeSamples: string;
      samplesNotEvaluated: string;
      samplesInsufficient: string;
      samplesSufficient: string;
      editEvidence: string;
      evidenceKeystroke: string;
      evidenceEditorAssist: string;
      evidenceIme: string;
      evidenceRecordedSeparately: string;
      evidenceUnattributed: string;
      unattributedNote: string;
      identityNote: string;
    };
  };

  pattern: {
    summary: {
      human: string;
      suspicious: string;
      uncertain: string;
      insufficientData: string;
    };
    insufficient: string;
    dwellConsistency: {
      normal: string;
      tooConsistent: string;
      highVariation: string;
    };
    flightTime: {
      normal: string;
      tooUniform: string;
      unusual: string;
    };
    rhythm: {
      normal: string;
      tooConsistent: string;
      periodic: string;
      highVariation: string;
    };
    speed: {
      normal: string;
      tooConsistent: string;
      highVariation: string;
    };
    pause: {
      normal: string;
      noPauses: string;
      tooMany: string;
    };
    burst: {
      normal: string;
      tooUniform: string;
      tooLong: string;
    };
    error: {
      normal: string;
      noCorrections: string;
      tooMany: string;
    };
    charTiming: {
      normal: string;
      tooUniform: string;
    };
  };

  // Seekbar
  seekbar: {
    speed: string;
    start: string;
    prev: string;
    play: string;
    next: string;
    end: string;
    /** 再生シークバー (`#seekbar-slider`) の名前 (aria-label。#736) */
    position: string;
    /** 適用できないイベント `index` を飛ばした後の位置 (#812) */
    replayPartial: string;
    /** 対応していない版・構造の proof の再生 (#812) */
    replayUnsupported: string;
    /** 再生の結果と違う、提出された本文を出している最後の位置 (#812) */
    replayContentMismatch: string;
  };

  // Errors
  errors: {
    accessDenied: string;
    fileReadError: string;
    folderReadError: string;
    folderSyncFailed: string;
    browserNotSupported: string;
    browserNotSupportedDesc: string;
    classInvalidPackage: string;
    classPackageNewerFormat: string;
    examInvalidPackage: string;
    examPackageNewerFormat: string;
    examPackageUnsupportedFormat: string;
    jsonParseError: string;
    proofNotAProof: string;
    fileLoadFailed: string;
    zipEmpty: string;
    zipLoadFailed: string;
    folderLoadFailed: string;
  };

  // Messages
  messages: {
    folderOpened: string;
    fileAdded: string;
    fileUpdated: string;
    fileDeleted: string;
    folderAdded: string;
    folderDeleted: string;
  };

  // Plaintext view
  plaintext: {
    readOnly: string;
  };

  // Dialog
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
}
