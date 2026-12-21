/**
 * TypedCode - 型定義ファイル
 * プロジェクト全体で使用する共通の型定義
 *
 * すべての型をドメイン別ファイルから再エクスポート
 */

// イベント関連
export type {
  EventType,
  InputType,
  DeleteDirection,
  TextRange,
  CursorPosition,
  SelectionData,
  CursorPositionData,
  MousePositionData,
  VisibilityChangeData,
  FocusChangeData,
  WindowSizeData,
  NetworkStatusData,
  SessionResumedData,
  CodeExecutionEventData,
  CodeExecutionOutcome,
  CodeExecutionSource,
  ReflectionNoteData,
  EditorAssistDeclaration,
  EnvironmentProbeData,
  FullscreenChangeData,
  ExamOpenedEventData,
  LanguageSetEventData,
  KeystrokeDynamicsData,
  DetectedEventType,
  DetectedEventData,
  DetectedEvent,
  OnDetectedCallback,
  OperationResult,
} from './events.js';

// スクリーンショット関連
export type {
  ScreenshotCaptureType,
  DisplayInfo,
  ScreenshotCaptureData,
  StoredScreenshot,
  StoredScreenshotData,
  ScreenCapturePermissionState,
  ScreenShareStartData,
  ScreenShareStopData,
  ScreenShareOptOutData,
} from './screenshot.js';

// 認証関連
export type {
  VerificationFailureReason,
  HumanAttestationEventData,
  TermsAcceptedData,
} from './attestation.js';

// フィンガープリント関連
export type {
  ScreenInfo,
  WebGLInfo,
  FingerprintComponents,
  CollectedWebGLInfo,
  CollectedFingerprintComponents,
  DetailedFingerprint,
} from './fingerprint.js';

// 証明データ関連
export type {
  PoSWData,
  RecordEventInput,
  EventHashData,
  StoredEvent,
  RecordEventResult,
  ProofMetadata,
  ProofData,
  SignatureData,
  TypingProofHashResult,
  CheckpointData,
  ExportedProof,
  SignedCheckpointPayload,
  SignedCheckpointAlgorithm,
  SignedCheckpointEnvelope,
  SignedCheckpointVerificationDetail,
  SignedCheckpointsVerificationResult,
  SessionStartTokenPayload,
  SessionStartTokenAlgorithm,
  SessionStartToken,
  SessionStartTokenVerificationResult,
} from './proof.js';

// 試験モード関連 (ADR-0006, ADR-0012)
export type {
  ExamKdfParams,
  ExamKdf,
  ExamCipher,
  ExamPackageManifest,
  ExamPackageSigningCore,
  ExamSessionContext,
  ExamProofBlock,
  ExamBundleSchema,
  ExamBundleProblem,
  ProblemExample,
  ExamBundle,
  DecodedExamPlaintext,
  ClassPackageSchema,
  ClassPackage,
  ClassPackageWithMaterialsSchema,
  ClassPackageWithMaterials,
  ClassMaterialInput,
  ClassMaterial,
  ClassPolicy,
  ClassPolicyPreset,
} from './exam.js';

// テンプレート関連
export type {
  TemplateFileDefinition,
  TemplateMetadata,
  ParsedTemplate,
  TemplateInjectionEventData,
} from './template.js';

// 検証関連
export type {
  ChainFailureCode,
  VerificationResult,
  ContentReplayVerificationResult,
  ProofMetadataVerificationResult,
} from './verification.js';

// 統計関連
export type {
  EventTypeCounts,
  InputTypeCounts,
  RecordingStatus,
  TypingStats,
  TypingStatistics,
  LogStats,
} from './statistics.js';

// タイピングパターン分析関連
export type {
  PatternJudgment,
  IssueSeverity,
  MetricKey,
  MetricScore,
  MetricAnalysis,
  TypingPatternIssue,
  TypingPatternRawStats,
  TypingPatternAnalysis,
  TypingPatternAnalyzerConfig,
} from './typingPattern.js';
export { DEFAULT_TYPING_PATTERN_ANALYZER_CONFIG } from './typingPattern.js';

// ストレージ・マルチタブ関連
export type {
  TabSwitchEvent,
  SerializedFingerprint,
  SerializedProofState,
  VerificationState,
  VerificationDetails,
  SerializedTabState,
  MultiTabStorage,
  ContentCache,
  // IndexedDB セッション永続化関連
  SessionMetadata,
  StoredTabData,
  StoredTabProgressData,
  StoredEventData,
  StoredTabSwitchData,
  StoredUnprovenContentData,
  UnprovenContentReason,
  SessionSummary,
  TabSummary,
  // Pending Event（PoSW未完了イベント）
  PendingEventData,
  PendingEventDataType,
  // 軽量ストレージ（V2フォーマット）
  LightweightProofState,
  LightweightTabState,
  LightweightMultiTabStorage,
} from './storage.js';

// 新仕様 typing-proof@1 の記録側 (#914)
export type {
  ProofWriterSpec,
  TypingProofV1AnchorSource,
  TypingProofV1Context,
  ExamProofBlockV1,
  CheckpointDataV1,
  ProofBodyV1,
  ExportedProofV1,
} from './typingProofV1.js';
// 新仕様 typing-proof@2 の proof の形 (#1141) と記録側 (#1175)
export type {
  TypingProofV2AnchorSource,
  TypingProofV2Context,
  StoredEventV2,
  ExamProofBlockV2,
  CheckpointDataV2,
  ProofBodyV2,
  ExportedProofV2,
} from './typingProofV2.js';

// 共通
export type { Theme } from './common.js';

// ============================================================================
// グローバル拡張
// ============================================================================

/** Window拡張（clipboardData for IE） */
declare global {
  interface Window {
    clipboardData?: DataTransfer;
  }

  interface Navigator {
    deviceMemory?: number;
  }
}
