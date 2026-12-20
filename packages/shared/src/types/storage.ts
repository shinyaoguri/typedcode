/**
 * ストレージ・マルチタブ関連の型定義
 */

import type {
  EventType,
  InputType,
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
import type {
  ScreenshotCaptureData,
  ScreenShareStartData,
  ScreenShareStopData,
  ScreenShareOptOutData,
} from './screenshot.js';
import type { HumanAttestationEventData, TermsAcceptedData } from './attestation.js';
import type { StoredEvent, CheckpointData } from './proof.js';
import type { TemplateInjectionEventData } from './template.js';
import type { ExamSessionContext } from './exam.js';
import type { SessionStartToken } from './sessionStartToken.js';
import type { AddedEventDataV2, EditV2 } from '../specs/typingProofV2/events.js';
import type { ProofWriterSpec, TypingProofV1Context } from './typingProofV1.js';
import type { TypingProofV2Context } from './typingProofV2.js';
import type { FingerprintComponents } from './fingerprint.js';

/** PendingEvent用のデータ型（RecordEventInput.dataと同等） */
export type PendingEventDataType =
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

// ============================================================================
// マルチタブ関連
// ============================================================================

/** タブ切り替えイベント */
export interface TabSwitchEvent {
  timestamp: number;
  fromTabId: string | null;
  toTabId: string;
  fromFilename: string | null;
  toFilename: string;
}

/**
 * proof を初期化したときの fingerprint (#944)。root はこの hash に束縛されるので、復元はこれを使い、
 * 復元時に集め直した fingerprint では置き換えない (ブラウザの構成が変わると root と食い違う)。
 * 項目の無い旧い状態は、従来どおり復元時の fingerprint で復元する。
 */
export interface SerializedFingerprint {
  hash: string;
  components: FingerprintComponents;
}

/** シリアライズされたプルーフ状態 */
export interface SerializedProofState {
  events: StoredEvent[];
  currentHash: string | null;
  /** 初期ハッシュ再検証用nonce */
  initialHashNonce?: string | null;
  startTime: number;
  /** PoSW計算が完了していないイベント（後方互換性のためオプショナル） */
  pendingEvents?: PendingEventData[];
  /** チェックポイントデータ（サンプリング検証用） */
  checkpoints?: CheckpointData[];
  /** 試験モード (ADR-0006) の束縛コンテキスト。exam モードのみ */
  examContext?: ExamSessionContext | null;
  /** セッション開始トークン (ADR-0017)。casual/class で session/start 成功時のみ。リロード復帰で保持 */
  sessionStartToken?: SessionStartToken | null;
  /**
   * 記録の仕様 (#914)。無ければ legacy 1.2.0。typing-proof@1 / @2 のときだけ書く (legacy の状態の形は変えない)。
   * 復元 (`TypingProof.restoreState`) は仕様の違う状態を混ぜない。
   */
  spec?: ProofWriterSpec;
  /** typing-proof@1 の mode と anchor の元。`spec` が typing-proof@1 のときだけ持つ */
  typingProofV1?: TypingProofV1Context | null;
  /** typing-proof@2 の mode と anchor の元 (#1175)。`spec` が typing-proof@2 のときだけ持つ */
  typingProofV2?: TypingProofV2Context | null;
  /**
   * 初期化したときの fingerprint (#944)。legacy でも typing-proof@1 でも書く。無ければ復元時の値で復元する
   * (`TypingProof.fromSerializedState`)
   */
  fingerprint?: SerializedFingerprint;
}

/** 認証状態 */
export type VerificationState = 'pending' | 'verified' | 'failed' | 'skipped';

/** 認証詳細情報 */
export interface VerificationDetails {
  timestamp: string;
  failureReason?: string;
}

/** シリアライズされたタブ状態（localStorage用） */
export interface SerializedTabState {
  id: string;
  filename: string;
  language: string;
  content: string;
  proofState: SerializedProofState | null;
  createdAt: number;
  verificationState?: VerificationState;
  verificationDetails?: VerificationDetails;
}

/** マルチタブストレージ構造 */
export interface MultiTabStorage {
  version: 1;
  activeTabId: string;
  tabs: Record<string, SerializedTabState>;
  tabOrder: string[];
  tabSwitches: TabSwitchEvent[];
}

// ============================================================================
// 検証ページ関連
// ============================================================================

/** コンテンツキャッシュ */
export type ContentCache = Map<number, string>;

// ============================================================================
// IndexedDB セッション永続化関連
// ============================================================================

/** セッションメタデータ（IndexedDB格納用） */
export interface SessionMetadata {
  sessionId: string;
  createdAt: number;
  lastActiveAt: number;
  version: number;
  isActive: boolean;
  instanceId: string;
  activeTabId: string;
  tabOrder: string[];
}

/** タブデータ（IndexedDB格納用） */
export interface StoredTabData {
  id: string;
  sessionId: string;
  filename: string;
  language: string;
  content: string;
  createdAt: number;
  lastModifiedAt: number;
  lastWrittenEventIndex: number;
  currentHash: string | null;
  /** 初期ハッシュ再検証用nonce */
  initialHashNonce?: string | null;
  startTime: number;
  verificationState: VerificationState;
  verificationDetails?: VerificationDetails;
  /** チェックポイントデータ（サンプリング検証用） */
  checkpoints?: CheckpointData[];
  /** 試験モード (ADR-0006) の束縛コンテキスト。exam モードのみ */
  examContext?: ExamSessionContext | null;
  /** セッション開始トークン (ADR-0017)。casual/class で session/start 成功時のみ。リロード復帰で保持 */
  sessionStartToken?: SessionStartToken | null;
  /**
   * 閉じたタブ (#317)。true の行は復元の対象 (`loadTabs`) と復旧ダイアログの件数から外れ、メインメニューの
   * 「閉じたタブ」から開き直せる。旧い行には欄が無い (`undefined` は false と読む)。exam は付けずに削除する
   */
  archived?: boolean;
  /** 閉じた時刻 (epoch ms)。`archived` が true の行だけが持つ */
  archivedAt?: number;
  /**
   * タブの記録の仕様 (#935)。タブの作成時に決めて変えない。typing-proof@1 / @2 のタブだけが書く
   * (legacy の行の形は変えない)。項目の無い旧い行は legacy として復元する。
   */
  spec?: ProofWriterSpec;
  /** typing-proof@1 の mode と anchor の元 (root に束縛される)。`spec` が typing-proof@1 のときだけ持つ */
  typingProofV1?: TypingProofV1Context | null;
  /** typing-proof@2 の mode と anchor の元 (#1175。root に束縛される)。`spec` が typing-proof@2 のときだけ持つ */
  typingProofV2?: TypingProofV2Context | null;
  /**
   * タブの proof を初期化したときの fingerprint (#944。root に束縛される)。legacy の行にも書く。
   * 項目の無い旧い行は、従来どおり復元時の fingerprint で復元する
   */
  fingerprint?: SerializedFingerprint;
}

/**
 * タブのチェーンの書き込み位置 (IndexedDB の `tabProgress`。#627)。
 *
 * イベントを append するたびに変わる小さな状態だけを、全文とチェックポイントを持つ tabs 行から分けて持つ。
 * `SessionStorageService.appendEvent` が events の add と同じ transaction で put する (片方だけ残らない)。
 * 読み出し (`getTab` / `loadTabs`) は tabs 行と重ね、`lastWrittenEventIndex` の大きい方の
 * `lastWrittenEventIndex` / `currentHash` を採る。復元のチェーンの続きは、これではなく events 末尾の hash を正とする (#322)。
 */
export interface StoredTabProgressData {
  tabId: string;
  sessionId: string;
  lastWrittenEventIndex: number;
  currentHash: string | null;
  /** 最後に append した時刻 (epoch ms) */
  lastModifiedAt: number;
}

/** イベントデータ（IndexedDB格納用） */
export interface StoredEventData {
  id?: number;
  tabId: string;
  sessionId: string;
  eventIndex: number;
  eventData: StoredEvent;
  writtenAt: number;
}

/** タブ切り替えイベント（IndexedDB格納用） */
export interface StoredTabSwitchData {
  id?: number;
  sessionId: string;
  switchEvent: TabSwitchEvent;
}

/**
 * 復元時に証明 (チェーンの replay) と食い違った元の content (IndexedDB の `unprovenContents`。#413)。
 *
 * PoSW の処理待ちが残ったまま閉じると、打鍵はチェーンに載らないのに content にだけ残る。
 * 復元はバッファを replay 版にして proof を valid に保ち、元の content はここに**追記のみ**で残す
 * (tabs の `saveTab` の put とは別のストアなので、その後の保存やリロードで上書きされない)。
 *
 * 保存済みのイベント列に sequence の飛びがあったときも、記録を飛びの手前で切り詰め、その後のコードを
 * ここに残す (#878。`reason: 'sequence-gap'`)。飛びより後のイベントは `truncatedEvents` に写してから
 * events ストアから外す (ADR-0058)。証明には戻さない。
 */
export type UnprovenContentReason = 'pending-events' | 'sequence-gap';

export interface StoredUnprovenContentData {
  /** 追記の順 (autoIncrement) */
  id?: number;
  tabId: string;
  /** 見つけたときのセッション。分からなければ `null` */
  sessionId: string | null;
  filename: string;
  language: string;
  /** 切り詰める前の元の content (証明に載っていない編集を含む) */
  content: string;
  /** 証明に載っている内容 (チェーンの replay) の文字数 */
  chainContentLength: number;
  /** 見つけた時点のチェーンのイベント数 */
  chainEventCount: number;
  /** 見つけた時刻 (epoch ms) */
  detectedAt: number;
  /**
   * 元の content を残した理由。無い行 (#413 の版が書いた行) は `'pending-events'` (処理待ちが残ったまま閉じた)。
   * `'sequence-gap'` は保存済みのイベント列の飛びで記録を切り詰めた (#878)
   */
  reason?: UnprovenContentReason;
  /**
   * `'sequence-gap'` のとき、切り詰めて events ストアから外した、飛びより後のイベント (保存されていた順)。
   * 証明ではない (チェーンに戻さない)。何が記録されていたかを後から確かめるためだけに残す
   */
  truncatedEvents?: StoredEvent[];
}

/** セッションサマリー（復旧ダイアログ用） */
export interface SessionSummary {
  sessionId: string;
  lastActiveAt: number;
  createdAt: number;
  tabs: TabSummary[];
}

/** タブサマリー（復旧ダイアログ用） */
export interface TabSummary {
  id: string;
  filename: string;
  language: string;
  eventCount: number;
  lastModifiedAt: number;
}

// ============================================================================
// 軽量ストレージ（sessionStorage用、eventsなし、V2フォーマット）
// ============================================================================

/** 軽量プルーフ状態（sessionStorage用、eventsなし） */
export interface LightweightProofState {
  /** 最後のイベントのシーケンス番号 */
  lastEventSequence: number;
  /** 現在のハッシュ */
  currentHash: string | null;
  /** 初期ハッシュ再検証用nonce */
  initialHashNonce?: string | null;
  /** 開始時間 */
  startTime: number;
  /** PoSW計算中のイベント（後方互換性のためオプショナル、復元時は使用しない） */
  pendingEvents?: PendingEventData[];
  /** チェックポイントデータ（サンプリング検証用） */
  checkpoints?: CheckpointData[];
  /** 試験モード (ADR-0006) の束縛コンテキスト。exam モードのみ */
  examContext?: ExamSessionContext | null;
  /** セッション開始トークン (ADR-0017)。casual/class で session/start 成功時のみ。リロード復帰で保持 */
  sessionStartToken?: SessionStartToken | null;
  /**
   * 記録の仕様 (#914)。無ければ legacy 1.2.0。typing-proof@1 / @2 のときだけ書く (legacy の状態の形は変えない)。
   * 復元 (`TypingProof.restoreState`) は仕様の違う状態を混ぜない。
   */
  spec?: ProofWriterSpec;
  /** typing-proof@1 の mode と anchor の元。`spec` が typing-proof@1 のときだけ持つ */
  typingProofV1?: TypingProofV1Context | null;
  /** typing-proof@2 の mode と anchor の元 (#1175)。`spec` が typing-proof@2 のときだけ持つ */
  typingProofV2?: TypingProofV2Context | null;
  /**
   * 初期化したときの fingerprint (#944)。legacy でも typing-proof@1 でも書く。無ければ復元時の値で復元する
   * (`TypingProof.fromSerializedState`)
   */
  fingerprint?: SerializedFingerprint;
}

/** 軽量タブ状態（sessionStorage用） */
export interface LightweightTabState {
  id: string;
  filename: string;
  language: string;
  /** ファイル内容は保持 */
  content: string;
  /** 軽量プルーフ状態（eventsなし） */
  proofState: LightweightProofState;
  createdAt: number;
  verificationState?: VerificationState;
  verificationDetails?: VerificationDetails;
}

/** 軽量マルチタブストレージ（V2フォーマット） */
export interface LightweightMultiTabStorage {
  version: 2;
  activeTabId: string;
  tabs: Record<string, LightweightTabState>;
  tabOrder: string[];
  tabSwitches: TabSwitchEvent[];
  /** セッションID（IndexedDBとの紐付け用） */
  sessionId: string;
}

// ============================================================================
// Pending Event（PoSW未完了イベント）
// ============================================================================

/** PoSW計算前のイベントデータ */
export interface PendingEventData {
  /** イベントの入力データ（RecordEventInputと同等） */
  input: {
    type: EventType;
    inputType?: InputType | null;
    data?: PendingEventDataType;
    rangeOffset?: number | null;
    rangeLength?: number | null;
    range?: TextRange | null;
    description?: string | null;
    isMultiLine?: boolean | null;
    deletedLength?: number | null;
    insertedText?: string | null;
    insertLength?: number | null;
    deleteDirection?: 'backward' | 'forward' | null;
    selectedText?: string | null;
    /** 編集の原因 (#1175)。typing-proof@2 の記録だけが持つ */
    edit?: EditV2 | null;
  };
  /** 記録時のタイムスタンプ（performance.now() - startTime） */
  timestamp: number;
  /** シーケンス番号 */
  sequence: number;
  /** 前のハッシュ（PoSW計算に必要） */
  previousHash: string | null;
  /** タブID */
  tabId: string;
  /** 作成日時（Date.now()） */
  createdAt: number;
}
