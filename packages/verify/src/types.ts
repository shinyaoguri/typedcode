import type {
  AnyClassPackage,
  ClassAttachmentCheck,
  ClassAttachmentsFileInput,
  ExportedProof,
  StoredEvent,
  InputType,
  DisplayInfo,
  ScreenshotCaptureType,
  SignedCheckpointsVerificationResult,
  ExamPackageManifest,
  ExamBindingVerificationResult,
  AnalysisReport,
  CheckpointReceiptSummary,
  CoverageIntervalSummary,
  PoswCheckSummary,
  RecordedOperations,
  RootAnchorFailure,
  SebEvidence,
  SebRecords,
  InputConditionsEvidence,
  SubmissionPairStatus,
  UntrustedEnvironmentKey,
  SpecId,
  SpecSupport,
  TypingProofV2Detail,
} from '@typedcode/shared';
import type { SubmissionInput } from '@typedcode/verifier';
import type { SubmissionFormat, SubmissionReading } from './services/submissionReading.js';

/** 言語の切り替えの履歴の 1 件 (shared の `LanguageHistoryEntryV1`。`typing-proof@2` のチェーンから導いた値) */
export type LanguageHistoryEntry = NonNullable<TypingProofV2Detail['languageHistory']>[number];

// Extended proof data with content and language
export interface ProofFile extends ExportedProof {
  content: string;
  language: string;
}

// Mouse trajectory cache
export interface MouseTrajectoryCache {
  positions: { x: number; y: number; time: number; eventIndex: number }[];
  scale: number;
  padding: { top: number; right: number; bottom: number; left: number };
  maxX: number;
  maxY: number;
  // スクリーン座標系の範囲（ウィンドウ枠描画用）
  minScreenX: number;
  minScreenY: number;
  windowRects: { x: number; y: number; width: number; height: number; time: number }[];
}

// Integrated timeline cache
export interface IntegratedTimelineCache {
  totalTime: number;
  padding: { top: number; right: number; bottom: number; left: number };
  chartWidth: number;
  chartHeight: number;
  typingSpeedData: { time: number; speed: number }[];
  externalInputMarkers: { time: number; type: InputType }[];
  focusEvents: StoredEvent[];
  visibilityEvents: StoredEvent[];
  keyUpData: { time: number; dwellTime: number; key: string; eventIndex: number }[];
  keyDownData: { time: number; flightTime: number; key: string; eventIndex: number }[];
  maxSpeed: number;
  maxKeystrokeTime: number;
}

// ============================================================================
// 検証ページ マルチタブ対応の型定義
// ============================================================================

/**
 * 検証状態。`noted` = 合わない所は無いが、確かめていないことがある (#1441。緑にも警告の色にもしない)。
 * `cancelled` = 利用者が検証をキャンセルした (未検証。判定ではないので error と区別する。#331)
 */
export type VerificationStatus = 'pending' | 'verifying' | 'success' | 'noted' | 'warning' | 'error' | 'cancelled';

/** 検証モード */
export type VerificationMode = 'fast' | 'audit' | 'full';

/** PoSW の検証モード */
export type PoswMode = 'skipped' | 'full';

/** 検証結果データ（Worker→メインスレッドへ渡すデータ） */
export interface VerificationResultData {
  /**
   * 総合判定。shared の `valid` をそのまま持つ (= verify-cli と同一の結論)。
   * metadata / chain に加えて、署名 cp の失敗とセッショントークンの sessionId 不一致 (spec §6.3) を含む。
   * スクショ改竄 / exam 束縛は proof 外の証拠なので UI 側 (VerificationController) で合流させる。
   */
  valid: boolean;
  /**
   * shared の `integrityValid` (受理ポリシーを足す前の整合性の結論。ADR-0043)。監視の記録の行 (#722) を
   * 出すかの判定に使う (verify-cli と同じく、整合性が落ちた proof では監視を語らない)。無い結果は false 扱い。
   */
  integrityValid?: boolean;
  metadataValid: boolean;
  rootValid?: boolean;
  /** root がサーバアンカーされているか (ADR-0017)。`sessionStartToken` で root がアンカーされていれば true。 */
  rootAnchored?: boolean;
  /**
   * `sessionStartToken` はあるが検証できなかった (#329。未知の keyId / 署名不正 / fingerprintHash の不一致)。
   * root は serverNonce 込みの式で自己整合しているので**整合性ではなく時刻アンカー層の問題**。
   * shared が `valid: false` に畳み済み。`keyId` は proof 由来なので表示時は `escapeHtml` を通す。
   */
  rootAnchorFailure?: RootAnchorFailure;
  /**
   * token の署名は検証できたが、鍵の環境 (このビルドが信頼しない staging / beta) を信頼しなかったので root を
   * アンカーに数えなかった (#321。shared の `FullVerificationResult.rootAnchorUntrustedKey`)。`valid` は落ちない。
   */
  rootAnchorUntrustedKey?: UntrustedEnvironmentKey;
  /**
   * `sessionStartToken` の sessionId と署名 cp の sessionId が食い違ったか (spec §6.3)。
   * true = 別セッションのトークン流用。**整合性 (chainValid) ではなく時刻アンカー層の問題**として扱う。
   */
  sessionTokenMismatch?: boolean;
  /**
   * この検証器がその proof の仕様に対応しているか (shared の `verifyProofBySpec` の `support`。#995)。`supported` 以外は
   * 検査を 1 つも実施していない (`valid: false`)。このとき各検査の false を「失敗」と表示しない。
   * `declared` は shared が正規化した値だけなので表示に使ってよい — 生の `proof.version` は攻撃者が書ける
   * (shared AGENTS.md 不変条件 11)。
   */
  support: SpecSupport;
  chainValid: boolean;
  finalHashValid?: boolean;
  contentValid?: boolean;
  checkpointValid?: boolean;
  isPureTyping: boolean;
  message?: string;
  errorAt?: number;
  /**
   * イベントの連結の検査が止まったイベントの番号 (0 始まり)。その前までは連結を確かめてあり、ここから後は確かめられない (#1441)。
   * 連結が通っていて別の検査 (最後のハッシュ・本文の再生・チェックポイント) が落ちた proof には付かない
   */
  chainBrokenAt?: number;
  // チェーン検証エラーの詳細
  expectedHash?: string;
  computedHash?: string;
  previousTimestamp?: number;
  currentTimestamp?: number;
  totalEvents?: number;
  // PoSW統計
  poswStats?: {
    count: number;
    avgTimeMs: number;
    totalTimeMs: number;
  };
  /** PoSW の検査の区分と、仕様が定める反復数 (shared の `summarizePoswCheck` の値。#1185)。検査していない proof には付かない */
  poswCheck?: PoswCheckSummary;
  // 検証モード (Phase 2 で worker から設定される)
  verificationMode?: VerificationMode;
  poswMode?: PoswMode;
  // Signed checkpoint 検証結果 (Phase 1.5)
  signedCheckpointValid?: boolean;
  signedCheckpointCoverage?: SignedCheckpointsVerificationResult['coverage'];
  signedCheckpointTemporal?: SignedCheckpointsVerificationResult['temporal'];
  /** anchoring 密度メトリクス (ADR-0016)。疎なら sparse=true で warning 表示の根拠になる。 */
  signedCheckpointDensity?: SignedCheckpointsVerificationResult['density'];
  signedCheckpointReason?: string;
  signedCheckpointAnchored?: boolean;
  /**
   * 署名 cp は検査を通ったが、鍵の環境 (このビルドが信頼しない staging / beta) を信頼しなかった (#321。shared の
   * `SignedCheckpointsVerificationResult.untrustedKeys`)。このとき `signedCheckpointAnchored` は false。
   */
  signedCheckpointUntrustedKeys?: UntrustedEnvironmentKey[];
  /** 分析層 (ADR-0009) の advisory レポート。判定ではない (valid とは独立軸)。 */
  analysis?: AnalysisReport;
  /**
   * 「時刻アンカー」カードの展開ビュー用の追加情報。
   * - 検証に用いた公開鍵の registry エントリ
   * - 署名された envelope の最初/最後 (eventIndex, serverTimestamp)
   * - 失敗した envelope の特定 (エラー位置の根拠)
   * - 元データに含まれる checkpoint 総数 / セッション初確認時刻
   */
  signedCheckpointReport?: SignedCheckpointReport;
  /**
   * 試験モード (ADR-0006) の束縛検証結果。proof に exam ブロックがあるか、**exam ブロックが
   * 無いのに問題パッケージが渡された** (#218: gate の誤用) ときに載る。
   * - present: proof に exam ブロックがあるか。false = package を渡す対象ではない proof
   * - rootValid: proof 自己完結の exam root 束縛 (rootValid と同値・package 不要)。present=false では常に false
   * - packageProvided: `.tcexam` が渡されたか
   * - binding: package 提供時のみ。署名→packageHash→root→内容ハッシュ→time-box
   * - withoutProctorCode: 監督コードなしの試験か (#1624。package が無くても分かる)。時刻アンカーを `exam-t0` にしない
   */
  exam?: {
    present: boolean;
    rootValid: boolean;
    packageProvided: boolean;
    binding?: ExamBindingVerificationResult;
    withoutProctorCode: boolean;
  };
  /**
   * 検証に使った仕様 (shared の `identifyProofSpec`。#934)。新仕様 (typing-proof@N) のときだけ載せる
   * (legacy の proof の結果は変えない = undefined)。固定の識別子で、proof 由来の文字列ではない。
   */
  spec?: SpecId;
  /**
   * チェーンから導いた言語の切り替えの履歴 (新仕様 typing-proof@N のときだけ。undefined = 履歴の概念が無い仕様)。
   * null = 規則に合わず導けなかった。言語の文字は shared が許す文字種だけだが、表示は `textContent` で出す。
   */
  languageHistory?: LanguageHistoryEntry[] | null;
  /**
   * typing-proof@2 で増えた記録の要約 (shared の `summarizeRecordedOperations` の値そのもの。#1145)。検査を実施していない
   * proof には付かない。検索語と置換の文字列 (利用者が入れた値) を含むので、表示は `escapeHtml` を通す。
   */
  recordedOperations?: RecordedOperations;
  /**
   * 署名 cp を受け取った記録から読める時刻の範囲 (shared の `summarizeCheckpointReceipts` の値そのもの。#1147)。検査を実施して
   * いない proof には付かない。
   */
  checkpointReceipts?: CheckpointReceiptSummary;
  /**
   * 分析の材料の量を、署名 cp で区切った区間ごとに数えたもの (shared の `summarizeCoverageIntervals` の値そのもの。#1019)。検査を
   * 実施していない proof には付かない。
   */
  coverageIntervals?: CoverageIntervalSummary;
  /**
   * SEB の記録と問題パッケージの Config Key の照合 (shared の `summarizeSebEvidence` の値そのもの。#1053)。表示だけに使い、受理の
   * 判定 (verify-cli の `--require-seb`) は持たない。検査を実施していない proof と、整合性が通らなかった proof には付かない。
   */
  sebEvidence?: SebEvidence;
  /**
   * 検証を通った SEB の記録 (shared の `collectSebRecords`。授業の配布物との照合の材料。#1639)。受験者が書ける URL とハッシュを含む
   * ので、画面には出さない (出すのは照合の結果だけ)。付かない条件は `sebEvidence` と同じ
   */
  sebRecords?: SebRecords;
  /** 問題パッケージの入力条件と記録の照合 (shared の `summarizeInputConditions` の値そのもの。#1324)。扱いは `sebEvidence` と同じ */
  inputConditions?: InputConditionsEvidence;
  /**
   * 署名 cp は検査を通って時刻アンカー層が `anchored` になりうるが、新仕様の検証器の結果に post-hoc (#320) の照合
   * (`temporal`) が無いので `anchored` を名乗らせない (三層保証の temporal を `partial` で止める。verify-cli の
   * `temporalCapped` と同じ安全網。shared は #939 から照合を返すので、通常は付かない)。
   */
  postHocUnchecked?: boolean;
}

/** UI が「根拠」を示すために worker が組み立てる詳細情報。 */
export interface SignedCheckpointReport {
  /** proof に含まれる checkpoint の総数 (署名なしも含む) */
  totalCheckpoints: number;
  /** 署名された checkpoint の総数 (coverage.signedCount と同じ値だが UI 上の便宜) */
  signedCount: number;
  /** 検証に通った envelope 数 */
  validCount: number;
  /** firstSeenAt — worker 側で初回 KV 書込時に確定する。同一セッション乗っ取り防御の根拠 */
  firstSeenAt?: string;
  /** 全 envelope の initialEventChainHash (proof root) */
  initialEventChainHash?: string;
  /** 最初に署名された checkpoint の概要 */
  firstAnchor?: AnchorPoint;
  /** 最後に署名された checkpoint の概要 */
  lastAnchor?: AnchorPoint;
  /** envelope で使用された鍵 (重複なし) と registry での扱い */
  keys: AnchorKeyInfo[];
  /** 失敗 (valid=false) した envelope の要約。verify=true の時は空配列。 */
  failedEnvelopes: AnchorEnvelopeIssue[];
  /** 警告 (鍵 revoke 後の trust など) が付いた envelope */
  warningEnvelopes: AnchorEnvelopeIssue[];
}

export interface AnchorPoint {
  checkpointIndex: number;
  eventIndex: number;
  serverTimestamp: string;
  clientTimestamp: string;
}

export interface AnchorKeyInfo {
  keyId: string;
  /** registry に存在しない場合 'unknown' */
  status: 'active' | 'revoked' | 'unknown';
  algorithm?: string;
  description?: string;
  validFrom?: string;
  validUntil?: string;
  revokedAt?: string;
}

export interface AnchorEnvelopeIssue {
  checkpointIndex: number;
  eventIndex: number;
  /** 失敗または警告の理由 */
  reason: string;
}

/** 詳細な進捗情報 */
export interface ProgressDetails {
  phase: string; // 現在のフェーズ（metadata, chain, complete）
  current: number; // 現在の進捗（例: 検証済みイベント数）
  total: number; // 全体数（例: 総イベント数）
  totalEvents?: number; // 総イベント数
  totalSegments?: number; // チェックポイント区間数
  sampledSegments?: number; // サンプリング対象区間数
  currentSegment?: number; // 現在検証中の区間
  eventsVerified?: number; // 検証済みイベント数
}

/** 検証タブの状態 */
export interface VerifyTabState {
  id: string;
  filename: string;
  language: string;
  status: VerificationStatus;
  progress: number; // 0-100
  progressPhase?: string; // 現在のフェーズ（metadata, chain, etc.）
  progressDetails?: ProgressDetails; // 詳細な進捗情報
  proofData: ProofFile | null;
  verificationResult: VerificationResultData | null;
  error?: string;
  // プレーンテキストファイル（検証対象外）
  isPlaintext?: boolean;
  plaintextContent?: string;
  // 画像ファイル（プレビュー表示用）
  isImage?: boolean;
  imageBlob?: Blob;
  imageUrl?: string;
  // スクリーンショットデータ
  screenshots?: VerifyScreenshot[];
  // 記録開始時刻（チャートX軸表示用）
  startTimestamp?: number;
  // 信頼度計算結果
  trustResult?: TrustResult;
  // 差分比較用フィールド（plaintextファイル専用）
  /** 関連するproofファイルの最終コンテンツ */
  associatedProofContent?: string;
  /** 差分計算結果 */
  diffResult?: DiffResult;
  /** ソースファイルと証明内容が異なるかどうか */
  hasContentMismatch?: boolean;
  // proofファイルに関連付けられたソースファイルの不一致情報
  /** 関連するソースファイルの不一致情報（proofファイル専用） */
  associatedSourceMismatch?: ContentMismatchInfo;
  /** 試験モード (ADR-0006): grader が読み込んだ問題パッケージ (.tcexam)。完全束縛検証に使う。 */
  examManifest?: ExamPackageManifest;
  /**
   * 試験モード: grader が読み込んだ `exam-package@2` (JSON.parse した値。形は読み込み時に確かめ済みで、検証は shared の仕様の入口が行う。#941)。
   * `examManifest` とは同時に持たない (読み込むたびに片方だけにする)。
   */
  sealedExamPackage?: unknown;
  /**
   * 授業の教材の照合の材料 (ADR-0715 / #1258): 提出物の中の proof のパス (JSON 単体には無い) と、提出物の一覧
   * (`attachments.json`)。同じ提出物の proof は同じ `attachments` の配列を持つ。フォルダは、読めていないファイルがある間は無い (#1281)
   */
  classSubmission?: { path?: string; attachments: readonly ClassAttachmentsFileInput[] };
  /** 採点者が渡した `.tcclass` の原本との照合の結果 (参考の表示。status・信頼度には入れない)。渡していなければ無い */
  classMaterials?: ClassAttachmentCheck;
  /** `classMaterials` の照合に使った原本。SEB の記録 (#1639) は検証の結果と合わせて照合するので、表示を組むときに使う */
  classPackage?: AnyClassPackage;
}

/**
 * Worker が読んだ提出物 (ZIP・JSON 単体) の中の proof 1 件 (#1264)。`id` は読み込みごとの ID (`VerificationQueue.readSubmission` が
 * 振る)、`index` は verifier の `container.proofs` の何件目か。Worker がその提出物を持っている間は、proof を送らずにこれで指す
 */
export interface SubmissionRef {
  id: string;
  index: number;
}

/** キューアイテム */
export interface QueueItem {
  id: string;
  filename: string;
  rawData: string;
  /**
   * Worker が読んだ提出物の proof なら、その位置 (#1264)。Worker がその提出物を持っていればそれで検証し、持っていなければ
   * (Worker を作り直した後など) `rawData` の proof を proof 1 件の入口で検証する
   */
  submission?: SubmissionRef;
}

/** Worker メッセージ: メインスレッド→Worker (proof 1 件の検証) */
export interface WorkerRequestMessage {
  type: 'verify';
  id: string;
  /** 検証する proof。`submission` で Worker の持つ提出物を指すときは送らない */
  proofData?: ProofFile;
  /** Worker が持つ提出物の proof (#1264)。`proofData` とは同時に送らない */
  submission?: SubmissionRef;
  /** 検証モード。省略時はサーバ側のデフォルト ('full') を使う */
  mode?: VerificationMode;
  /** 試験モード (ADR-0006): 問題パッケージ (.tcexam)。あれば exam 束縛を完全検証する。 */
  manifest?: ExamPackageManifest;
  /** 試験モード: 問題パッケージ `exam-package@2` (JSON.parse した値。`manifest` とは同時に渡さない。#941) */
  sealedExamPackage?: unknown;
}

/** Worker メッセージ: Worker→メインスレッド */
export interface WorkerResponseMessage {
  type: 'progress' | 'result' | 'error';
  id: string;
  // progress
  current?: number;
  total?: number;
  phase?: string;
  totalEvents?: number; // 全イベント数
  // result
  result?: VerificationResultData;
  // error
  error?: string;
}

/**
 * Worker メッセージ: メインスレッド→Worker (提出物の読み込みと手放し。#1264)。`read` は提出物を verifier で 1 回だけ読み、
 * 読めたら Worker が container を `id` で持つ (`verify` の `submission` が指す)。`forget` でその container を手放す
 */
export type WorkerSubmissionRequest =
  { type: 'read'; id: string; input: SubmissionInput; format: SubmissionFormat } | { type: 'forget'; id: string };

/** Worker メッセージ: Worker→メインスレッド (提出物の読み込みの結果。#1264) */
export type WorkerSubmissionResponse =
  | { type: 'read-result'; id: string; reading: SubmissionReading }
  /** 読み込みそのものが例外で止まった (読めない提出物は `read-result` の `status: 'unreadable'`) */
  | { type: 'read-error'; id: string; error: string };

// ============================================================================
// UI コンポーネント用の型定義
// ============================================================================

/** チェーン検証エラー詳細 */
export interface ChainErrorDetails {
  errorAt: number; // エラーが発生したイベントインデックス
  errorType: 'sequence' | 'timestamp' | 'previousHash' | 'posw' | 'hash' | 'segmentEnd' | 'unknown';
  message: string; // エラーメッセージ
  expectedHash?: string; // 期待されたハッシュ値
  computedHash?: string; // 計算されたハッシュ値
  previousTimestamp?: number; // 前のタイムスタンプ（timestamp errorの場合）
  currentTimestamp?: number; // 現在のタイムスタンプ（timestamp errorの場合）
  totalEvents: number; // 全イベント数
}

/** 検証結果（UIコンポーネント用） */
export interface VerificationResult {
  chainValid: boolean;
  pureTyping: boolean;
  pasteCount?: number;
  internalPasteCount?: number;
  errorMessage?: string;
  chainErrorDetails?: ChainErrorDetails; // チェーン検証エラーの詳細
}

/** PoSW統計（UIコンポーネント用・表示形式） */
export interface PoswStatsDisplay {
  totalTime: number;
  avgTime: number;
}

// ============================================================================
// File System Access API 関連の型定義
// ============================================================================

/** File System Access API ファイルエントリ */
export interface FSAccessFileEntry {
  handle: FileSystemFileHandle;
  path: string;
  name: string;
  lastModified: number;
}

/** File System Access API フォルダエントリ */
export interface FSAccessFolderEntry {
  handle: FileSystemDirectoryHandle;
  path: string;
  name: string;
}

/** ディレクトリ読み取り結果 */
export interface ReadDirectoryResult {
  success: boolean;
  rootName: string;
  files: FSAccessFileEntry[];
  folders: FSAccessFolderEntry[];
  error?: string;
}

/** 階層フォルダ */
export interface HierarchicalFolder {
  id: string;
  name: string;
  path: string;
  parentId: string | null;
  expanded: boolean;
  depth: number;
  sourceType?: 'fsaccess' | 'zip' | 'file';
  /**
   * フォルダ内の ZIP から開いた行 (ZIP の配下の行ではなく ZIP そのもの) の、ZIP 自体のパス (`nested/sub.zip`)。
   * 同じ階層に同名の実フォルダがあるときの表示名に使う (#836)
   */
  zipPath?: string;
  directoryHandle?: FileSystemDirectoryHandle;
}

/** ファイルスナップショット（変更検知用） */
export interface FileSnapshot {
  path: string;
  lastModified: number;
  handle: FileSystemFileHandle;
}

/** 同期マネージャー コールバック */
export interface SyncManagerCallbacks {
  onFileAdded?: (file: FSAccessFileEntry) => void;
  onFileModified?: (file: FSAccessFileEntry) => void;
  onFileDeleted?: (path: string) => void;
  onFolderAdded?: (path: string, name: string) => void;
  onFolderDeleted?: (path: string) => void;
  onSyncComplete?: () => void;
  onSyncError?: (error: Error) => void;
}

/** FSAccess サービス コールバック */
export interface FSAccessCallbacks {
  onPermissionRequest?: () => void;
  onPermissionGranted?: () => void;
  onPermissionDenied?: (error: Error) => void;
  onReadProgress?: (current: number, total: number) => void;
  onError?: (error: Error) => void;
}

// ============================================================================
// 検証進捗UI用の型定義
// ============================================================================

/** 検証ステップの種類 */
export type VerificationStepType = 'metadata' | 'chain' | 'sampling' | 'complete';

/** 検証ステップの状態 */
export type VerificationStepStatus = 'pending' | 'running' | 'success' | 'error' | 'skipped';

// ============================================================================
// スクリーンショット検証用の型定義
// ============================================================================

/** スクリーンショットマニフェストエントリ（ZIPから読み込み） */
export interface ScreenshotManifestEntry {
  index: number;
  filename: string;
  imageHash: string;
  captureType: ScreenshotCaptureType;
  eventSequence: number;
  timestamp: number;
  createdAt: number;
  displayInfo: DisplayInfo;
  fileSizeBytes: number;
}

/** スクリーンショットマニフェスト（screenshots/manifest.json） */
export interface ScreenshotManifest {
  version: string;
  exportedAt: string;
  totalScreenshots: number;
  screenshots: ScreenshotManifestEntry[];
}

/** 検証用スクリーンショットデータ */
export interface VerifyScreenshot {
  id: string;
  filename: string;
  imageHash: string;
  captureType: ScreenshotCaptureType;
  eventSequence: number;
  timestamp: number;
  imageUrl: string | null; // Object URL（表示するときに作る。services/screenshotImageUrl.ts）
  imageBlob: Blob | null; // 画像データ
  verified: boolean; // ハッシュ検証結果
  missing?: boolean; // 画像ファイルが欠損しているか
  tampered?: boolean; // ハッシュ不一致（ファイルは存在するが、書いたときの記録と合わない）
  displayInfo: DisplayInfo;
  fileSizeBytes: number;
}

/** 統合チャートキャッシュ（Chart.js用） */
export interface IntegratedChartCache {
  totalTime: number;
  /** 記録開始時刻（Unix timestamp ms） */
  startTimestamp: number;
  events: {
    type: string;
    timestamp: number;
    eventIndex: number;
    data?: unknown;
  }[];
  screenshots: VerifyScreenshot[];
  typingSpeedData: { x: number; y: number }[];
  keystrokeData: {
    dwell: { x: number; y: number; key: string; eventIndex: number }[];
    flight: { x: number; y: number; key: string; eventIndex: number }[];
  };
  focusEvents: StoredEvent[];
  visibilityEvents: StoredEvent[];
  externalInputMarkers: { timestamp: number; type: InputType }[];
  /** 内部ペーストマーカー */
  internalPasteMarkers: { timestamp: number; eventIndex: number }[];
  /** 人間検証イベント（ファイル作成時のTurnstile認証） */
  humanAttestationEvents: { timestamp: number; eventIndex: number }[];
  /** 認証系イベント（termsAccepted, preExportAttestation） */
  authEvents: { timestamp: number; eventIndex: number; type: string }[];
  /** システムイベント（editorInitialized, networkStatusChange） */
  systemEvents: { timestamp: number; eventIndex: number; type: string }[];
  /** 実行イベント（codeExecution, terminalInput） */
  executionEvents: { timestamp: number; eventIndex: number; type: string }[];
  /** キャプチャイベント（screenShareStart/Stop, templateInjection） */
  captureEvents: { timestamp: number; eventIndex: number; type: string }[];
  /** ウィンドウリサイズイベント */
  windowResizeEvents: { timestamp: number; eventIndex: number }[];
  /** コンテンツスナップショットイベント */
  contentSnapshotEvents: { timestamp: number; eventIndex: number }[];
  maxSpeed: number;
  maxKeystrokeTime: number;
}

// ============================================================================
// 信頼度表示用の型定義
// ============================================================================

/**
 * 信頼度レベル。いちばん重い issue で決まる: `failed` = error あり、`partial` = warning あり、`noted` = note だけ、
 * `verified` = issue なし
 */
export type TrustLevel = 'verified' | 'noted' | 'partial' | 'failed';

/**
 * issue の重さ (#1441)。
 * - `error`: 検査が落ちた (または検査できなかった)
 * - `warning`: 証拠があるのに合わない・足りない
 * - `note`: 証拠が無い、確かめていない、または入力の仕方の事実。疑いの色にしない
 */
export type TrustIssueSeverity = 'error' | 'warning' | 'note';

/** 信頼度に影響する問題のコンポーネント */
export type TrustIssueComponent =
  'metadata' | 'version' | 'chain' | 'posw' | 'screenshots' | 'source' | 'anchoring' | 'exam' | 'typing';

/** 信頼度に影響する問題 */
export interface TrustIssue {
  component: TrustIssueComponent;
  severity: TrustIssueSeverity;
  message: string;
}

/** 信頼度計算結果 */
export interface TrustResult {
  level: TrustLevel;
  /** 重い順 (error → warning → note) */
  issues: TrustIssue[];
}

/**
 * スクリーンショット検証サマリー。
 *
 * shared の型 (verify-cli と同一) をそのまま使う。web だけ軸が欠けると
 * 「CLI は剥ぎ取り warning / web は緑」型の乖離になる (#213) ため再定義しない。
 * **未検査** (proof.json 単体投入で screenshots/ を伴わない) は `undefined` で表し、
 * 「スクショ 0 枚のセッション」(= `total: 0` のサマリ) と区別する (CLI と同じ意味付け)。
 */
export type { ScreenshotVerificationSummary } from '@typedcode/shared';

// ============================================================================
// 差分比較用の型定義
// ============================================================================

/** 差分結果 */
export interface DiffResult {
  /** ファイルが同一かどうか */
  isIdentical: boolean;
  /** 差分ハンク */
  hunks: DiffHunk[];
  /** 統計情報 */
  stats: {
    additions: number;
    deletions: number;
    unchanged: number;
  };
}

/** 差分ハンク */
export interface DiffHunk {
  lines: DiffLine[];
}

/** 差分行 */
export interface DiffLine {
  /** 行の種類 */
  type: 'added' | 'removed' | 'unchanged';
  /** 行の内容 */
  content: string;
  /** 元ファイルの行番号（removed/unchanged） */
  oldLineNumber?: number;
  /** 新ファイルの行番号（added/unchanged） */
  newLineNumber?: number;
}

/**
 * 提出物 (同梱ソースと proof.content) の照合で、proof に付く不整合の情報 (#293)。
 *
 * 判定 (`kind`) と重さ (`severity`) は shared の `matchSubmissionSources` / `submissionSeverity` の結論で、
 * verify-cli と同じ。`mismatch` / `ambiguous` (と、ソースがあるときの `uncheckable`) は error、
 * `missing-source` は warning。照合に問題が無い proof には付けない (`undefined`)。
 */
export interface ContentMismatchInfo {
  /** 期待されるソースの名前 (自己申告の filename から作った名前。作れなければ proof のファイル名) */
  filename: string;
  /** 行単位の差分の追加 / 削除行数 (`kind: 'mismatch'` のときだけ意味を持つ。他は 0) */
  additions: number;
  deletions: number;
  kind: Exclude<SubmissionPairStatus, 'match'>;
  severity: 'warning' | 'error';
}
