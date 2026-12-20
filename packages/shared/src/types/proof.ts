/**
 * 証明データ関連の型定義
 */

import type {
  EventType,
  InputType,
  DeleteDirection,
  TextRange,
  CursorPositionData,
  SelectionData,
  MousePositionData,
  VisibilityChangeData,
  FocusChangeData,
  KeystrokeDynamicsData,
  WindowSizeData,
  NetworkStatusData,
  SessionResumedData,
  EnvironmentProbeData,
  FullscreenChangeData,
  ExamOpenedEventData,
  LanguageSetEventData,
  CodeExecutionEventData,
  ReflectionNoteData,
} from './events.js';
import type { ExamProofBlock } from './exam.js';
import type { SessionStartToken } from './sessionStartToken.js';
import type {
  ScreenshotCaptureData,
  ScreenShareStartData,
  ScreenShareStopData,
  ScreenShareOptOutData,
} from './screenshot.js';
import type { HumanAttestationEventData, TermsAcceptedData } from './attestation.js';
import type { FingerprintComponents } from './fingerprint.js';
import type { TemplateInjectionEventData } from './template.js';
import type { AddedEventDataV2, EditV2 } from '../specs/typingProofV2/events.js';

// ============================================================================
// PoSW関連
// ============================================================================

/** Proof of Sequential Work データ */
export interface PoSWData {
  iterations: number; // 反復回数
  nonce: string; // 計算で使用したnonce
  intermediateHash: string; // 中間ハッシュ（検証用）
  computeTimeMs: number; // 計算時間（参考値、ミリ秒）
}

// ============================================================================
// イベントデータ
// ============================================================================

/** イベント記録時の入力データ */
export interface RecordEventInput {
  type: EventType;
  inputType?: InputType | null;
  data?:
    | string
    | CursorPositionData
    | SelectionData
    | MousePositionData
    | VisibilityChangeData
    | FocusChangeData
    | KeystrokeDynamicsData
    | WindowSizeData
    | NetworkStatusData
    | SessionResumedData
    | HumanAttestationEventData
    | TermsAcceptedData
    | ScreenshotCaptureData
    | ScreenShareStartData
    | ScreenShareStopData
    | ScreenShareOptOutData
    | TemplateInjectionEventData
    | EnvironmentProbeData
    | FullscreenChangeData
    | ExamOpenedEventData
    | LanguageSetEventData
    | CodeExecutionEventData
    | ReflectionNoteData
    | AddedEventDataV2
    | null;
  rangeOffset?: number | null;
  rangeLength?: number | null;
  range?: TextRange | null;
  description?: string | null;
  isMultiLine?: boolean | null;
  deletedLength?: number | null;
  insertedText?: string | null;
  insertLength?: number | null;
  deleteDirection?: DeleteDirection | null;
  selectedText?: string | null;
  isSnapshot?: boolean;
  /**
   * 編集の原因 (#1175。system-spec §4.12)。typing-proof@2 の `contentChange` では必須で、ほかのイベントでは渡さない。
   * legacy と typing-proof@1 の記録では、渡しても記録の入口で落とす (保存と書き出しの形は変わらない)
   */
  edit?: EditV2 | null;
}

/** ハッシュ計算に使用するイベントデータ */
export interface EventHashData {
  sequence: number;
  timestamp: number;
  type: EventType;
  inputType: InputType | null;
  data:
    | string
    | CursorPositionData
    | SelectionData
    | MousePositionData
    | VisibilityChangeData
    | FocusChangeData
    | KeystrokeDynamicsData
    | WindowSizeData
    | NetworkStatusData
    | SessionResumedData
    | HumanAttestationEventData
    | TermsAcceptedData
    | ScreenshotCaptureData
    | ScreenShareStartData
    | ScreenShareStopData
    | ScreenShareOptOutData
    | TemplateInjectionEventData
    | EnvironmentProbeData
    | FullscreenChangeData
    | ExamOpenedEventData
    | LanguageSetEventData
    | CodeExecutionEventData
    | ReflectionNoteData
    | AddedEventDataV2
    | null;
  rangeOffset: number | null;
  rangeLength: number | null;
  range: TextRange | null;
  previousHash: string | null;
  posw: PoSWData; // Proof of Sequential Work
}

/** 保存されるイベントデータ（ハッシュデータ + メタデータ） */
export interface StoredEvent extends EventHashData {
  hash: string;
  description: string | null;
  isMultiLine: boolean | null;
  deletedLength: number | null;
  insertedText: string | null;
  insertLength: number | null;
  deleteDirection: DeleteDirection | null;
  selectedText: string | null;
  /**
   * 編集の原因。typing-proof@2 の記録だけが持つ。その記録は `posw` のキーを持たないので、書き出した proof では
   * `StoredEventV2` として読む (この型の `posw` は legacy と typing-proof@1 のもの)
   */
  edit?: EditV2 | null;
}

/** イベント記録結果 */
export interface RecordEventResult {
  hash: string;
  /** チェーン上のインデックス。`recorded === false` のときは -1 */
  index: number;
  /**
   * イベントがハッシュチェーンに載ったか。記録中に例外が出てイベントが捨てられた場合は false
   * (そのとき hash / index は直前のイベントではなく「載らなかった」ことを表す: hash は現在の
   * チェーン先頭、index は -1)。呼び出し側は false のとき LogViewer / IndexedDB へ送らない (#284)。
   */
  recorded: boolean;
}

// ============================================================================
// メタデータ
// ============================================================================

/** 証明メタデータ */
export interface ProofMetadata {
  totalEvents: number;
  pasteEvents: number;
  internalPasteEvents: number;
  dropEvents: number;
  insertEvents: number;
  deleteEvents: number;
  /** insertTextなどに紛れた複数文字挿入・一括置換の件数 */
  bulkInsertEvents?: number;
  totalTypingTime: number;
  averageTypingSpeed: number;
}

/** 証明データ */
export interface ProofData {
  finalContentHash: string;
  /** fingerprint hash と組み合わせて initialEventChainHash を再計算するためのnonce */
  initialHashNonce?: string;
  /** イベント列の信頼根。イベントがある場合は event #0.previousHash と一致する */
  initialEventChainHash?: string | null;
  finalEventChainHash: string;
  deviceId: string;
  metadata: ProofMetadata;
}

/** 署名データ */
export interface SignatureData {
  totalEvents: number;
  finalHash: string | null;
  startTime: number;
  endTime: number;
  /**
   * `{ totalEvents, finalHash, startTime, endTime }` の `JSON.stringify` を SHA-256 にかけただけの値。
   * **鍵を使わないので署名ではなく、どこでも検証されない** (真正性・完全性の根拠にならない。
   * 改ざん耐性はハッシュチェーン・PoSW・署名付きチェックポイントが担う)。
   * 名前は旧形式からの互換のためで、proof 形式を変えないので改名しない。
   */
  signature: string;
  events: StoredEvent[];
}

/** タイピング証明ハッシュ生成結果 */
export interface TypingProofHashResult {
  typingProofHash: string;
  proofData: ProofData;
  compact: {
    hash: string;
    content: string;
    isPureTyping: boolean;
    deviceId: string;
    totalEvents: number;
  };
}

/** チェックポイントデータ */
export interface CheckpointData {
  eventIndex: number; // チェックポイント時点のイベントインデックス
  hash: string; // その時点のハッシュ値
  timestamp: number; // その時点のタイムスタンプ
  contentHash: string; // その時点のコンテンツハッシュ（オプショナル検証用）
  /** 署名済みチェックポイント (Workers 署名サービス由来)。任意 */
  signature?: SignedCheckpointEnvelope;
}

// ============================================================================
// Signed checkpoints
// ============================================================================

// 型本体は types/signedCheckpoint.ts に切り出し済み (browser/DOM 非依存にするため)
export type {
  SignedCheckpointPayload,
  SignedCheckpointAlgorithm,
  SignedCheckpointEnvelope,
  SignedCheckpointVerificationDetail,
  SignedCheckpointsVerificationResult,
} from './signedCheckpoint.js';

// セッション開始トークン (ADR-0017)。型本体は types/sessionStartToken.ts (browser/DOM 非依存)。
export type {
  SessionStartTokenPayload,
  SessionStartTokenAlgorithm,
  SessionStartToken,
  SessionStartTokenVerificationResult,
} from './sessionStartToken.js';

import type { SignedCheckpointEnvelope } from './signedCheckpoint.js';

/** エクスポートされる証明ファイル */
export interface ExportedProof {
  version: string;
  typingProofHash: string;
  typingProofData: ProofData;
  proof: SignatureData;
  fingerprint: {
    hash: string;
    components: FingerprintComponents;
  };
  metadata: {
    userAgent: string;
    timestamp: string;
    isPureTyping: boolean;
  };
  checkpoints?: CheckpointData[]; // 署名・未署名のチェックポイント列
  /** 試験モード (ADR-0006) の束縛ブロック。exam モードで生成された proof のみ持つ */
  exam?: ExamProofBlock;
  /**
   * セッション開始トークン (ADR-0017)。casual/class で session/start が成功したときのみ持つ。
   * `serverNonce` が root に焼かれ、検証器はこれを registry で検証して root をサーバアンカーする。
   */
  sessionStartToken?: SessionStartToken;
  /**
   * root がサーバアンカーされているか (ADR-0017)。`sessionStartToken` 同梱時 true。
   * オフライン劣化 (session/start 不達) や旧 proof では false / 省略 = 検証器が「root 未アンカー」warning。
   */
  rootAnchored?: boolean;
  /**
   * 生成時のモード (ADR-0011)。**自己申告ラベル**であり信頼判定の根拠にはしない
   * (採点側は実証拠 — exam なら束縛・スクショ有無等 — から保証度を導く)。後方互換のため
   * optional (旧 proof は持たない)。editor の EditorMode と同じ union。
   *
   * 注: exam proof は `mode:'exam'` と `exam` ブロックの両方を持つ (mode は exam ブロック
   * 有無から導出可能で**冗長**)。これは意図的 — `mode` は全モード共通の自己申告ラベルとして
   * 一貫させ、`exam` だけ欠落させて非対称にしない。信頼すべきは `exam` ブロック (暗号束縛) であり
   * `mode` ではない。
   */
  mode?: 'casual' | 'class' | 'assignment' | 'exam';
}
