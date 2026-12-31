/**
 * @typedcode/shared - 共有モジュール
 */

// 型定義
export * from './types.js';

// タイピング証明
export { TypingProof } from './typingProof.js';
export type { InitializeV2Options, EventCommittedHook } from './typingProof/index.js';
// PoSW Worker の故障の観測 (#701)。editor が Worker の生成と同じ同期区間で呼ぶ
export { observePoswWorkerFailure } from './typingProof/PoswManager.js';

// 記録キューの排出待ち (#225) — exporter が待機ポリシーを指定し、結果で export 継続を判断する
export type { QueueDrainOptions, QueueDrainResult, QueueDrainReason } from './typingProof/queueDrain.js';
export {
  DEFAULT_QUEUE_DRAIN_STALL_MS,
  DEFAULT_QUEUE_DRAIN_MAX_WAIT_MS,
  DEFAULT_QUEUE_DRAIN_POLL_MS,
} from './typingProof/queueDrain.js';

// フィンガープリント
export { Fingerprint } from './fingerprint.js';

// デバッグログ制御 (デフォルト off。ホスト側が dev で有効化する)
export { setSharedDebug } from './utils/debug.js';

// プロセス要約 (Phase 8 W3) — 制作過程の見どころを決定的に抽出 (中立な記述、疑い指標ではない)
export {
  summarizeProcess,
  inputOriginOf,
  PROCESS_PAUSE_THRESHOLD_MS,
  PROCESS_FOCUS_BURST_WINDOW_MS,
  PROCESS_FOCUS_BURST_MIN_CHARS,
  PROCESS_MAX_EXTERNAL_INPUT_MOMENTS,
} from './processSummary.js';
export type { InputOrigin, ProcessSummary, ProcessKeyMoment, ProcessMomentKind } from './processSummary.js';

// typing-proof@2 で増えた記録の要約 (#1145) — 編集の原因・検索と置換・撮影の失敗・実行環境の確認。CLI と Web が同じ値を出す。
// 検索語と置換の文字列を含むので、Tier A・S (ADR-0024) には渡さない
export { summarizeRecordedOperations } from './recordedOperations.js';
export type {
  RecordedOperations,
  AvailableRecordedOperations,
  RecordedOperationsInput,
  RecordedEditCount,
  RecordedText,
  RecordedSearch,
  RecordedReplacement,
  RecordedEnvironmentProbe,
} from './recordedOperations.js';
// 入力の補助の宣言の要約と、出題者の指定との照合 (#1315)
export { TYPING_ASSIST_ITEMS, summarizeTypingAssist, checkTypingAssist } from './typingAssist.js';
export type {
  TypingAssistItem,
  RecordedAssistState,
  RecordedTypingAssist,
  TypingAssistCode,
  TypingAssistCheck,
} from './typingAssist.js';
// 答案の文字の由来 (#1146)。数えるのは summarizeRecordedOperations の中だけで、ここから出すのは結果の型と区分の一覧
export { CHARACTER_ORIGINS } from './characterOrigins.js';
export type { CharacterOrigin, CharacterCount, CharacterOriginCounts } from './characterOrigins.js';

// 署名 cp を受け取った記録から読める時刻の範囲の要約 (#1147) — 「A の発行より後、B の発行より前」。CLI と Web が同じ値を出す。
// 判定には効かず、Tier A・S (ADR-0024) には渡さない
export {
  summarizeCheckpointReceipts,
  displayedIssueIntervals,
  DISPLAYED_ISSUE_INTERVALS,
} from './checkpointReceiptSummary.js';
export type {
  CheckpointReceiptSummary,
  AvailableCheckpointReceipts,
  CheckpointReceiptSummaryInput,
} from './checkpointReceiptSummary.js';

// PoSW の検査の結果を表示する区分に分ける (#1185)。CLI と Web が同じ区分と反復数を出す。判定には効かない
export { summarizePoswCheck } from './poswCheckSummary.js';
export type { PoswCheckStatus, PoswCheckSummary } from './poswCheckSummary.js';

// 三層保証語彙 (ADR-0020) — 実証拠から integrity / temporal / provenance を機械導出
export { deriveAssurance, summarizeAnalysisForAssurance } from './assurance.js';
export type {
  AssuranceInput,
  AssuranceResult,
  IntegrityLevel,
  TemporalLevel,
  ProvenanceAdvisory,
} from './assurance.js';

// 検証ユーティリティ
export {
  deterministicStringify,
  arrayBufferToHex,
  computeHash,
  verifyPoSW,
  verifyInitialHashRoot,
  verifyFinalChainHash,
  verifyContentReplay,
  verifyCheckpoints,
  verifyEventArrayStructure,
  verifyProofMetadata,
  verifyChain,
} from './verification.js';
// legacy 1.2.0 の検証器の中身 `verifyProofFile` とその options (`examBindingVerified` を持つ) は公開しない。
// 検証は仕様別の入口 `verifyProofBySpec` を通す (ADR-0054 §1 申告で検査を省略できる標準入口を作らない。#1034)
// 1 イベントの適用の規則と、記録に無い差し替えの見分け方 (`@typedcode/verifier/replay` が検証と同じ規則で再生する。#1398)
export {
  replayStepOf,
  spliceText,
  isDivergentContentSnapshot,
  isInternalPasteAuditEvent,
} from './typingProof/replay.js';
export type { ReplayStep, ReplayEdit, ReplayFaultCode } from './typingProof/replay.js';
// 検証 Web の帯の図が、書いた字をプロセス要約と同じ数え方で数える (#1442)
export { insertedCharCount } from './typingProof/structuralEdit.js';

export type {
  ProofFile,
  FullVerificationResult,
  VerificationProgressCallback,
  VerificationMode,
  EventArrayStructureResult,
  RootAnchorFailure,
  RootAnchorFailureCode,
} from './verification.js';

// 仕様別の検証 (#809 / ADR-0053) — 版から検証器を 1 つだけ選ぶ入口と共通の結果。型名は内部用 (公開名は #811 で確定)
export {
  verifyProofBySpec,
  identifyProofSpec,
  isLegacyTypingProofStructure,
  isTypingProofV2Structure,
  verifyDeclaredEventArrayStructure,
  REGISTERED_SPEC_IDS,
  SPEC_NOT_ACCEPTED_MESSAGE,
  SPEC_RESULT_SCHEMA,
  projectSpecResult,
  projectExamBinding,
  unsupportedLayer,
  describeCheckCode,
  checkpointIssueIntervals,
} from './specs/index.js';
export type {
  CheckpointIssue,
  CheckpointIssueInterval,
  CheckpointIssueIntervalsInput,
  SpecResultProjection,
  SpecResultProjectionInput,
  SpecResultProjectionOptions,
  ExamBindingProjection,
  ExamBindingProjectionInput,
  SpecId,
  SpecTrustInput,
  SpecVerificationContext,
  SpecVerificationLimits,
  SpecNotEvaluated,
  SpecSupportStatus,
  SpecSupportCode,
  SpecDeclaredIdentifier,
  SpecSupport,
  SpecCheckStatus,
  SpecCheckCode,
  SpecCheck,
  SpecChecks,
  SpecLimitationCode,
  SpecKeyRole,
  SpecTrustedKey,
  SpecTrustResult,
  SpecIntegrity,
  LegacyTypingProofDetail,
  TypingProofV2Detail,
  TypingProofV2ExamBindingDetail,
  ReplacementRecordsDetail,
  CheckpointReceiptsDetail,
  SebAttestationsDetail,
  SpecVerificationDetail,
  SpecAcceptancePolicy,
  SpecAppliedAcceptancePolicy,
  SpecNotAcceptedViolation,
  SpecAcceptanceViolation,
  SpecAcceptanceResult,
  SpecVerificationResult,
} from './specs/index.js';
// 新仕様の、版によらない式と検査の部品 (#913)。名前空間に閉じる (公開名は #811)
export * as typingProofV1 from './specs/typingProofV1/index.js';
// 新仕様 typing-proof@2 の式と、イベントの `data`・`edit` の形 (#1140)。editor の記録 (#1175・#1143) が使う
export * as typingProofV2 from './specs/typingProofV2/index.js';
// 仕様ごとに許すイベント型 (#914)
export {
  LEGACY_1_2_0_EVENT_TYPES,
  TYPING_PROOF_V2_EVENT_TYPES,
} from './specs/eventTypes.js';

// 受理ポリシー (#296 / ADR-0043) — 整合性とは別に、採点者が opt-in で足す受理要件の評価
export {
  evaluateAcceptancePolicy,
  normalizeAcceptancePolicy,
  hasAcceptancePolicy,
  ROOT_ANCHOR_REQUIRED_MESSAGE,
  EXAM_ROOT_ANCHOR_REQUIRED_MESSAGE,
  ANCHOR_DENSITY_SPARSE_MESSAGE,
  SIGNED_CHECKPOINTS_MISSING_MESSAGE,
  TERMINAL_ANCHOR_MISSING_MESSAGE,
} from './acceptancePolicy.js';
export type {
  AcceptancePolicy,
  AcceptancePolicyEvidence,
  AcceptancePolicyResult,
  AcceptancePolicyViolation,
  AcceptancePolicyViolationCode,
  MonitoringPolicy,
  MonitoringViolationCode,
  ProofPolicyResult,
  ProofPolicyViolationCode,
  SebPolicy,
  SebViolationCode,
  InputConditionsPolicy,
  InputConditionsViolationCode,
} from './acceptancePolicy.js';

// 監視証拠の要約と opt-in の要件 (#722 / ADR-0061) — 画像の帰属と画面共有の空白。CLI と Web が同じ要約を出す
export {
  summarizeMonitoringEvidence,
  evaluateMonitoringPolicy,
  applyMonitoringPolicy,
  toMonitoringScreenshotInput,
  normalizeMonitoringPolicy,
  hasMonitoringPolicy,
  SCREENSHOTS_NOT_INSPECTABLE_MESSAGE,
  SCREENSHOTS_NOT_RECORDED_MESSAGE,
  SCREENSHOTS_MISSING_MESSAGE,
  SCREENSHOTS_TAMPERED_MESSAGE,
  SCREEN_SHARE_NOT_RECORDED_MESSAGE,
  SCREEN_SHARE_OPTED_OUT_MESSAGE,
  SHORT_ABSENCE_MS,
  ABSENCE_CAPTURE_GRACE_MS,
} from './monitoringEvidence.js';
export type {
  MonitoringEvidence,
  MonitoringObservation,
  MonitoringGap,
  MonitoringGapReason,
  MonitoringStopReason,
  MonitoringScreenshotInput,
} from './monitoringEvidence.js';

// SEB の記録と配布物の Config Key の照合 (試験 = #1053 / ADR-0064、授業 = #1639) と、その opt-in の要件。CLI と Web が同じ結果を出す
export {
  collectSebRecords,
  summarizeSebEvidence,
  summarizeClassSebEvidence,
  withClassSebEvidence,
  evaluateSebPolicy,
  applySebPolicy,
  hasSebPolicy,
  SEB_VIOLATION_MESSAGES,
} from './sebEvidence.js';
export type {
  SebEvidence,
  EvaluatedSebEvidence,
  SebEvidenceInput,
  SebMatchCode,
  SebNotApplicableCode,
  SebRecords,
  ClassSebEvidence,
  ClassSebNotApplicableCode,
} from './sebEvidence.js';

// 試験の入力条件と証明の記録の照合と、その opt-in の要件 (#1324 / ADR-1017)。CLI と Web が同じ結果を出す
export {
  summarizeInputConditions,
  evaluateInputConditionsPolicy,
  applyInputConditionsPolicy,
  hasInputConditionsPolicy,
  INPUT_CONDITIONS_VIOLATION_MESSAGES,
} from './inputConditions.js';
export type {
  EvaluatedInputConditions,
  ExternalInputCheck,
  ExternalInputCode,
  InputConditionsEvidence,
  InputConditionsEvidenceInput,
  InputConditionsNotApplicableCode,
} from './inputConditions.js';

// Signed checkpoints (long-term verifiability)
export {
  hashSignedCheckpointPayload,
  resolveCheckpointPublicKey,
  verifyCheckpointSignature,
  verifySignedCheckpoints,
  verifyProofSignedCheckpoints,
  createSignedCheckpointEnvelope,
  validateSignedCheckpointInput,
  isIdempotentSigningRetry,
} from './signedCheckpoints.js';

export type {
  SignedCheckpointInput,
  SignedCheckpointServerContext,
  SignedCheckpointSigner,
} from './signedCheckpoints.js';

export {
  SESSION_TOKEN_MAX_AGE_MS,
  createSessionStartToken,
  validateSessionStartInput,
  verifySessionStartToken,
  computeAnchoredChainRoot,
} from './sessionStartToken.js';

export type {
  SessionStartInput,
  SessionStartServerContext,
  SessionStartSigner,
} from './sessionStartToken.js';

export {
  CHECKPOINT_PUBLIC_KEYS,
  findCheckpointPublicKey,
  ALL_CHECKPOINT_KEY_ENVIRONMENTS,
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  isCheckpointKeyEnvironmentTrusted,
  trustedCheckpointKeyEnvironments,
} from './checkpointKeys/index.js';

export type {
  CheckpointPublicKey,
  CheckpointPublicKeyStatus,
  CheckpointKeyEnvironment,
  LocalCheckpointPublicKey,
  RegistryCheckpointPublicKey,
  RegistryKeyTrustStatus,
  UntrustedEnvironmentKey,
} from './checkpointKeys/index.js';

// 試験モード (ADR-0006): 封印問題パッケージ + 監督コード束縛
export {
  EXAM_AUTHORITY_KEYS,
  findExamAuthorityKey,
} from './examAuthorityKeys/index.js';

export type {
  ExamAuthorityKey,
  ExamAuthorityKeyStatus,
} from './examAuthorityKeys/index.js';

export {
  canonicalizeStartToken,
  parseExamPackageManifest,
  parseExamPackageManifestResult,
  examPackageSigningCore,
  computeExamPackageHash,
  computeProblemContentHash,
  computeExamChainRoot,
  deriveExamKey,
  decryptExamPackage,
  buildExamPackage,
  verifyExamPackageSignature,
  verifyExamBinding,
  buildExamProofBlock,
  DEFAULT_EXAM_KDF_PARAMS,
  EXAM_BUNDLE_SCHEMA,
  parseExamBundle,
  decodeExamPlaintext,
  encodeExamBundle,
  computeBundleProblemHash,
  matchExamStarter,
  examAllowedLanguages,
  isExamLanguageAllowed,
  checkExamLanguage,
  CLASS_PACKAGE_SCHEMA,
  CLASS_PACKAGE_WITH_MATERIALS_SCHEMA,
  CLASS_PACKAGE_WITH_ASSIST_SCHEMA,
  CLASS_PACKAGE_WITH_SEB_SCHEMA,
  MAX_CLASS_MATERIALS_TOTAL_BYTES,
  parseClassPackage,
  readClassPackage,
  checkClassMaterials,
  ClassMaterialsError,
  parseClassPolicy,
  CLASS_POLICY_PRESETS,
  encodeClassPackage,
  CLASS_ATTACHMENTS_SCHEMA,
  CLASS_ATTACHMENTS_FILENAME,
  CLASS_OUTPUTS_DIR,
  MAX_CLASS_OUTPUTS_TOTAL_BYTES,
  classTemplateName,
  sourceSha256,
  planClassAttachments,
  parseClassAttachments,
  checkClassAttachments,
  checkInputFiles,
  foldPath,
  normalizeInputPath,
  RESERVED_INPUT_NAMES,
  RESERVED_OUTPUT_DIR,
  INPUT_FILE_ISSUE_CODES,
  MAX_INPUT_FILES,
  buildExamPackageV2,
  parseExamPackageV2,
  decryptExamPackageV2,
  verifyExamPackageFileV2WithRegistry,
  examPackageCoreOfV2,
  NO_PROCTOR_CODE_START_TOKEN,
  NO_PROCTOR_CODE_KDF_PARAMS,
  hasNoProctorCodeKdfParams,
  isExamWithoutProctorCode,
  isNoProctorCodeStartToken,
  decodeExamLinkHash,
  encodeExamLinkHash,
  isExamLinkHash,
  MAX_EXAM_LINK_LENGTH,
} from './exam/index.js';

export type {
  ExamDecryptResult,
  ExamPackageSigner,
  ExamPackageBuildInput,
  ExamPackageSignatureResult,
  ExamTimeBox,
  ExamBindingVerificationResult,
  ExamIdentifierName,
  ExamVerifiedIdentifiers,
  VerifyExamBindingOptions,
  BuildExamProofBlockInput,
  ExamManifestParseResult,
  ExamManifestRejectionCode,
  ExamStarterCheck,
  ExamStarterMatchResult,
  ExamStarterEventLike,
  ExamLanguageCheck,
  ExamPackageDecryptResult,
  ExamPackageBuildInputV2,
  ExamPackageFileV2,
  ExamPackageParseResultV2,
  ClassMaterialEntry,
  ClassMaterialIssue,
  ClassMaterialIssueCode,
  ClassPackageInput,
  ClassPackageReadResult,
  ClassAttachments,
  ClassAttachmentTab,
  ClassAttachmentMaterial,
  ClassAttachmentOutputFile,
  ClassAttachmentOutputs,
  ClassAttachmentTabInput,
  ClassAttachmentsPlan,
  ClassAttachmentCode,
  ClassAttachmentListing,
  ClassAttachmentProofInput,
  ClassAttachmentsFileInput,
  ClassAttachmentsCheckInput,
  ClassAttachmentDifferences,
  ClassAttachmentOutputsCheck,
  ClassAttachmentCheck,
  InputFileIssue,
  InputFileIssueCode,
  InputFileEntry,
} from './exam/index.js';

// バージョン定数
export {
  PROOF_FORMAT_VERSION,
  STORAGE_FORMAT_VERSION,
  POSW_ITERATIONS,
  SIGNED_CHECKPOINT_FORMAT_VERSION,
  SESSION_TOKEN_FORMAT_VERSION,
  EXAM_PACKAGE_FORMAT_VERSION,
  EXAM_PROOF_VERSION,
  EXAM_ROOT_BINDING,
  EXAM_ROOT_BINDING_V2,
  parseVersionStrict,
  getBuildInfo,
  formatAppVersion,
  isBetaVersion,
  GITHUB_REPO,
  GITHUB_URL,
  AUTHOR_GITHUB,
} from './version.js';
export type { BuildInfo, ParsedVersion } from './version.js';

// i18n (多言語対応)
export {
  I18nService,
  createI18nInstance,
  type I18nInstance,
  createDOMUpdater,
  type DOMUpdater,
} from './i18n/index.js';

export type { SupportedLocale, TranslationRecord } from './i18n/index.js';

// 計算ユーティリティ
export {
  formatTypingTime,
  formatTypingDuration,
  typingDurationMs,
  calculateTypingSpeed,
  countPasteEvents,
  countDropEvents,
  calculateChartStats,
  type ChartStats,
} from './calculations.js';

// ファイル処理
export {
  // Types
  type FileType,
  type ParsedFileData,
  type ProofFileCore,
  type ZipParseResult,
  type FileParseCallbacks,
  type ScreenshotManifest,
  type ScreenshotManifestEntry,
  type ProofExtractionFailure,
  type ProofExtractionFailureReason,
  type ProofExtractionResult,
  type ScreenshotArtifacts,
  type SubmissionEntries,
  type ZipLimits,
  type ExportTabName,
  type ExportFilenames,
  type SubmissionProofInput,
  type SubmissionSourceInput,
  type MatchSubmissionSourcesInput,
  type SubmissionPairStatus,
  type SubmissionMismatchDetail,
  type SubmissionPair,
  type SubmissionReport,
  type SubmissionSeverity,
  // Language detection
  getLanguageFromExtension,
  isBinaryFile,
  getFileType,
  isProofFilename,
  KNOWN_LANGUAGES,
  // proof 由来の自己申告言語の入力検証 (#248)
  normalizeProofLanguage,
  proofLanguageLabel,
  UNKNOWN_LANGUAGE,
  // Parser
  isProofFile,
  parseJsonString,
  parseZipBuffer,
  extractFirstProofFromZip,
  extractAllProofsFromZip,
  isProofExportFilename,
  extractScreenshotArtifactsFromZip,
  // 提出物 (ZIP) の対応規則と照合 (#293) と、export ZIP のファイル名の付け方
  extractSubmissionSourcesFromZip,
  matchSubmissionSources,
  submissionEntryFilter,
  isAppleDoubleFile,
  isSubmissionSourceEntry,
  isInAttachmentFolder,
  submissionSeverity,
  // 提出物 1 つを 1 回の読み込みと 1 つの予算で読む口 (#1254)。ZIP とフォルダで選び方を共有する
  loadZipWithinLimits,
  zipSubmissionEntries,
  fileSubmissionEntries,
  readSubmissionProofs,
  readSubmissionSources,
  readScreenshotArtifacts,
  readClassAttachmentFiles,
  LANGUAGE_FILE_EXTENSIONS,
  FALLBACK_FILE_EXTENSION,
  fileExtensionForLanguage,
  isCHeaderFilename,
  withLanguageExtension,
  proofBaseName,
  exportTabName,
  planExportFilenames,
  // ZIP 展開予算 (#234): エントリの読み出しは必ずこの経路を通す
  ZipExtractionBudget,
  ZipBudgetExceededError,
  ZipEntryLimitExceededError,
  readZipEntryBytes,
  readZipEntryText,
  assertZipWithinBudget,
  MAX_ZIP_TOTAL_UNCOMPRESSED,
  MAX_ZIP_ENTRIES,
} from './fileProcessing/index.js';

// スクリーンショット検証 (#146/#147): verify (web) / verify-cli が同じ結論を出すための単一実装
export {
  sha256HexOfBytes,
  collectChainImageHashes,
  isChainBackedImageHash,
  checkScreenshotImage,
  countChainOnlyImageHashes,
  summarizeScreenshotArtifacts,
  checkScreenshotArtifacts,
  summarizeScreenshotChecks,
  type ScreenshotEntryCheck,
  type ScreenshotManifestEntryLike,
  type ScreenshotImageCheck,
  type ScreenshotVerificationSummary,
} from './screenshotVerification.js';

// UI共通コンポーネント
export {
  BaseThemeManager,
  type Theme,
  type ThemeManagerOptions,
} from './ui/index.js';

// タイピングパターン分析
export { TypingPatternAnalyzer } from './typingPattern/index.js';

// 分析層 (ADR-0009): 検証と直交する pluggable な分析フレームワーク (器のみ)
export { runAnalysis, defaultAnalyzers, ANALYZER_TIMEOUT_MS } from './analysis/index.js';
export type {
  AnalysisDimension,
  AnalysisSeverity,
  EvidenceRef,
  AnalysisSignal,
  AnalysisInput,
  Analyzer,
  AnalysisReport,
  AnalyzerRunStatus,
  AnalyzerStatus,
  AnalysisCoverage,
  EditEvidenceCoverage,
  KeystrokeSampleCoverage,
  KeystrokeSampleStatus,
  RunAnalysisOptions,
} from './analysis/index.js';

// 分析の材料の量を、署名チェックポイントで区切った区間ごとに出す (#1019)
export { summarizeCoverageIntervals, replayCandidates, DISPLAYED_REPLAY_CANDIDATES } from './analysis/index.js';
export type {
  CoverageInterval,
  CoverageIntervalCheckpoint,
  CoverageIntervalSummary,
  CoverageIntervalsInput,
  ReplayCandidate,
} from './analysis/index.js';

// Tier A 分析バンドル (ADR-0024): content-free な派生ビュー (events/content/fingerprint なし)
export { buildAnalysisBundle, ANALYSIS_BUNDLE_SCHEMA, DERIVED_VIEW_NOTICE } from './analysis/index.js';
export type { AnalysisBundle } from './analysis/index.js';

// Tier S 集計バンドル (ADR-0024 Amendment, #304): 数値とカテゴリだけの allowlist (自由記述・ファイル名なし)
export { toAggregateBundle, AGGREGATE_BUNDLE_SCHEMA } from './analysis/index.js';
export type {
  AggregateBundle,
  AggregateOther,
  AggregateProcessSummary,
  AggregateSignal,
  AggregateAnalysis,
  AggregateAssurance,
} from './analysis/index.js';

// コホート基準 (ADR-0025): Tier A 群 → 頑健分布 + 提出物の位置 (advisory triage・純粋関数)
export {
  computeCohortBaseline,
  positionInCohort,
  COHORT_MIN_N,
  COHORT_BASELINE_SCHEMA,
  COHORT_POSITION_SCHEMA,
} from './analysis/index.js';
export type {
  CohortBundleInput,
  CohortMetricKey,
  MetricDistribution,
  CohortBaseline,
  MetricPosition,
  CohortPosition,
} from './analysis/index.js';

// 分析器の実証評価 (W5): ラベル付きコーパス → 混同行列/閾値スイープ (純粋関数)
export { evaluateAnalysis, formatEvalReportMarkdown } from './analysis/index.js';
export type {
  EvalLabel,
  LabeledAnalysis,
  ConfusionPoint,
  DimensionEval,
  GenuineSignalRate,
  EvalReport,
  EvaluateOptions,
} from './analysis/index.js';

// ユーティリティ関数
export { escapeHtml } from './utils/index.js';
