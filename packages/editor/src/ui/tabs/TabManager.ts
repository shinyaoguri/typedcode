/**
 * TabManager - マルチタブ管理システム
 * 複数のタブとそれぞれのハッシュチェーンを管理
 *
 * IndexedDBを使用してセッションデータを永続化し、
 * ブラウザタブを閉じた後も復旧可能にする
 */

import * as monaco from 'monaco-editor';
import { TypingProof, typingProofV1 } from '@typedcode/shared';
import type {
  ProofWriterSpec,
  SessionStartToken,
  SignedCheckpointEnvelope,
  StoredEvent,
  TypingProofV1AnchorSource,
  TypingProofV1Context,
  TypingProofV2AnchorSource,
  TypingProofV2Context,
} from '@typedcode/shared';
import { tabsKey } from '../../core/storageKeys.js';
import type {
  FingerprintComponents,
  TabSwitchEvent,
  SerializedProofState,
  SerializedFingerprint,
  MultiTabStorage,
  LightweightTabState,
  LightweightMultiTabStorage,
  HumanAttestationEventData,
  VerificationState,
  VerificationDetails,
  StoredTabData,
  StoredUnprovenContentData,
  UnprovenContentReason,
  ExamSessionContext,
  CheckpointData,
} from '@typedcode/shared';
import {
  isTurnstileConfigured,
  performTurnstileVerification,
  type SessionStartRequest,
  type VerificationResult,
} from '../../services/TurnstileService.js';
import {
  LEGACY_PROOF_SPEC,
  TYPING_PROOF_V1_SPEC,
  TYPING_PROOF_V2_SPEC,
  resolveNewTabProofSpec,
  type ExamPackageFormat,
  type TabProofSpec,
} from '../../config/proofSpec.js';
import {
  type AnySessionToken,
  type SessionTokenV1,
  type SessionTokenV2,
  isLegacySessionToken,
  isSessionTokenV1,
  isSessionTokenV2,
  tokenProofSpec,
} from '../../services/sessionToken.js';
import type { EditorMode } from '../../core/mode.js';
import { performVerificationWithUI } from './TabVerificationUI.js';
import { resolveRestoreOrder } from './restoreOrder.js';
import { reconcileRestoredContent } from './restoredContent.js';
import {
  isTrimmedRecord,
  type RestoredSequenceGap,
  type TrimmedRestoredChain,
  trimRestoredChain,
} from './restoredChain.js';
import { shouldRecordTabSwitch } from './tabSwitchPolicy.js';
import { type SyncStatus, type PersistOutcome, resolveSyncStatus, isPersistFailure } from './syncStatus.js';
import { t } from '../../i18n/index.js';
import {
  type ArchivedTabSummary,
  type SessionStorageService,
  getSessionStorageService,
  EventChainConflictError,
} from '../../services/SessionStorageService.js';
import {
  type AnySignedCheckpointEnvelope,
  type SignedCheckpointEnvelopeV1,
  type SignedCheckpointEnvelopeV2,
  type SignedCheckpointService,
  createSignedCheckpointServiceIfEnabled,
} from '../../services/SignedCheckpointService.js';
import { CheckpointReceiptRecorder } from '../../services/CheckpointReceiptRecorder.js';
import { isStorageFullError } from '../../services/StorageCapacityProbe.js';
import { SigningTokenRetry } from '../../services/SigningTokenRetry.js';
import { debugLog } from '../../utils/logger.js';
import { monacoLanguageOf } from '../../config/SupportedLanguages.js';
import { TAB_CREATE_VERIFICATION_BUDGET_MS } from '../../config/timeouts.js';
import { EXAM_ATTESTATION_ACTION, buildExamHumanAttestation } from './humanAttestation.js';
import { createPoswWorker } from '../../workers/createPoswWorker.js';
import { CommittedEventAppender } from '../../core/CommittedEventAppender.js';

// Re-export for convenience
export type { VerificationState, VerificationDetails };

/** タブの実行時状態 */
export interface TabState {
  id: string;
  filename: string;
  language: string;
  typingProof: TypingProof;
  model: monaco.editor.ITextModel;
  createdAt: number;
  verificationState: VerificationState;
  verificationDetails?: VerificationDetails;
  /** Workers 署名サービス (VITE_API_URL 未設定時は null) */
  signedCheckpointService?: SignedCheckpointService | null;
  /**
   * 復元時に証明と食い違って保全した元の content (古い順。#413)。復元のたびに IndexedDB の
   * `unprovenContents` から読み戻す。救出 (ADR-0042) は IndexedDB に依存しないので、ここ (メモリ) を読む
   */
  unprovenContents?: readonly StoredUnprovenContentData[];
}

/**
 * 今回の復元で、証明と食い違って元の content をバッファから外したタブ (#413)。
 * main.ts が復元後に読んで、差分とダウンロードの通知を出す
 */
export interface RestoreDivergence {
  tabId: string;
  filename: string;
  language: string;
  /** 切り詰める前の元の content */
  original: string;
  /** 証明に載っている内容 (バッファに置いた版) */
  chainContent: string;
  /**
   * 外した理由。`'pending-events'` = 処理待ちが残ったまま閉じた (#413)、`'sequence-gap'` = 保存済みの
   * イベント列の飛びで記録を切り詰めた (#878)
   */
  reason: UnprovenContentReason;
}

/** タブ変更コールバック */
export type OnTabChangeCallback = (tab: TabState, previousTab: TabState | null) => void;

/** タブ更新コールバック */
export type OnTabUpdateCallback = (tab: TabState) => void;

/** 認証結果コールバック */
export type OnVerificationCallback = (result: VerificationResult) => void;

/** タブ作成コールバック (#405) */
export type OnTabCreatedCallback = (tab: TabState) => void;

/** proof の変化 (記録の受付・PoSW の確定) の通知 (#521) */
export type OnProofChangeCallback = () => void;

/** 同期状態と保存の結果 (定義は syncStatus.ts。main.ts などはここから import する) */
export type { SyncStatus, PersistOutcome };

/** 永続化の現況 (救出ファイルの manifest に載せる。#544) */
export interface PersistenceReport {
  /**
   * タブ id → IndexedDB への保存を TabManager が確かめたイベント数 (メモリ上の配列の先頭からの個数)。
   * まだ一度も確かめていないタブ (起動・復元の直後で保存が走っていない) は `null`
   */
  persistedEventCounts: ReadonlyMap<string, number | null>;
  /** 直近の永続化 (IndexedDB → sessionStorage) の結果。まだ一度も保存していなければ `null` */
  lastSave: PersistOutcome | null;
}

/** 同期状態変更コールバック */
export type OnSyncStatusChangeCallback = (status: SyncStatus) => void;

/** タブ作成オプション */
export interface CreateTabOptions {
  /** sessionStorageからの復元時はtrue（認証不要） */
  skipAttestation?: boolean;
  /**
   * 試験モード (ADR-0006) の束縛コンテキスト。指定されると:
   * - チェーン根を initialize ではなく initializeExam で確定 (genesis = 監督コード入力)
   * - #0 humanAttestation を best-effort で記録した直後に #1 examOpened を記録
   * - exam ロックを跨いで作るのは解錠フロー (setExamLock 前) のみ
   */
  examContext?: ExamSessionContext;
  /**
   * 試験開始ゲート中に先行取得した Turnstile + session/start の結果 (#236。`startExamPreAttestation`)。
   * examContext か examV1 / examV2 と併用する。token があれば #0 を verified の印にし、`null` (解錠の瞬間に未決着) や
   * 失敗なら合成 best-effort の印にする。ここでは Turnstile を待たない (ADR-0006)。
   */
  examVerification?: VerificationResult | null;
  /**
   * 先頭タブの humanAttestation を共有する (ADR-0012 N問バンドルの 2 番目以降のタブ用)。
   * 指定すると Turnstile / best-effort をやり直さず、この attestation を #0 に記録する
   * (TemplateImporter の共有 attestation と同じ発想)。
   */
  sharedAttestation?: HumanAttestationEventData;
  /**
   * exam-package@1 (typing-proof@1 の試験) の束縛 (#935)。指定するとタブは新仕様で作り、root を exam anchor
   * (`packageHash` + 監督コード + 問題の hash) に束縛する。`examContext` (legacy の `.tcexam`) とは排他。
   * 試験のタブの仕様は問題パッケージの形式が決める
   */
  examV1?: ExamBindingV1;
  /** exam-package@2 (typing-proof@2 の試験) の束縛 (#1144)。値の形は `examV1` と同じで、`packageHash` だけが @2 の式の値 */
  examV2?: ExamBindingV1;
}

/** 試験の束縛が付いていれば、その問題パッケージの形式 (3 つの束縛は排他)。付いていなければ undefined */
function examPackageFormatOf(options?: CreateTabOptions): ExamPackageFormat | undefined {
  if (options?.examV2) return 'exam-package@2';
  if (options?.examV1) return 'exam-package@1';
  return options?.examContext ? 'legacy' : undefined;
}

/** 新仕様の試験のタブを root に束縛する値 (`TypingProofV1AnchorSource` の exam から `type` を除いたもの) */
export interface ExamBindingV1 {
  examId: string;
  problemId: string;
  variant: string | null;
  /** その版の式の packageHash */
  packageHash: string;
  /** 監督コード (正準形) */
  startToken: string;
  /** その問題の `computeBundleProblemHash` */
  problemContentHash: string;
}

/** 閉じたタブの IndexedDB の行の扱い (#317)。`archive` は残す、`delete` は消す (exam) */
export type ClosedTabPolicy = 'archive' | 'delete';

/** proof の root に焼いた anchor (#935)。typing-proof@1 / @2 のタブだけが持つ (legacy は null) */
function anchorOf(typingProof: TypingProof): TypingProofV1AnchorSource | TypingProofV2AnchorSource | null {
  switch (typingProof.spec) {
    case 'legacy':
      return null;
    case 'typing-proof@1':
      return typingProof.getTypingProofV1Context()?.anchor ?? null;
    case 'typing-proof@2':
      return typingProof.getTypingProofV2Context()?.anchor ?? null;
  }
}

/**
 * proof の root に焼いた (anchor の) session token (#935)。legacy は `sessionStartToken`、typing-proof@1 / @2 は anchor が
 * session のときの `sessionStartToken`。anchor が none / exam のタブは持たない (null)
 */
function anchorTokenOf(typingProof: TypingProof): AnySessionToken | null {
  const anchor = anchorOf(typingProof);
  if (!anchor) return typingProof.sessionStartToken;
  return anchor.type === 'session' ? anchor.sessionStartToken : null;
}

/**
 * 保存に載せるタブの記録の仕様の項目 (#935)。typing-proof@1 / @2 のときだけ `spec` とその仕様の文脈を返し、
 * legacy と項目の無い旧い保存には何も足さない (legacy の保存の形は変えない)
 */
function specFieldsOf(state: {
  spec?: ProofWriterSpec;
  typingProofV1?: TypingProofV1Context | null;
  typingProofV2?: TypingProofV2Context | null;
}): Pick<SerializedProofState, 'spec' | 'typingProofV1' | 'typingProofV2'> {
  switch (state.spec) {
    case undefined:
    case 'legacy':
      return {};
    case 'typing-proof@1':
      return { spec: state.spec, typingProofV1: state.typingProofV1 ?? null };
    case 'typing-proof@2':
      return { spec: state.spec, typingProofV2: state.typingProofV2 ?? null };
  }
}

/** 飛びの手前で切り詰めた後のイベント列とチェックポイント (`trimRestoredEvents`) */
type RestoredChain = Pick<TrimmedRestoredChain, 'events' | 'checkpoints' | 'gap'>;

/** 保存先から読み取った 1 タブ (`TabManager.assembleRestoredTab` の入力。#1187) */
interface RestoredTabSource
  extends Pick<TabState, 'id' | 'filename' | 'language' | 'createdAt' | 'verificationState' | 'verificationDetails'> {
  /** 保存されていた content (証明に載っていない編集を含みうる) */
  content: string;
  /** 保存されていた証明の状態。イベントとチェックポイントは `chain` のものを使う */
  savedProof: Omit<SerializedProofState, 'events' | 'pendingEvents' | 'checkpoints'>;
  chain: RestoredChain;
}

/** PoSW の Worker を、PoSW を計算する仕様のタブにだけ作る (#1175。typing-proof@2 は PoSW を持たない) */
function createPoswWorkerFor(spec: TabProofSpec): Worker | undefined {
  switch (spec) {
    case 'legacy':
    case 'typing-proof@1':
      return createPoswWorker();
    case 'typing-proof@2':
      return undefined;
  }
}

/** 署名 cp を、タブの仕様の入口で proof に付ける (`attachSignedCheckpointService` が同じ仕様の envelope だけを渡す) */
function attachEnvelope(
  typingProof: TypingProof,
  spec: TabProofSpec,
  eventIndex: number,
  envelope: AnySignedCheckpointEnvelope
): boolean {
  switch (spec) {
    case 'legacy':
      return typingProof.attachSignedCheckpoint(eventIndex, envelope as SignedCheckpointEnvelope);
    case 'typing-proof@1':
      return typingProof.attachSignedCheckpointV1(eventIndex, envelope as SignedCheckpointEnvelopeV1);
    case 'typing-proof@2':
      return typingProof.attachSignedCheckpointV2(eventIndex, envelope as SignedCheckpointEnvelopeV2);
  }
}

/**
 * 保存に載せる、proof を初期化したときの fingerprint の項目 (#944)。状態にあれば写し、無ければ (旧い保存) 何も足さない。
 * 落とすと、復元は復元時の fingerprint にフォールバックし、構成が変わっていれば root と食い違う
 */
function fingerprintFieldOf(state: { fingerprint?: SerializedFingerprint }): Pick<SerializedProofState, 'fingerprint'> {
  return state.fingerprint ? { fingerprint: state.fingerprint } : {};
}

/** 試験の束縛を持つ proof か (legacy は `examContext`、新仕様は anchor が exam)。署名専用 token の取得を頼むかの判定 */
function isExamProof(typingProof: TypingProof): boolean {
  const anchor = anchorOf(typingProof);
  return anchor ? anchor.type === 'exam' : Boolean(typingProof.examContext);
}

/** UUID生成 */
function generateUUID(): string {
  return crypto.randomUUID();
}

/** タブ状態の sessionStorage キーは storageKeys.tabsKey() (モード別名前空間。ADR-0011 PR3)。 */
const OLD_STORAGE_KEYS = ['editorContent', 'editorLanguage', 'editorFilename', 'typingProof'];

export class TabManager {
  private tabs: Map<string, TabState> = new Map();
  private tabOrder: string[] = [];
  private activeTabId: string | null = null;
  private tabSwitches: TabSwitchEvent[] = [];
  /** 試験モードのタブロック (ADR-0010): true の間 createTab/closeTab を源流で拒否する。 */
  private examLocked = false;
  /**
   * 閉じたタブの IndexedDB の行の扱い (#317)。`archive` = tabs 行を `archived: true` で残し events も残す
   * (メインメニューの「閉じたタブ」から開き直せる)、`delete` = tabs 行・events・位置を消す (exam だけ。#145)。
   * 既定は消さない側
   */
  private closedTabPolicy: ClosedTabPolicy = 'archive';
  /**
   * 保存先からの復元中 (sessionStorage の V1・V2 と IndexedDB。`whileRestoring`)。タブを一覧に入れ始めてから、タブ切り替えの
   * 履歴と開いていたタブを戻し終えるまで true。この間は次の 2 つをする:
   * - 復元の最後の `switchTab` (開いていたタブに合わせる合成の切り替え) を履歴に足さない (#284 e5。足すとリロードのたびに溜まる)
   * - 保存の要求を書かずに覚えておく (`saveRequestedWhileRestoring`。#1263)。一覧が途中までの間に保存すると、sessionStorage と
   *   IndexedDB に途中までのタブの並びが残り、その後の再読み込みで残りのタブの並びと新しい中身が失われる
   */
  private isRestoring = false;
  /** 復元中に保存を求められたか (#1263)。復元が終わったら (例外で抜けても) 1 回だけ保存する */
  private saveRequestedWhileRestoring = false;
  private fingerprint: string | null = null;
  private fingerprintComponents: FingerprintComponents | null = null;
  /**
   * 署名専用の sessionStartToken (ADR-0027)。root には焼かず proof にも同梱しない。入るのは、
   * exam の試験開始ゲート中の先行取得 (`startExamPreAttestation`、#236) と best-effort 取得
   * (`acquireSigningToken`。`signingTokenRetries` が再取得する)、casual/class/assignment で
   * 作成時の予算 (`TAB_CREATE_VERIFICATION_BUDGET_MS`) を過ぎてから届いた token (#375)、全モードで
   * TOKEN_EXPIRED の後に取り直した token (#682)。
   * 予算内に届いた casual/class/assignment の token はタブの TypingProof が持つのでここには入らない。
   */
  private signingOnlyToken: SessionStartToken | null = null;
  /**
   * typing-proof@1 用の署名専用 token (session-token@1。#935)。`signingOnlyToken` の新仕様版で、
   * 同じ規律 (root には焼かない・proof にも同梱しない)。token は仕様ごとに別に持つ (同じセッションに
   * 違う仕様のタブが同居しても、それぞれに同じ仕様の token だけが付く)
   */
  private signingOnlyTokenV1: SessionTokenV1 | null = null;
  /** typing-proof@2 用の署名専用 token (session-token@2。#1175)。規律は `signingOnlyTokenV1` と同じ */
  private signingOnlyTokenV2: SessionTokenV2 | null = null;
  /**
   * サーバが TOKEN_EXPIRED で拒否した token の signature (#682)。`findSigningToken` の候補から外す
   * (期限はサーバの応答だけで決め、editor の時計では判定しない)。root の token は proof に残したまま
   */
  private readonly expiredSigningTokens = new Set<string>();
  /**
   * 署名専用 token の取得と再取得 (#236)。同時 1 本・ジッタ付き指数バックオフ (上限 5 分)・online で早める。
   * exam のタブが attach したとき (`attachSignedCheckpointService`) か、どのモードでも sign が
   * TOKEN_EXPIRED を返したとき (#682) に初めて動く。仕様ごとに別のインスタンス (#935)
   */
  private readonly signingTokenRetries: Readonly<Record<TabProofSpec, SigningTokenRetry>>;
  /**
   * このエディタの入口のモード (`/casual` 等。#935)。typing-proof@1 のタブは `mode` が root に束縛されるので、
   * 作成時にこの値を使う (main.ts が起動時に `setProofMode` で渡す)。試験の束縛 (`examV1` / `examV2`) があるタブだけが `exam` になる
   */
  private proofMode: EditorMode = 'casual';
  private editor: monaco.editor.IStandaloneCodeEditor;
  private onTabChangeCallback: OnTabChangeCallback | null = null;
  private onTabUpdateCallback: OnTabUpdateCallback | null = null;
  /** 言語変更の可否 (#727。試験の許可言語)。null は制限なし */
  private languageGuard: ((tab: TabState, language: string) => boolean) | null = null;
  private onVerificationCallback: OnVerificationCallback | null = null;
  private onSyncStatusChangeCallback: OnSyncStatusChangeCallback | null = null;
  private onTabCreatedCallback: OnTabCreatedCallback | null = null;
  private onProofChangeCallback: OnProofChangeCallback | null = null;
  /** 保存が容量切れで失敗したときの通知 (#626)。セッション中 1 回だけ呼ぶ */
  private onStorageFullCallback: (() => void) | null = null;
  private storageFullNotified = false;
  /** proof の変化の通知を microtask に積んである間 true (同じ tick の変化を 1 回にまとめる。#521) */
  private proofChangeNotifyQueued = false;
  /**
   * そのタブについて EventRecorder が走らせている記録 (PoSW の確定と LogViewer への反映) が片付くまで待つ
   * 関数 (#342)。EventRecorder が持つので main.ts が注入する。未設定ならこの待ちを省く。
   * IndexedDB への append はここに入らない (確定の通知を受ける `committedEventAppender` が持つ。#877)
   */
  private tabSettleBarrier: ((tabId: string) => Promise<void>) | null = null;
  /**
   * チェーンに確定したイベントを確定順に IndexedDB へ append する受け手 (#877)。append の起点はここだけで、
   * `watchProofChanges` が全タブの TypingProof に配線する (記録の入口によらない = 不変条件 5)
   */
  private committedEventAppender = new CommittedEventAppender(() => this.sessionService);
  /** 閉じたタブの後始末 (retireTab) のうち、まだ終わっていないもの */
  private retiringTabs = new Set<Promise<void>>();
  /** 開き直している最中の閉じたタブ (#317。二度押しで同じタブを 2 つ組み立てない) */
  private reopeningTabs = new Set<string>();
  private startTime: number = performance.now();
  private sessionService: SessionStorageService;

  /** 現在実行中の保存処理 */
  private currentSavePromise: Promise<void> | null = null;
  /**
   * flushToIndexedDB が直接走らせている保存 (#833)。currentSavePromise には載せない (載せると
   * デバウンス・再試行がそれを見て何もせずに戻り、flush 中に来た保存要求が走らなくなる。flush 末尾の
   * 同期状態の確定の条件も変わる)。閉じたタブの削除はこちらも待つ
   */
  private flushPersists = new Set<Promise<PersistOutcome>>();
  /** タブの保存の完了を待っている人 (`whenTabSaved`。#1147)。次に始まる `persistAll` が、状態を読む前に取り出す */
  private saveWaiters: Array<{ tabId: string; settle: (saved: boolean) => void }> = [];
  /** 次の保存が必要かどうか */
  private needsSave: boolean = false;
  /** デバウンス用タイマー */
  private saveDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  /** リセット確定後 (#323)。true の間は sessionStorage への保存と新しい保存要求を受け付けない */
  private persistenceSuspended = false;
  /** デバウンス待ち時間（ミリ秒） */
  private static readonly SAVE_DEBOUNCE_MS = 100;
  /** 保存に失敗したときの再試行間隔の初期値 (#543)。失敗が続くと倍々に延ばす */
  private static readonly SAVE_RETRY_INITIAL_MS = 2_000;
  /** 保存の再試行間隔の上限 (#543) */
  private static readonly SAVE_RETRY_MAX_MS = 60_000;
  /** 保存の再試行タイマー (#543)。失敗した保存の後にだけ張る */
  private saveRetryTimer: ReturnType<typeof setTimeout> | null = null;
  /** 次に失敗したときの再試行間隔。成功で初期値に戻す */
  private saveRetryDelayMs = TabManager.SAVE_RETRY_INITIAL_MS;
  /** 直近の永続化の結果 (#544。救出ファイルの manifest が読む) */
  private lastPersistOutcome: PersistOutcome | null = null;
  /** 現在の同期状態 */
  private currentSyncStatus: SyncStatus = 'synced';
  /**
   * IndexedDB へ保存済みのイベント数 (タブ毎、メモリ内配列先頭からの個数)。
   * 保存のたびに全イベントを IDB から読み直して差分計算すると長セッションで保存が
   * 線形に重くなる (#144) ため、初回だけ IDB と突合してカーソルを確定し、以降は
   * カーソル以降のみを append する。重複は events store の unique index が弾くので
   * カーソルが遅れていても二重保存にはならない。
   */
  private savedEventCursor: Map<string, number> = new Map();
  /** 今回の復元で元の content をバッファから外したタブ (#413。`takeRestoreDivergences` で受け取る) */
  private restoreDivergences: RestoreDivergence[] = [];

  constructor(editor: monaco.editor.IStandaloneCodeEditor) {
    this.editor = editor;
    this.sessionService = getSessionStorageService();
    const retryOf = (spec: TabProofSpec): SigningTokenRetry =>
      new SigningTokenRetry({
        acquire: () => this.acquireSigningToken(spec),
        hasToken: () => this.findSigningToken(undefined, spec) !== null,
      });
    this.signingTokenRetries = {
      [LEGACY_PROOF_SPEC]: retryOf(LEGACY_PROOF_SPEC),
      [TYPING_PROOF_V1_SPEC]: retryOf(TYPING_PROOF_V1_SPEC),
      [TYPING_PROOF_V2_SPEC]: retryOf(TYPING_PROOF_V2_SPEC),
    };
    // TabManager はアプリと同じ寿命なので解除しない。取得を頼まれる前 (exam でない) は何もしない
    if (typeof window !== 'undefined') {
      window.addEventListener('online', () => {
        for (const retry of Object.values(this.signingTokenRetries)) retry.notifyOnline();
      });
    }
  }

  /**
   * TabManagerを初期化
   * @returns 初期化成功時はtrue、reCAPTCHA失敗時はfalse
   */
  async initialize(fingerprintHash: string, fingerprintComponents: FingerprintComponents): Promise<boolean> {
    this.fingerprint = fingerprintHash;
    this.fingerprintComponents = fingerprintComponents;

    // 旧形式のデータを削除
    this.clearOldStorageData();

    // 保存されたタブデータを読み込む
    await this.loadFromStorage();

    // タブがない場合はウェルカム画面を表示するため、デフォルトタブは作成しない
    // 認証はユーザーが新規ファイル作成またはテンプレート読み込みを選択したタイミングで実行
    debugLog('[TabManager] initialize() completed, tabs.size:', this.tabs.size);
    return true;
  }

  /**
   * 旧形式のストレージデータを削除
   */
  private clearOldStorageData(): void {
    for (const key of OLD_STORAGE_KEYS) {
      if (localStorage.getItem(key) !== null) {
        localStorage.removeItem(key);
        debugLog(`[TabManager] Removed old storage key: ${key}`);
      }
    }
  }

  /**
   * タブ変更コールバックを設定
   */
  setOnTabChange(callback: OnTabChangeCallback): void {
    this.onTabChangeCallback = callback;
  }

  /**
   * タブ更新コールバックを設定
   */
  setOnTabUpdate(callback: OnTabUpdateCallback): void {
    this.onTabUpdateCallback = callback;
  }

  /**
   * 認証結果コールバックを設定
   */
  setOnVerification(callback: OnVerificationCallback): void {
    this.onVerificationCallback = callback;
  }

  /**
   * 同期状態変更コールバックを設定
   */
  setOnSyncStatusChange(callback: OnSyncStatusChangeCallback): void {
    this.onSyncStatusChangeCallback = callback;
  }

  /**
   * タブ作成コールバックを設定 (#405)
   * createTab / createTabFromTemplate で新しく作ったタブを登録した直後に同期で呼ぶ。
   * 復元 (sessionStorage / IndexedDB) の経路では呼ばない (復元したタブは既に記録済みのため)。
   */
  setOnTabCreated(callback: OnTabCreatedCallback): void {
    this.onTabCreatedCallback = callback;
  }

  /**
   * proof の変化の通知を設定する (#521)。どのタブの TypingProof でも、記録の受付 (pending への追加) と
   * PoSW の確定 (events への push の後) のたびに呼ぶ。EventRecorder を通らずに proof へ直接記録する経路
   * (export 前の attestation・contentSnapshot など) でも呼ばれるので、表示の追従をここ 1 点に寄せられる。
   *
   * 通知は microtask に回し、同じ tick の変化を 1 回にまとめる。同期で呼ばないのは、(1) 確定の直後に
   * TypingProof が待ち数 (getStats の pendingCount) を減らすので、その後の値を読ませるため、(2) 表示の
   * 更新の中で記録したイベント (ProofStatusDisplay の contentSnapshot) から表示の更新へ同期に再入させないため。
   */
  setOnProofChange(callback: OnProofChangeCallback | null): void {
    this.onProofChangeCallback = callback;
  }

  /**
   * IndexedDB への保存が容量切れらしい失敗 (`isStorageFullError`: `QuotaExceededError` と、Chromium がディスク満杯で返す I/O の失敗。`cause` の連鎖まで見る) になったときの通知を
   * 設定する (#626)。呼ぶのはセッション中 1 回だけ (再試行のたびに出さない)。同期状態の決め方
   * (`syncStatus.ts`) とは独立で、表示は `degraded` / `failed` のまま変わらない。
   */
  setOnStorageFull(callback: (() => void) | null): void {
    this.onStorageFullCallback = callback;
  }

  /**
   * TypingProof の pending の増減 (記録の受付と PoSW の確定) を保存と proof の変化の通知へ、イベントの確定を
   * IndexedDB への append (`committedEventAppender`。#877) へつなぐ。
   * タブの TypingProof を作る・復元する経路はすべてここを通す (どれか 1 つでも漏れると、その経路の
   * タブだけ保存・append・表示の追従が抜ける)。#0 などの最初の記録より前に呼ぶ。
   */
  private watchProofChanges(tabId: string, typingProof: TypingProof): void {
    typingProof.setOnPendingEventChange(() => {
      this.saveToStorage();
      this.queueProofChangeNotification();
    });
    this.committedEventAppender.watch(tabId, typingProof);
  }

  /**
   * そのタブについて、確定したイベントの IndexedDB への append がすべて終わるまで待つ (#877)。
   * 待っている間に始まった append も待つ。失敗した append も終わったものとして数える (reject しない)。
   */
  whenEventsAppended(tabId: string): Promise<void> {
    return this.committedEventAppender.whenTabSettled(tabId);
  }

  private queueProofChangeNotification(): void {
    if (!this.onProofChangeCallback || this.proofChangeNotifyQueued) return;
    this.proofChangeNotifyQueued = true;
    queueMicrotask(() => {
      this.proofChangeNotifyQueued = false;
      this.onProofChangeCallback?.();
    });
  }

  /**
   * タブを閉じるとき、そのタブの記録中イベントが片付くまで待つ関数を設定する (#342)。
   * EventRecorder.whenTabSettled を渡す。
   */
  setTabSettleBarrier(barrier: (tabId: string) => Promise<void>): void {
    this.tabSettleBarrier = barrier;
  }

  /**
   * 閉じたタブの後始末 (retireTab) がすべて終わるまで待つ (#342)。
   * closeTab / closeAllTabs は同期の戻り値を保つため後始末を待たない。待ちたい呼び出し元 (テスト) 用。
   */
  async whenTabsRetired(): Promise<void> {
    while (this.retiringTabs.size > 0) {
      await Promise.all([...this.retiringTabs]);
    }
  }

  /**
   * 永続化の現況を返す (#544)。読むだけで、保存も待機もしない (救出は保存の成功を前提にしない)。
   */
  getPersistenceReport(): PersistenceReport {
    const persistedEventCounts = new Map<string, number | null>();
    for (const id of this.tabs.keys()) {
      persistedEventCounts.set(id, this.savedEventCursor.get(id) ?? null);
    }
    return { persistedEventCounts, lastSave: this.lastPersistOutcome };
  }

  /**
   * 現在の同期状態を取得
   */
  getSyncStatus(): SyncStatus {
    return this.currentSyncStatus;
  }

  /**
   * 同期状態を更新し、コールバックを呼び出す
   */
  private updateSyncStatus(status: SyncStatus): void {
    if (this.currentSyncStatus !== status) {
      this.currentSyncStatus = status;
      this.onSyncStatusChangeCallback?.(status);
    }
  }

  /**
   * 全タブ閉じた時のコールバックを設定
   */
  private onAllTabsClosedCallback: (() => void) | null = null;

  setOnAllTabsClosed(callback: () => void): void {
    this.onAllTabsClosedCallback = callback;
  }

  /**
   * タブを閉じる直前に呼ぶコールバックを設定 (タブがまだあるうちに、そのタブの実行の結果を記録するため。#1295)
   */
  private onTabClosingCallback: ((tabId: string) => void) | null = null;

  setOnTabClosing(callback: (tabId: string) => void): void {
    this.onTabClosingCallback = callback;
  }

  /**
   * タブが存在するかどうか
   */
  hasAnyTabs(): boolean {
    return this.tabs.size > 0;
  }

  /**
   * 新しいタブを作成
   * Turnstileが設定されている場合、認証結果をevent #0として記録（成功・失敗問わず）
   * @returns 常にTabState（認証失敗でもタブ作成は続行）
   */
  /** このエディタの入口のモードを設定する (#935。typing-proof@1 のタブの root に束縛される `mode`) */
  setProofMode(mode: EditorMode): void {
    this.proofMode = mode;
  }

  /** 試験モードのタブロックを設定する (ADR-0010)。初期問題タブ生成後に有効化する。 */
  setExamLock(locked: boolean): void {
    this.examLocked = locked;
  }

  /** 閉じたタブの行を残すか消すか (#317)。exam だけ `delete` にする (main.ts) */
  setClosedTabPolicy(policy: ClosedTabPolicy): void {
    this.closedTabPolicy = policy;
  }

  async createTab(
    filename: string = 'untitled',
    language: string = 'c',
    content: string = '',
    options?: CreateTabOptions
  ): Promise<TabState | null> {
    if (this.examLocked) {
      console.warn('[TypedCode] Tab creation is locked (exam mode)');
      return null;
    }
    const id = generateUUID();
    const createdAt = Date.now();

    const typingProof = new TypingProof();

    // タブの記録の仕様は作成時に決め、変えない (#935)。試験は問題パッケージの形式 (examContext = legacy の
    // `.tcexam`、examV1 / examV2 = exam-package@1 / @2) が決め、それ以外は `resolveNewTabProofSpec` (既定 typing-proof@1)
    const spec = this.decideTabSpec(options);
    const poswWorker = createPoswWorkerFor(spec);

    // 認証状態を追跡
    let verificationState: VerificationState = 'skipped';
    let verificationDetails: VerificationDetails | undefined;

    // ADR-0017: casual/class は session/start で root をサーバアンカーする。
    // exam は独自束縛 (initializeExam)、sharedAttestation (バンドル 2 番目以降) は再認証しない。
    // root は serverNonce に依存するため、Turnstile を **initialize より先に** 実行する。
    // session/start の sessionId は署名 cp と一致させる必要があるので getCurrentSessionId() を使う
    // (verifier が token.sessionId ↔ 署名 cp sessionId の一致を要求する)。失敗時は非アンカーで継続。
    // #375: 認証全体を TAB_CREATE_VERIFICATION_BUDGET_MS で打ち切り、超過したら非アンカーで編集を始める
    // (#0 には failureReason 'timeout' の失敗 attestation)。予算の後に届いた token は root にも proof にも
    // 入れず、署名専用 token に回す (root は initialize で確定済みなので後から焼けない)。
    // 試験のタブ (束縛の付いたタブ) は解錠の瞬間に Turnstile を待たない (ADR-0006 / #236)。
    // #0 はゲート中の先行取得の結果で作る (下の分岐)
    const isExamTab = examPackageFormatOf(options) !== undefined;
    let interactiveAuth: Awaited<ReturnType<typeof performVerificationWithUI>> | null = null;
    if (!isExamTab && !options?.sharedAttestation && !options?.skipAttestation && isTurnstileConfigured()) {
      debugLog('[TabManager] Performing Turnstile + session/start for new tab...');
      const apiSessionId = this.sessionService.getCurrentSessionId();
      const sessionStart =
        (apiSessionId && this.fingerprint ? this.sessionStartRequest(apiSessionId, spec) : null) ?? undefined;
      interactiveAuth = await performVerificationWithUI('create_tab', t, sessionStart, {
        budgetMs: TAB_CREATE_VERIFICATION_BUDGET_MS,
      });
      void interactiveAuth.lateSessionToken.then((lateToken) => {
        if (lateToken) this.adoptSigningToken(lateToken, 'late tab-create token');
      });
    }

    // TypingProofインスタンスの root を確定する。
    // 試験モード (ADR-0006): examContext があれば root を packageHash + startToken に束縛する。
    // ADR-0017: session/start トークンがあれば serverNonce 込みでアンカー。無ければ従来式。
    // typing-proof@1 / @2: root = H(タグ, {mode, fingerprintHash, nonce, anchor, ...}) (anchor は none / session / exam)
    const authToken = interactiveAuth?.sessionToken ?? null;
    await this.initializeProof(typingProof, spec, authToken, poswWorker, options);

    // 期待した仕様と違う token が返ったら root には使えない。署名専用に回す (仕様ごとの slot に入る)
    if (authToken && tokenProofSpec(authToken) !== spec) {
      this.adoptSigningToken(authToken, 'tab-create token of another spec');
    }

    // Pending Event の増減を保存 (即時) と表示の追従へ、確定を IndexedDB への append へつなぐ (#877)。
    // 以下の #0 / examOpened / languageSet は、tabs 行 (最初のデバウンス保存が書く) より先に events に入る。
    // 作成がこの後で失敗するか、最初の保存の前にページが落ちると、tabs 行の無い events 行が残るが無害:
    // events を読む経路 (loadTabs / getTab / getSessionSummary / listArchivedTabs / 復元) はどれも tabs 行を
    // 引いてから tabId で events を読むので、その行には届かず、appendEvent も tabs 行の無いタブに位置
    // (tabProgress) を作らない。tabId は UUID なので後のタブと重ならず、clearSession と全消去は store ごと消す。
    // tabs 行が無ければ以前からタブは復元されないので、復元できる範囲は変わらない
    this.watchProofChanges(id, typingProof);

    // Signed checkpoint service を tab 毎に作成して hook を配線。
    // VITE_API_URL 未設定なら null (graceful degradation)。
    const signedCheckpointService = this.attachSignedCheckpointService(id, typingProof);

    // #0 humanAttestation を記録する。
    // 共有 attestation (ADR-0012 バンドルの 2 番目以降のタブ): 先頭タブの #0 を再利用し
    // Turnstile を再実行しない。examContext と併用する。
    if (options?.sharedAttestation) {
      await typingProof.recordHumanAttestation(options.sharedAttestation);
      verificationState = 'verified';
      verificationDetails = { timestamp: new Date().toISOString() };
    } else if (interactiveAuth) {
      verificationState = interactiveAuth.verificationState;
      verificationDetails = interactiveAuth.verificationDetails;

      // 認証結果をハッシュチェーンに記録（成功・失敗問わず）
      await typingProof.recordHumanAttestation(interactiveAuth.attestationData);

      // コールバックで通知
      this.onVerificationCallback?.(interactiveAuth.result);

      // 注意: 認証失敗でもタブ作成は続行（ブロックしない）
    } else if (isExamTab && !options?.skipAttestation) {
      // 試験モード (#236): Turnstile は試験開始ゲートの表示中に先行取得している (startExamPreAttestation)。
      // 解錠の瞬間に token が得られていれば #0 を verified の印に、未解決・失敗・未設定なら合成 best-effort の
      // 印にする。ここではサーバを待たない (100名・不安定網で開始を止めない = ADR-0006 の絶対条件)。
      // どちらでも「#0 = humanAttestation」を保つ。
      const attestation = buildExamHumanAttestation(options?.examVerification ?? null, {
        hostname: typeof window !== 'undefined' ? window.location.hostname : '',
        now: new Date(),
      });
      await typingProof.recordHumanAttestation(attestation);
      if (attestation.verified) {
        verificationState = 'verified';
        verificationDetails = { timestamp: attestation.timestamp };
      }
    }

    // 試験モード: 封印問題の開封を #1 examOpened として記録 (#0 humanAttestation の直後)。
    if (options?.examContext) {
      const ctx = options.examContext;
      await typingProof.recordExamOpened({
        examId: ctx.examId,
        problemId: ctx.problemId,
        variant: ctx.variant,
        packageHash: ctx.packageHash,
        problemContentHash: ctx.problemContentHash,
        openedAt: new Date().toISOString(),
      });
    }

    // 言語の決定を `languageSet` として記録する (#935)。#0 (と examOpened) の直後、
    // 内容を持つイベント (templateInjection など) より前で、`tabs.set` と `onTabCreatedCallback` より前に
    // 呼ぶ。legacy のタブでは何もしない (legacy に `languageSet` は無い)
    if (spec !== LEGACY_PROOF_SPEC) {
      await typingProof.recordLanguageSet(language);
    }

    // Monacoモデルを作成
    const model = monaco.editor.createModel(content, monacoLanguageOf(language));

    const tab: TabState = {
      id,
      filename,
      language,
      typingProof,
      model,
      createdAt,
      verificationState,
      verificationDetails,
      signedCheckpointService,
    };

    this.tabs.set(id, tab);
    this.tabOrder.push(id);
    // 最初のイベントで作った cp (typing-proof@2。#1175) を送る。署名に使う token はタブの一覧から探すので、
    // 一覧に入る前に頼まれた署名はここまで待っている
    if (typingProof.checkpoints.length > 0) signedCheckpointService?.retryPendingSignatures();
    // 起動時ワンショットの流し直し (#405)。#0 / #1 の記録より後に呼ぶので「#0 = humanAttestation」は崩れない。
    // 登録 (tabs.set) と同じ同期区間で呼ぶこと: 間に await を挟むと、その間の recordToAllTabs が
    // このタブにも載せたうえでスナップショットからも流し直す (二重) か、どちらにも載らない (漏れ)。
    this.onTabCreatedCallback?.(tab);

    // 最初のタブまたはアクティブタブがない場合はこのタブをアクティブに
    if (this.activeTabId === null) {
      await this.switchTab(id);
    }

    this.saveToStorage();
    return tab;
  }

  /**
   * Signed checkpoint service を tab に attach する共通処理。
   * - VITE_API_URL 未設定なら null を返す
   * - typingProof に onCheckpointCreated hook を仕掛け、新規 checkpoint を service へ流す
   * - 既存 checkpoints (restore 時に流入) があれば restore() で chain state を復元
   * - 署名するセッションは、proof が既に結びついたセッション (署名済み cp か root の token の sessionId) を優先し、
   *   無ければ今のセッションにする (#317)。前のセッションの閉じたタブを今のセッションで開き直しても、同じ proof の
   *   署名 cp の sessionId が混ざらず (verifier が拒否する)、root の token と cp の sessionId も食い違わない
   * - `recordTrimmed` (復元で記録を切り詰めたタブ。`isTrimmedRecord`) なら cp を署名に送らない (#900)
   */
  private attachSignedCheckpointService(
    tabId: string,
    typingProof: TypingProof,
    existingCheckpoints?: readonly import('@typedcode/shared').CheckpointData[],
    recordTrimmed = false
  ): SignedCheckpointService | null {
    const currentSessionId = this.sessionService.getCurrentSessionId();
    if (!currentSessionId) return null;
    // 署名の仕様はタブの記録の仕様に従う (#935)。token と cp は同じ仕様のものだけを付ける
    const spec = typingProof.spec;
    const sessionId =
      existingCheckpoints?.find((cp) => cp.signature)?.signature?.payload.sessionId ??
      anchorTokenOf(typingProof)?.payload.sessionId ??
      currentSessionId;

    const service = createSignedCheckpointServiceIfEnabled({
      sessionId,
      tabId,
      spec,
      recordTrimmed,
      getInitialEventChainHash: () => typingProof.getInitialEventChainHash(),
      // ADR-0027: sign は sessionStartToken 前提。token はセッション単位 (タブ横断) なので
      // 毎回セッションレベルで解決する (exam の best-effort 取得で後から届くケースに対応)。
      getSessionStartToken: () => this.findSigningToken(sessionId, spec),
      // TOKEN_EXPIRED (#682): その token をセッション単位で使えないと記憶し、署名専用 token を取り直す。
      // 取り直した token は signingOnlyToken に入れて root には焼かない (不変条件 1・3)
      onTokenExpired: (token) => this.handleSigningTokenExpired(token),
      // 署名の付与と checkpoint の作成は、イベントの記録と違って保存を起こさない。export の後に
      // 打鍵せず閉じると署名前の checkpoints で復元され、index が巻き戻ってサーバと 409 で衝突する (#654)。
      // どちらでも永続化を要求する (未署名の cp も残せば、再開後に restore() の冪等な再送に乗る)。
      attachSignature: (eventIndex, envelope) => {
        // sign が通った = 今の token は使える。取り直しの拒否の連続を戻す (#682)
        this.retryFor(spec).reportAccepted();
        const attached = attachEnvelope(typingProof, spec, eventIndex, envelope);
        if (attached) this.saveToStorage();
        return attached;
      },
      // 受け取った署名をチェーンに記録する (#1147)。署名を付けた状態の保存が済むまで待ってから記録する
      receipts: typingProof.recordsCheckpointReceipts
        ? new CheckpointReceiptRecorder({ typingProof, whenSaved: () => this.whenTabSaved(tabId) })
        : undefined,
    });
    if (!service) return null;

    typingProof.setOnCheckpointCreated((checkpoint) => {
      service.handleNewCheckpoint(checkpoint);
      this.saveToStorage();
    });

    if (existingCheckpoints && existingCheckpoints.length > 0) {
      void service.restore(existingCheckpoints);
    }

    // exam は root を exam 式で束縛するため session/start を通らず、token を持たない。
    // 署名クレデンシャルとしてだけ best-effort で取得する (ADR-0027。root には焼かない)。
    // 復元経路でも呼ばれるので、リロード後の exam セッションもここで回復する。失敗したら
    // signingTokenRetries がバックオフと online で取り直す (#236)。ゲート中の先行取得が走っていれば
    // それを 1 本と数えるので、2 本目は始めない。legacy の試験のタブには頼まない (editor は legacy の token を取らない = #963)
    if (isExamProof(typingProof) && !this.findSigningToken(undefined, spec) && this.mayAcquireSigningToken(spec)) {
      this.retryFor(spec).request();
    }
    return service;
  }

  /**
   * このセッションの署名クレデンシャル (sessionStartToken) を解決する (ADR-0027)。
   * casual/class/assignment は root アンカー時に取得した token が各タブの TypingProof にあり、
   * exam は best-effort 取得の signingOnlyToken を使う。
   * いずれも現在の sessionId と一致するものだけを候補にし (別セッションの遺物を送らない)、
   * その中で `issuedAt` が最新のものを返す (#227)。sign は token の最大有効期間 (30 日) を過ぎると
   * TOKEN_EXPIRED で拒否するので、最初に見つかったタブの古い token を使い続けると、後から開いた
   * タブが新しい token を持っていても全タブの署名が落ちる。期限の判定自体はサーバに任せる
   * (editor の時計では判定しない)。
   *
   * `sessionId` を渡すと、今のセッションの代わりにそのセッションの token を探す (#317。前のセッションの閉じたタブを
   * 開き直したとき、そのタブの proof が結びついたセッションで署名を続けるため)。
   * `spec` はこれから署名するタブの記録の仕様 (#935。既定 legacy)。同じ仕様の token だけを候補にする。
   */
  private findSigningToken(
    sessionId = this.sessionService.getCurrentSessionId(),
    spec: TabProofSpec = LEGACY_PROOF_SPEC
  ): AnySessionToken | null {
    if (!sessionId) return null;
    let latest: AnySessionToken | null = null;
    let latestIssuedAt = Number.NEGATIVE_INFINITY;
    const consider = (token: AnySessionToken | null | undefined): void => {
      if (token?.payload.sessionId !== sessionId) return;
      // 別の仕様の token は候補にしない (#935。同じセッションに違う仕様のタブが同居しても、
      // 署名には同じ仕様の token だけを使う。混ぜると Worker が SPEC_MISMATCH で拒否する)。
      // 種類の分からない token はどの仕様とも一致しない (#1175)
      if (tokenProofSpec(token) !== spec) return;
      // サーバが期限切れと返した token は送らない (#682。取り直しが要るかは `hasToken` がこれで判断する)
      if (this.expiredSigningTokens.has(token.signature)) return;
      const issuedAt = Date.parse(token.payload.issuedAt);
      // 解釈できない issuedAt は最古扱い (他に候補が無ければそれでも返す)
      const rank = Number.isFinite(issuedAt) ? issuedAt : Number.NEGATIVE_INFINITY;
      if (latest === null || rank > latestIssuedAt) {
        latest = token;
        latestIssuedAt = rank;
      }
    };
    consider(this.signingOnlyToken);
    consider(this.signingOnlyTokenV1);
    consider(this.signingOnlyTokenV2);
    for (const tab of this.tabs.values()) consider(anchorTokenOf(tab.typingProof));
    return latest;
  }

  /**
   * 署名専用 token を受け入れ、待機中の署名を全タブで再開する (ADR-0027)。root にも proof にも入れない。
   * exam の best-effort 取得と、作成時の予算を過ぎてから届いた token (#375) の共通の受け口。
   * どの token で署名するかは `findSigningToken` が決める (sessionId 一致 + issuedAt 最新) ので、
   * 別セッションの遺物になった token はここで入れても使われない。
   *
   * @returns 受け入れたら true。種類の分からない token は捨てて false を返す (どのタブの署名にも使えない。#1175)
   */
  private adoptSigningToken(token: AnySessionToken, source: string): boolean {
    // 仕様ごとの slot に入れる (#935)。別の仕様の token を上書きしない
    if (isSessionTokenV2(token)) this.signingOnlyTokenV2 = token;
    else if (isSessionTokenV1(token)) this.signingOnlyTokenV1 = token;
    else if (isLegacySessionToken(token)) this.signingOnlyToken = token;
    else {
      console.warn(`[TabManager] Session token of an unknown kind ignored (${source})`);
      return false;
    }
    debugLog(`[TabManager] Signing-only session token adopted (${source})`);
    this.retryAllPendingSignatures();
    return true;
  }

  /**
   * 署名を待っている cp を、一覧にある全タブで送り直す。送信中・再送の予約時刻の前・使える token が無いタブでは
   * 何も起きない (`SignedCheckpointService` の単一フライト)。
   *
   * 復元では、全タブを一覧に入れた後で呼ぶ (#1197)。復元したタブの署名サービスは、タブが一覧に入る前に送り始めようとして
   * token を見つけられず、待ちに入っている。タブごとでなく最後にまとめて呼ぶのは、token を持たないタブ (テンプレートの
   * タブなど) が、後から復元されるタブの token で署名することがあるため
   */
  private retryAllPendingSignatures(): void {
    for (const tab of this.tabs.values()) {
      tab.signedCheckpointService?.retryPendingSignatures();
    }
  }

  /** 仕様ごとの署名専用 token の取り直し (#935) */
  private retryFor(spec: TabProofSpec): SigningTokenRetry {
    return this.signingTokenRetries[spec];
  }

  /**
   * sign が TOKEN_EXPIRED を返した (#682)。その token を候補から外し、署名専用 token の取り直しを頼む。
   * 複数のタブが同じ token の拒否を報告しても取り直しは重ならない (`SigningTokenRetry` が取得中・待機中の
   * 報告を無視し、取り直した token や別タブのより新しい token が既にあれば取得しない)。
   */
  private handleSigningTokenExpired(token: AnySessionToken): void {
    this.expiredSigningTokens.add(token.signature);
    const spec = tokenProofSpec(token);
    // legacy の token は取り直さない (editor は legacy の token を取らない = #963)。そのタブの cp は以後、署名なしで残る。
    // 種類の分からない token は署名に使わない (`findSigningToken` が返さない) ので、ここには来ない
    if (spec === null || !this.mayAcquireSigningToken(spec)) {
      debugLog('[TabManager] Legacy signing token expired; not re-acquiring (the editor never acquires legacy tokens)');
      return;
    }
    debugLog('[TabManager] Signing token expired (TOKEN_EXPIRED); re-acquiring a signing-only token');
    this.retryFor(spec).reportRejected();
  }

  /**
   * この仕様の session token を新しく取ってよいか (#937 / #963)。新仕様はいつでも取る。legacy は取らない
   * (dev の上書きで作った legacy のタブも同じ。workers は `proofSpec` を省略した session/start を受けない = #938)。
   * 復元した legacy のタブは、手持ちの token (root に焼いた token・それまでに得た署名専用 token) が使える間だけ署名する
   */
  private mayAcquireSigningToken(spec: TabProofSpec): boolean {
    return spec !== LEGACY_PROOF_SPEC;
  }

  /**
   * 署名専用 token を 1 回取得する (ADR-0027)。exam の token が無いときと、どのモードでも TOKEN_EXPIRED の
   * 後の取り直し (#682) に使う。`signingTokenRetries` の取得関数で、直接は呼ばない
   * (同時 1 本とバックオフはそちらが守る)。
   * - UI は出さない (performTurnstileVerification を直接呼ぶ)。試験開始をブロックしない
   *   (ADR-0006 の絶対条件)。失敗したら署名なしで劣化し、次の再取得を待つ (#236)。
   * - root には焼かない (exam の root は封印束縛 = initializeExam、casual/class/assignment の root は作成時に
   *   確定済み)。proof にも同梱しない。
   * @returns token を得て採用したら true
   */
  private async acquireSigningToken(spec: TabProofSpec): Promise<boolean> {
    if (this.findSigningToken(undefined, spec)) return true;
    if (!this.mayAcquireSigningToken(spec)) return false;
    if (!isTurnstileConfigured()) return false;
    const sessionStart = this.sessionStartInput(spec);
    if (!sessionStart) return false;
    try {
      // 前面の認証 (タブ作成) の widget を消さないよう、専用の隠し容器に描く (#733)
      const result = await performTurnstileVerification('checkpoint_signing', { sessionStart, background: true });
      if (result.success && result.sessionToken) {
        return this.adoptSigningToken(result.sessionToken, 'best-effort');
      }
      console.warn(
        '[TabManager] Signing-only token acquisition failed; checkpoints stay unsigned until a retry succeeds:',
        result.error ?? result.failureReason
      );
    } catch (err) {
      console.warn(
        '[TabManager] Signing-only token acquisition threw; checkpoints stay unsigned until a retry succeeds:',
        err
      );
    }
    return false;
  }

  /** session/start に渡す sessionId と fingerprint (仕様ごと。#935)。揃っていなければ null */
  private sessionStartInput(spec: TabProofSpec): SessionStartRequest | null {
    const sessionId = this.sessionService.getCurrentSessionId();
    if (!sessionId || !this.fingerprint) return null;
    return this.sessionStartRequest(sessionId, spec);
  }

  /**
   * session/start の入力。typing-proof@1 / @2 は `proofSpec` を送り、fingerprintHash は書き出す components
   * (JSON を通した値) から `computeFingerprintHashV1` で求める (legacy の `JSON.stringify` の hash とは別の値。
   * 検証器が token の fingerprintHash と proof の値の一致を要求する)。
   * legacy は null (#963。legacy の token は取らない = `mayAcquireSigningToken`)。dev の上書きで作る legacy のタブは
   * session/start を通らず、root は未アンカー (ADR-0017 (b) の degraded fallback)・署名 cp 無しで記録する
   */
  private sessionStartRequest(sessionId: string, spec: TabProofSpec): SessionStartRequest | null {
    switch (spec) {
      case 'legacy':
        return null;
      case 'typing-proof@1':
      case 'typing-proof@2': {
        const fingerprintHash = this.fingerprintHashV1();
        return fingerprintHash ? { sessionId, fingerprintHash, proofSpec: spec } : null;
      }
    }
  }

  /**
   * 復元で `TypingProof.fromSerializedState` に渡す fingerprintHash。**状態に作成時の fingerprint が無いとき
   * (#944 より前に保存した状態) だけ使われる既定値**で、状態に `fingerprint` があれば shared はそちらを使う
   * (root は作成時の hash に束縛されるので、復元時に集め直した値で置き換えない)。
   * legacy は今の fingerprint の hash、typing-proof@1 / @2 は今の components から導いた値
   * (`computeFingerprintHashV1` と一致しないと shared が拒否する)。旧い状態では従来どおり「復元時の fingerprint」で
   * 復元するので、作成時と構成が変わっていれば root と合わない (旧い状態には作成時の値が無く、取り戻せない)
   */
  private restoreFingerprintHash(state: { spec?: ProofWriterSpec }): string {
    switch (state.spec) {
      case undefined:
      case 'legacy':
        return this.fingerprint!;
      case 'typing-proof@1':
      case 'typing-proof@2':
        return this.fingerprintHashV1() ?? this.fingerprint!;
    }
  }

  /** typing-proof@1 / @2 の fingerprintHash (書き出す components から導く値。@2 も同じ式)。components が無ければ null */
  private fingerprintHashV1(): string | null {
    if (!this.fingerprintComponents) return null;
    return typingProofV1.computeFingerprintHashV1(
      JSON.parse(JSON.stringify(this.fingerprintComponents)) as FingerprintComponents
    );
  }

  /**
   * 新しいタブの記録の仕様 (#935)。決めた値は作成後に変えない。試験の束縛が付いていれば問題パッケージの形式が
   * 決める。それ以外は `resolveNewTabProofSpec` (既定 typing-proof@1。dev の上書きだけが legacy・typing-proof@2 にする)。
   * 試験のモードのエディタは、束縛の無いタブを新仕様にしない (mode と anchor の組が合わない)
   */
  private decideTabSpec(options?: CreateTabOptions): TabProofSpec {
    const examFormat = examPackageFormatOf(options);
    if (examFormat) return resolveNewTabProofSpec(examFormat);
    if (this.proofMode === 'exam') return LEGACY_PROOF_SPEC;
    return resolveNewTabProofSpec();
  }

  /**
   * 新しいタブの root を、その仕様の式で確定する。作成時に得た token は、同じ仕様のものだけを root の anchor にする
   * (それ以外は anchor なしで始め、呼び出し側が署名専用に回す)。
   */
  private async initializeProof(
    typingProof: TypingProof,
    spec: TabProofSpec,
    token: AnySessionToken | null,
    poswWorker: Worker | undefined,
    options?: CreateTabOptions
  ): Promise<void> {
    switch (spec) {
      case 'typing-proof@2':
        return typingProof.initializeV2({
          mode: options?.examV2 ? 'exam' : this.proofMode,
          fingerprintComponents: this.fingerprintComponents!,
          anchor: this.anchorSourceV2(options?.examV2, token),
        });
      case 'typing-proof@1':
        return typingProof.initializeV1({
          mode: options?.examV1 ? 'exam' : this.proofMode,
          fingerprintComponents: this.fingerprintComponents!,
          anchor: this.anchorSourceV1(options?.examV1, token),
          externalWorker: poswWorker,
        });
      case 'legacy':
        if (options?.examContext) {
          return typingProof.initializeExam(
            this.fingerprint!,
            this.fingerprintComponents!,
            options.examContext,
            poswWorker
          );
        }
        if (isLegacySessionToken(token)) {
          return typingProof.initializeAnchored(
            this.fingerprint!,
            this.fingerprintComponents!,
            token.payload.serverNonce,
            token,
            poswWorker
          );
        }
        return typingProof.initialize(this.fingerprint!, this.fingerprintComponents!, poswWorker);
    }
  }

  /** typing-proof@1 の root の anchor の元。試験の束縛 > session-token@1 > なし */
  private anchorSourceV1(examV1: ExamBindingV1 | undefined, token: AnySessionToken | null): TypingProofV1AnchorSource {
    if (examV1) return { type: 'exam', ...examV1 };
    if (isSessionTokenV1(token)) {
      return { type: 'session', serverNonce: token.payload.serverNonce, sessionStartToken: token };
    }
    return { type: 'none' };
  }

  /** typing-proof@2 の root の anchor の元。試験の束縛 > session-token@2 > なし */
  private anchorSourceV2(examV2: ExamBindingV1 | undefined, token: AnySessionToken | null): TypingProofV2AnchorSource {
    if (examV2) return { type: 'exam', ...examV2 };
    if (isSessionTokenV2(token)) {
      return { type: 'session', serverNonce: token.payload.serverNonce, sessionStartToken: token };
    }
    return { type: 'none' };
  }

  /**
   * 試験開始ゲートの表示中に Turnstile + session/start を先行取得する (#236)。ゲートの `prompt()` と
   * 並行に走らせ、widget はゲートの中に描く (認証モーダルはゲートの裏に隠れるため)。対話チャレンジに
   * なっても受験者はゲートの中で解ける (解錠前なので試験時間を使わない)。
   *
   * 得た token はすぐ署名専用 token に採用する (root には焼かない。exam の root は封印束縛)。
   * 解錠の瞬間に `takeResult()` を呼ぶと、決着していればその結果を返し (#0 に使う)、未決着なら待たずに
   * null を返す (ADR-0006: サーバを critical path に置かない)。未決着の取得は表示中のチャレンジを止め、
   * token を得た後の段階 (session/start) なら止めずに、届いた token を署名専用に回す。失敗したら
   * `signingTokenRetries` がバックオフで引き継ぐ。
   *
   * @returns Turnstile 未設定・sessionId / fingerprint が無い・`spec` が legacy のときは null (ゲートは確認欄を出さない)
   */
  startExamPreAttestation(
    ui: {
      widgetContainer: HTMLElement;
      parentContainer: HTMLElement;
      onStateChange: (state: 'pending' | 'verified' | 'failed') => void;
    },
    /**
     * 先取りする token の仕様 (#935)。呼び出し側は `resolveExamTokenSpec` で決める。legacy の token は取らない
     * (#963) ので、legacy を渡すと null (先行取得しない)
     */
    spec: TabProofSpec
  ): { takeResult(): VerificationResult | null } | null {
    if (!isTurnstileConfigured()) return null;
    const sessionStart = this.sessionStartInput(spec);
    if (!sessionStart) return null;

    const controller = new AbortController();
    let settled: VerificationResult | null = null;
    ui.onStateChange('pending');
    const attempt: Promise<boolean> = performTurnstileVerification(EXAM_ATTESTATION_ACTION, {
      sessionStart,
      widgetContainer: ui.widgetContainer,
      parentContainer: ui.parentContainer,
      signal: controller.signal,
    })
      .catch(
        (err: unknown): VerificationResult => ({
          success: false,
          error: err instanceof Error ? err.message : String(err),
          failureReason: 'network_error',
        })
      )
      .then((result) => {
        settled = result;
        if (result.success && result.sessionToken) {
          const adopted = this.adoptSigningToken(result.sessionToken, 'exam start gate');
          ui.onStateChange('verified');
          return adopted;
        }
        ui.onStateChange('failed');
        return false;
      });

    return {
      takeResult: () => {
        if (settled) return settled;
        // 解錠は待たない。token を得る前ならチャレンジを止め、得た後なら session/start の結果を待たずに進む
        controller.abort();
        this.retryFor(spec).track(attempt);
        return null;
      },
    };
  }

  /**
   * タブを閉じる
   */
  closeTab(tabId: string): boolean {
    if (this.examLocked) {
      console.warn('[TypedCode] Tab close is locked (exam mode)');
      return false;
    }
    const tab = this.tabs.get(tabId);
    if (!tab) return false;
    this.onTabClosingCallback?.(tabId);

    // 閉じたタブとして残す内容は、モデルを破棄する前に読む (#317。閉じた後に編集は来ない)
    const content = tab.model.getValue();
    // モデルを破棄
    tab.model.dispose();
    // 署名サービスのリスナを解除
    tab.signedCheckpointService?.dispose();
    this.settleSaveWaiters((id) => id === tabId, false);

    // タブを削除
    this.tabs.delete(tabId);
    this.tabOrder = this.tabOrder.filter((id) => id !== tabId);
    this.savedEventCursor.delete(tabId);

    // IndexedDB の行を閉じたタブとして残し (exam は削除。#145, #317)、PoSW Worker を終了する (#342)。
    // 記録中のイベントの確定を待つので後段は非同期 (fire-and-forget)。
    this.retireTab(tab, content);

    // タブが0になった場合
    if (this.tabs.size === 0) {
      this.activeTabId = null;
      this.saveToStorage();
      // ウェルカム画面表示のコールバックを呼び出し
      this.onAllTabsClosedCallback?.();
      return true;
    }

    // アクティブタブが閉じられた場合、別のタブに切り替え
    if (this.activeTabId === tabId) {
      const remainingTabs = Array.from(this.tabs.keys());
      if (remainingTabs.length > 0) {
        this.switchTab(remainingTabs[0]!);
      }
    } else {
      // アクティブでないタブが閉じられた場合もUIを更新
      if (this.onTabUpdateCallback) {
        const activeTab = this.getActiveTab();
        if (activeTab) {
          this.onTabUpdateCallback(activeTab);
        }
      }
    }

    this.saveToStorage();
    return true;
  }

  /**
   * 閉じたタブ (tabs から外した直後) の後始末を非同期に進める (#342)。順序が要る:
   *
   * 1. `waitForQueueDrain`: 計算中のイベントの PoSW が確定するまで待つ。
   * 2. `tabSettleBarrier`: EventRecorder が走らせた記録の後段 (LogViewer への反映など) が済むまで待つ。
   * 3. `committedEventAppender.unwatch`: 確定の通知を外す (#877)。drain が打ち切られた (`drained: false`) とき、
   *    計算中だったイベントは後で確定しうる (dispose の後はメインスレッドで計算して確定する)。外さないと、その確定が
   *    閉じた (exam では消した) タブの events 行を書き、tabs 行の無い孤児を作る。以前もデバウンス保存は
   *    `this.tabs` だけを書くので、閉じたタブには書かなかった。
   * 4. `committedEventAppender.whenTabSettled`: 始まっている append が済むまで待つ (#877)。drain だけでは
   *    足りない。append は確定の通知 (push と同期) で始まるので drain の後には登録済みだが、終わってはいない。
   *    ここで待たずに行を消すと、そのあとで tabs 行の無い events 行が増える (孤児)。通知は 3 で外したので、
   *    待ち終えた後に始まる append は無い。記録の入口によらず (proof へ直接記録した分も) 待つ。
   * 5. 行の後始末 (`closedTabPolicy`):
   *    - `archive` (exam 以外。#317): `archiveTabInIndexedDB` が、確定したチェーンを欠けなく events に足し、
   *      tabs 行を `archived: true` で残す。計算中だったイベントも閉じたタブの記録に入る。
   *    - `delete` (exam): `deleteTabFromIndexedDB` が tabs 行と events 行を消す。計算中のイベントは捨てず、タブごと消える。
   * 6. `TypingProof.dispose()`: PoSW Worker を終了する。途中で失敗・打ち切りでも必ず終了する。
   *
   * 他のタブの記録には触らない。
   */
  private retireTab(tab: TabState, content: string): void {
    const policy = this.closedTabPolicy;
    const retiring = (async () => {
      try {
        const drain = await tab.typingProof.waitForQueueDrain();
        if (!drain.drained) {
          console.warn(
            `[TabManager] Closed tab ${tab.id} did not drain its PoSW queue (${drain.reason}); disposing anyway`
          );
        }
        await this.tabSettleBarrier?.(tab.id);
        this.committedEventAppender.unwatch(tab.typingProof);
        await this.committedEventAppender.whenTabSettled(tab.id);
        if (policy === 'archive') {
          await this.archiveTabInIndexedDB(tab, content);
        } else {
          await this.deleteTabFromIndexedDB(tab.id);
        }
      } catch (e) {
        console.warn('[TabManager] Failed to settle closed tab before disposing it:', e);
      } finally {
        // 途中で throw して 3 を通らなかったときも、閉じたタブへの append を止める
        this.committedEventAppender.unwatch(tab.typingProof);
        tab.typingProof.dispose();
      }
    })();
    this.retiringTabs.add(retiring);
    void retiring.then(() => this.retiringTabs.delete(retiring));
  }

  /**
   * 閉じたタブの IndexedDB 行とイベントを削除する (#145)。
   * 実行中の保存処理がタブを書き戻す競合を避けるため、完了を待ってから消す。デバウンスの保存
   * (currentSavePromise) に加えて flushToIndexedDB の保存も待つ (#833。flush が閉じたタブを書いている
   * 最中に消すと、その後に tabs 行と events 行が書き戻される)。ここより後に始まる保存は、もう
   * this.tabs に無いこのタブを書かない。
   * 削除は best-effort (失敗しても UI は既に閉じている)。
   */
  private async deleteTabFromIndexedDB(tabId: string): Promise<void> {
    if (!this.sessionService.isInitialized()) return;
    try {
      const running: Promise<unknown>[] = [this.currentSavePromise ?? Promise.resolve(), ...this.flushPersists];
      await Promise.all(running.map((p) => p.catch(() => undefined)));
      await this.sessionService.deleteTab(tabId);
    } catch (e) {
      console.warn('[TabManager] Failed to delete closed tab from IndexedDB:', e);
    }
  }

  /**
   * 閉じたタブを IndexedDB に残す (#317。exam 以外)。
   *
   * `deleteTabFromIndexedDB` と同じく、走っている保存 (デバウンス・flush) を待ってから書く (待たないと、
   * 閉じる前のスナップショットを書いている保存が後から archived の無い行で上書きする)。ここより後に始まる
   * 保存は、もう this.tabs に無いこのタブを書かない。
   *
   * 書くのは `SessionStorageService.archiveTab` の 1 transaction: メモリ上の確定したチェーンのうち IndexedDB に
   * 無いイベント (EventRecorder を通らない記録など) を足し、tabs 行を `archived: true` で置き、位置を揃える。
   * 失敗・中断しても行を消さない (閉じる前の行と events が残り、次の起動で開いたタブとして
   * 戻る = 削除には倒れない)。二重インスタンスの拒否 (`SessionOwnershipError` / `EventChainConflictError`) も
   * 同じく何も書かずに残す。
   */
  private async archiveTabInIndexedDB(tab: TabState, content: string): Promise<void> {
    if (!this.sessionService.isInitialized()) return;
    const sessionId = this.sessionService.getCurrentSessionId();
    if (!sessionId) return;
    try {
      const running: Promise<unknown>[] = [this.currentSavePromise ?? Promise.resolve(), ...this.flushPersists];
      await Promise.all(running.map((p) => p.catch(() => undefined)));
      const proofState = tab.typingProof.serializeState();
      const row: StoredTabData = {
        ...this.buildStoredTabData(tab.id, tab, sessionId, content, proofState),
        archived: true,
        archivedAt: Date.now(),
      };
      await this.sessionService.archiveTab(row, proofState.events);
    } catch (e) {
      console.warn('[TabManager] Failed to archive closed tab in IndexedDB (the previous rows are kept):', e);
    }
  }

  /** tabs 行に書く形 (`saveToIndexedDB`・閉じたタブの保存・開き直しで同じ形にする) */
  private buildStoredTabData(
    id: string,
    tab: TabState,
    sessionId: string,
    content: string,
    proofState: SerializedProofState
  ): StoredTabData {
    return {
      id,
      sessionId,
      filename: tab.filename,
      language: tab.language,
      content,
      createdAt: tab.createdAt,
      lastModifiedAt: Date.now(),
      lastWrittenEventIndex: proofState.events.length - 1,
      currentHash: proofState.currentHash,
      initialHashNonce: proofState.initialHashNonce,
      startTime: proofState.startTime,
      verificationState: tab.verificationState,
      verificationDetails: tab.verificationDetails,
      checkpoints: proofState.checkpoints,
      examContext: proofState.examContext,
      sessionStartToken: proofState.sessionStartToken,
      // proof を初期化したときの fingerprint (#944)。legacy の行にも書く
      ...fingerprintFieldOf(proofState),
      // タブの記録の仕様 (#935)。typing-proof@1 / @2 のタブだけが書く (legacy の行の形は変えない)
      ...specFieldsOf(proofState),
    };
  }

  /**
   * すべてのタブを閉じる（テンプレートインポート用）
   * 通常のcloseTabと異なり、最後の1つも閉じる
   */
  async closeAllTabs(): Promise<void> {
    const closedTabs = Array.from(this.tabs.values());
    for (const tab of closedTabs) this.onTabClosingCallback?.(tab.id);
    // 閉じたタブとして残す内容は、モデルを破棄する前に読む (#317)
    const contents = new Map(closedTabs.map((tab) => [tab.id, tab.model.getValue()] as const));

    // すべてのモデルと署名サービスを破棄
    for (const tab of this.tabs.values()) {
      tab.model.dispose();
      tab.signedCheckpointService?.dispose();
    }
    this.settleSaveWaiters(() => true, false);

    // 状態をクリア
    this.tabs.clear();
    this.tabOrder = [];
    this.activeTabId = null;
    // 切替の履歴は空にしない (#891)。取り込みは同じセッションの中の操作で、履歴はセッション単位
    // (IndexedDB には残っているので、メモリだけ空にすると、閉じて再開したときに古い履歴が戻って食い違う)
    this.savedEventCursor.clear();

    // ストレージもクリア
    sessionStorage.removeItem(tabsKey());
    // IndexedDB の行を閉じたタブとして残し (exam は削除。#145, #317。閉じたタブは復元の対象から外れるので
    // 復旧ダイアログにゴースト表示されない)、PoSW Worker を終了する (#342。残すと漏れる)。
    // 記録中のイベントの確定を待つので後段は非同期
    for (const tab of closedTabs) {
      this.retireTab(tab, contents.get(tab.id) ?? '');
    }
  }

  /**
   * テンプレートからタブを作成（Turnstile認証なし）
   * 最初のファイルの認証結果を共有して使用
   * @param filename - ファイル名
   * @param language - 言語ID
   * @param content - 初期コンテンツ
   * @param sharedAttestation - 共有する人間認証データ（最初のファイルから）
   */
  async createTabFromTemplate(
    filename: string,
    language: string,
    content: string,
    sharedAttestation: HumanAttestationEventData | null
  ): Promise<TabState | null> {
    const id = generateUUID();
    const createdAt = Date.now();

    // TypingProofインスタンスを作成
    const typingProof = new TypingProof();
    const spec = this.decideTabSpec();
    // テンプレートのタブは token を渡さず、どの仕様でも非アンカー (不変条件 1 の末尾)
    await this.initializeProof(typingProof, spec, null, createPoswWorkerFor(spec));

    // Pending Event の増減を保存 (即時) と表示の追従へつなぐ
    this.watchProofChanges(id, typingProof);

    // 署名サービス attach。最初の記録より前に付ける (typing-proof@2 は最初のイベントに cp を作る。#1175。createTab と同じ順)
    const signedCheckpointService = this.attachSignedCheckpointService(id, typingProof);

    // 共有された認証データがあれば event #0 として記録
    if (sharedAttestation) {
      await typingProof.recordHumanAttestation(sharedAttestation);
    }

    // 言語の決定 (#935。createTab と同じ位置 = #0 の直後・内容を持つイベントより前。legacy には無い)
    if (spec !== LEGACY_PROOF_SPEC) {
      await typingProof.recordLanguageSet(language);
    }

    // モデルを作成
    const model = monaco.editor.createModel(content, monacoLanguageOf(language));

    const tab: TabState = {
      id,
      filename,
      language,
      typingProof,
      model,
      createdAt,
      verificationState: sharedAttestation ? 'verified' : 'skipped',
      verificationDetails: {
        timestamp: new Date().toISOString(),
      },
      signedCheckpointService,
    };

    this.tabs.set(id, tab);
    this.tabOrder.push(id);
    // 起動時ワンショットの流し直し (#405)。登録と同じ同期区間で呼ぶ理由は createTab を参照
    this.onTabCreatedCallback?.(tab);

    // 最初のタブならアクティブに
    if (this.activeTabId === null) {
      await this.switchTab(id);
    }

    this.saveToStorage();
    return tab;
  }

  /**
   * タブを切り替え
   */
  async switchTab(tabId: string): Promise<boolean> {
    const tab = this.tabs.get(tabId);
    if (!tab) return false;

    const previousTabId = this.activeTabId;
    const previousTab = previousTabId ? (this.tabs.get(previousTabId) ?? null) : null;

    // タブ切り替えイベントを記録。
    // 復元中は履歴を復元済みの tabSwitches から取るので合成エントリを足さない (#284 e5)。
    // 足すと、リロードのたびに fromTabId: null の切替が蓄積する。
    if (shouldRecordTabSwitch(previousTabId, tabId, this.isRestoring)) {
      const switchEvent: TabSwitchEvent = {
        timestamp: performance.now() - this.startTime,
        fromTabId: previousTabId,
        toTabId: tabId,
        fromFilename: previousTab?.filename ?? null,
        toFilename: tab.filename,
      };
      this.tabSwitches.push(switchEvent);
      // sessionStorage は saveToStorage() 経由で保存されるが、IndexedDB には
      // 別途 append しないと sessionStorage が消えた復旧で履歴が失われる。
      void this.persistTabSwitch(switchEvent);
    }

    this.activeTabId = tabId;

    // エディタのモデルを切り替え
    this.editor.setModel(tab.model);

    // 言語を設定（モデル作成時に設定されているが、念のため）
    monaco.editor.setModelLanguage(tab.model, monacoLanguageOf(tab.language));

    // コールバックを呼び出し
    if (this.onTabChangeCallback) {
      this.onTabChangeCallback(tab, previousTab);
    }

    this.saveToStorage();
    return true;
  }

  /**
   * タブの名前を変更
   */
  renameTab(tabId: string, newFilename: string): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab) return false;

    tab.filename = newFilename;

    if (this.onTabUpdateCallback) {
      this.onTabUpdateCallback(tab);
    }

    this.saveToStorage();
    return true;
  }

  /**
   * 言語変更の可否を判定する関数を設定する (#727。試験の許可言語)。null で制限なし
   */
  setLanguageGuard(guard: ((tab: TabState, language: string) => boolean) | null): void {
    this.languageGuard = guard;
  }

  /**
   * タブの言語を変更 (言語の guard が拒否したら変えずに false)
   */
  setTabLanguage(tabId: string, language: string): boolean {
    const tab = this.tabs.get(tabId);
    if (!tab) return false;
    // 試験の許可言語 (#727)。許可されない言語には変えない (UI の選択肢を経ない呼び出しも止める)
    if (this.languageGuard && !this.languageGuard(tab, language)) return false;

    tab.language = language;
    monaco.editor.setModelLanguage(tab.model, monacoLanguageOf(language));

    if (this.onTabUpdateCallback) {
      this.onTabUpdateCallback(tab);
    }

    this.saveToStorage();
    return true;
  }

  /**
   * アクティブなタブを取得
   */
  getActiveTab(): TabState | null {
    if (!this.activeTabId) return null;
    return this.tabs.get(this.activeTabId) ?? null;
  }

  /**
   * アクティブなタブのTypingProofを取得
   */
  getActiveProof(): TypingProof | null {
    const tab = this.getActiveTab();
    return tab?.typingProof ?? null;
  }

  /**
   * 全タブを取得（tabOrder順）
   */
  getAllTabs(): TabState[] {
    return this.tabOrder.map((id) => this.tabs.get(id)).filter((tab): tab is TabState => tab !== undefined);
  }

  /**
   * タブIDでタブを取得
   */
  getTab(tabId: string): TabState | null {
    return this.tabs.get(tabId) ?? null;
  }

  /**
   * タブ切り替え履歴を取得
   */
  getTabSwitches(): TabSwitchEvent[] {
    return [...this.tabSwitches];
  }

  /**
   * タブ切り替えイベントを IndexedDB に永続化する (fire-and-forget)。
   * sessionStorage が消えた状態 (タブを閉じた後など) からの復旧で履歴を
   * 失わないために必要。UI をブロックしないよう await せず、失敗はログのみ。
   * @private
   */
  private async persistTabSwitch(switchEvent: TabSwitchEvent): Promise<void> {
    if (!this.sessionService.isInitialized()) return;
    try {
      await this.sessionService.saveTabSwitch(switchEvent);
    } catch (e) {
      console.error('[TabManager] Failed to persist tab switch to IndexedDB:', e);
    }
  }

  /**
   * タブの順序を変更
   * @param fromIndex 移動元インデックス
   * @param toIndex 移動先インデックス
   */
  reorderTab(fromIndex: number, toIndex: number): boolean {
    if (
      fromIndex < 0 ||
      fromIndex >= this.tabOrder.length ||
      toIndex < 0 ||
      toIndex >= this.tabOrder.length ||
      fromIndex === toIndex
    ) {
      return false;
    }

    const [movedId] = this.tabOrder.splice(fromIndex, 1);
    if (!movedId) return false;

    this.tabOrder.splice(toIndex, 0, movedId);

    // コールバック通知
    const activeTab = this.getActiveTab();
    if (activeTab && this.onTabUpdateCallback) {
      this.onTabUpdateCallback(activeTab);
    }

    this.saveToStorage();
    return true;
  }

  /**
   * 保存を止める (リセット確定用、#323)
   *
   * リセットは DB の削除の完了を待ってからリロードする。その間にデバウンス中・実行中の保存が
   * sessionStorage へ書くと、消したタブ状態がリロードで復元されてしまう。以後 sessionStorage への保存は
   * すべて無効にする (リロードで解除される。再開は無い)。
   */
  suspendPersistence(): void {
    this.persistenceSuspended = true;
    if (this.saveDebounceTimer) {
      clearTimeout(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }
    this.cancelSaveRetry();
    this.needsSave = false;
    this.settleSaveWaiters(() => true, false);
  }

  /**
   * タブのいまの状態の保存を頼み、その保存が済むまで待つ (#1147)。`saveToStorage` は完了を返さないので、保存が済んで
   * いることを条件にする処理 (署名 cp の受領の記録) はここで待つ。
   *
   * `true` は、この呼び出しより後に始まった保存が、タブの行を IndexedDB と sessionStorage の両方に書けたとき。どちらかに
   * 書けない・このタブの行だけ書けなかった (二重インスタンスの拒否)・IndexedDB を使えない・保存を止めた・タブを閉じた
   * ときは `false`。reject しない。作成の途中でまだ一覧に無いタブは、一覧に入った後の保存まで待つ。
   */
  private whenTabSaved(tabId: string): Promise<boolean> {
    if (this.persistenceSuspended) return Promise.resolve(false);
    return new Promise((settle) => {
      this.saveWaiters.push({ tabId, settle });
      this.saveToStorage();
    });
  }

  /** 条件に合うタブを待っている人を一覧から外して、渡す */
  private takeSaveWaiters(matches: (tabId: string) => boolean): typeof this.saveWaiters {
    const taken = this.saveWaiters.filter(({ tabId }) => matches(tabId));
    this.saveWaiters = this.saveWaiters.filter(({ tabId }) => !matches(tabId));
    return taken;
  }

  private settleSaveWaiters(matches: (tabId: string) => boolean, saved: boolean): void {
    for (const { settle } of this.takeSaveWaiters(matches)) settle(saved);
  }

  /**
   * sessionStorageに同期的に保存（beforeunload用）
   *
   * beforeunloadではasync処理が完了しないため、
   * sessionStorageのみに同期的に保存する。
   * IndexedDBとの整合性はリロード時にsessionStorageを優先して復元することで保証。
   */
  saveToStorageSync(): void {
    debugLog('[TabManager] saveToStorageSync called');

    // 復元の途中に離れるときは書かない (#1263)。書くと、途中までのタブの並びで次の復元が始まる。sessionStorage には
    // 復元を始める前の状態が残っている。離脱をやめたときのために、要求は覚えておく
    if (this.isRestoring) {
      this.saveRequestedWhileRestoring = true;
      return;
    }

    // デバウンスタイマーがあればキャンセル
    if (this.saveDebounceTimer) {
      clearTimeout(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }

    // sessionStorageに即座に保存 (成否はページを離れる直前なので表示に使わない)
    this.saveToSessionStorage();

    // needsSaveをクリア（この保存で最新状態が保存された）
    this.needsSave = false;

    debugLog('[TabManager] saveToStorageSync complete');
  }

  /**
   * ストレージに保存
   * - IndexedDB: 先に保存（完了を待機）
   * - sessionStorage: IndexedDB保存後に更新
   *
   * 重要:
   * 1. IndexedDBへの保存が完了してからsessionStorageを更新する（データ整合性保証）
   * 2. 高頻度呼び出し時はデバウンスして最新の状態のみを保存
   * 3. beforeunloadではsaveToStorageSync()を使用して同期的にsessionStorageに保存
   */
  saveToStorage(): void {
    if (this.persistenceSuspended) return;
    // 復元の途中は書かずに覚えておく (#1263)。全タブを一覧に入れ終えたら `whileRestoring` が 1 回だけ頼み直す
    if (this.isRestoring) {
      this.saveRequestedWhileRestoring = true;
      return;
    }

    // 次の保存が必要であることをマーク
    this.needsSave = true;

    // 保存待ち状態を通知。保存の失敗を表示している間は上書きしない (#543。打鍵のたびに
    // 失敗表示を点滅させない。状態を変えるのは次の永続化の結果だけ)
    if (!isPersistFailure(this.currentSyncStatus)) {
      this.updateSyncStatus('pending');
    }

    // デバウンス：短時間に複数回呼ばれた場合は最後の呼び出しのみ実行
    if (this.saveDebounceTimer) {
      clearTimeout(this.saveDebounceTimer);
    }

    this.saveDebounceTimer = setTimeout(() => {
      this.saveDebounceTimer = null;

      // 既に保存処理が実行中なら、完了後に再度保存される
      if (this.currentSavePromise) {
        return;
      }

      // 保存処理を開始
      this.executeSave();
    }, TabManager.SAVE_DEBOUNCE_MS);
  }

  /**
   * 実際の保存処理を実行
   * @private
   */
  private executeSave(): void {
    // needsSaveをクリアしてから保存開始
    // 保存中に新しいsaveToStorage()が呼ばれたらneedsSaveが再度trueになる
    this.needsSave = false;
    // この保存が再試行を兼ねる (#543)
    this.cancelSaveRetry();

    // 同期中状態を通知 (保存の失敗を表示している間は上書きしない。#543)
    if (!isPersistFailure(this.currentSyncStatus)) {
      this.updateSyncStatus('syncing');
    }

    // persistAll は reject しない (失敗は結果で返る)
    const save = this.persistAll();
    this.currentSavePromise = save.then(() => undefined);

    void save.then((outcome) => {
      this.currentSavePromise = null;

      // 保存中に新しい保存要求があった場合、最新状態で再保存
      if (this.needsSave) {
        this.executeSave();
      } else {
        this.settleSyncStatus(outcome);
      }
    });
  }

  /**
   * IndexedDB → sessionStorage の順に保存し、それぞれの成否を返す (#543)。reject しない。
   *
   * IndexedDB への保存が完了してから sessionStorage を更新する (データ整合性)。IndexedDB が
   * 失敗しても sessionStorage には保存する (リロードで復元できる最後の砦)。
   */
  private async persistAll(): Promise<PersistOutcome> {
    const waiters = this.takeSaveWaiters((tabId) => this.tabs.has(tabId));
    let savedTabs: ReadonlySet<string> = new Set();
    let idbOk = true;
    let error: unknown;
    try {
      savedTabs = await this.saveToIndexedDB();
    } catch (e) {
      idbOk = false;
      error = e;
      console.error('[TabManager] Failed to save to IndexedDB:', e);
      if (isStorageFullError(e)) this.notifyStorageFull();
    }

    let sessionStorageOk: boolean;
    try {
      sessionStorageOk = this.saveToSessionStorage();
    } catch (e) {
      sessionStorageOk = false;
      console.error('[TabManager] Failed to save to sessionStorage:', e);
    }

    const outcome: PersistOutcome = idbOk ? { idbOk, sessionStorageOk } : { idbOk, sessionStorageOk, error };
    this.lastPersistOutcome = outcome;
    const durable = idbOk && sessionStorageOk && !this.persistenceSuspended;
    for (const { tabId, settle } of waiters) settle(durable && savedTabs.has(tabId));
    return outcome;
  }

  /** 容量切れの通知をセッション中 1 回だけ出す (#626) */
  private notifyStorageFull(): void {
    if (this.storageFullNotified || !this.onStorageFullCallback) return;
    this.storageFullNotified = true;
    this.onStorageFullCallback();
  }

  /**
   * 保存の結果から同期状態を確定させる (#543)。失敗なら再試行を張り、成功なら再試行の間隔を戻す。
   */
  private settleSyncStatus(outcome: PersistOutcome): void {
    const status = resolveSyncStatus({
      idbOk: outcome.idbOk,
      sessionStorageOk: outcome.sessionStorageOk,
      hasPendingEvents: this.hasPendingEvents(),
    });
    this.updateSyncStatus(status);
    if (isPersistFailure(status)) {
      this.scheduleSaveRetry();
    } else {
      this.saveRetryDelayMs = TabManager.SAVE_RETRY_INITIAL_MS;
    }
  }

  /**
   * 失敗した保存の再試行を張る (#543)。間隔は SAVE_RETRY_INITIAL_MS から倍々で SAVE_RETRY_MAX_MS まで。
   * 待っている間に新しい保存要求が来たら、そのデバウンス保存 (executeSave) が取り消して自分で試す。
   */
  private scheduleSaveRetry(): void {
    if (this.persistenceSuspended) return;
    this.cancelSaveRetry();
    const delay = this.saveRetryDelayMs;
    this.saveRetryDelayMs = Math.min(delay * 2, TabManager.SAVE_RETRY_MAX_MS);
    this.saveRetryTimer = setTimeout(() => {
      this.saveRetryTimer = null;
      // 実行中・デバウンス中の保存があれば、その結果が状態を決める
      if (this.currentSavePromise || this.saveDebounceTimer) return;
      this.executeSave();
    }, delay);
  }

  private cancelSaveRetry(): void {
    if (this.saveRetryTimer) {
      clearTimeout(this.saveRetryTimer);
      this.saveRetryTimer = null;
    }
  }

  /**
   * いずれかのタブにpendingEventsがあるかチェック
   */
  private hasPendingEvents(): boolean {
    for (const [, tab] of this.tabs) {
      if (tab.typingProof.getPendingEvents().length > 0) {
        return true;
      }
    }
    return false;
  }

  /**
   * sessionStorageに軽量版を保存
   * @returns 保存できたか (リセット確定後で書かなかった場合は true。#543)
   * @private
   */
  private saveToSessionStorage(): boolean {
    // リセット確定後に保存が走ると、消したはずのタブ状態が sessionStorage に戻ってリロードで復元される (#323)
    if (this.persistenceSuspended) return true;

    const sessionId = this.sessionService.getCurrentSessionId() ?? '';

    // V2フォーマット: 軽量版（eventsなし）
    const storage: LightweightMultiTabStorage = {
      version: 2,
      activeTabId: this.activeTabId ?? '',
      tabs: {},
      tabOrder: this.tabOrder,
      tabSwitches: this.tabSwitches,
      sessionId,
    };

    for (const [id, tab] of this.tabs) {
      const lightweightTab: LightweightTabState = {
        id,
        filename: tab.filename,
        language: tab.language,
        content: tab.model.getValue(),
        proofState: tab.typingProof.serializeLightweightState(),
        createdAt: tab.createdAt,
        verificationState: tab.verificationState,
        verificationDetails: tab.verificationDetails,
      };
      storage.tabs[id] = lightweightTab;
    }

    // sessionStorageに保存（リロード用、軽量版）
    try {
      sessionStorage.setItem(tabsKey(), JSON.stringify(storage));
      return true;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'QuotaExceededError') {
        console.warn('[TabManager] sessionStorage quota exceeded - content may be too large');
      } else {
        console.error('[TabManager] Failed to save to sessionStorage:', e);
      }
      return false;
    }
  }

  /**
   * IndexedDBに保存（永続化用）
   * @returns 行を書けたタブの id (二重インスタンスに拒否されて飛ばしたタブと、使えないときは含まない)
   */
  private async saveToIndexedDB(): Promise<ReadonlySet<string>> {
    const savedTabs = new Set<string>();
    if (!this.sessionService.isInitialized()) return savedTabs;

    const sessionId = this.sessionService.getCurrentSessionId();
    if (!sessionId) return savedTabs;

    // タブデータを保存
    for (const [id, tab] of this.tabs) {
      const proofState = tab.typingProof.serializeState();

      // メモリ内イベントの整合性チェック
      if (proofState.events.length > 0) {
        const firstEvent = proofState.events[0];
        if (firstEvent && firstEvent.sequence !== 0) {
          console.error(
            `[TabManager] SAVE: Memory event chain broken for tab ${id}: first event has sequence ${firstEvent.sequence}`
          );
        }
      }

      try {
        // 未保存のイベントを IndexedDB に追加 (#144)。
        // 初回のみ既存イベントを全読みして欠落込みで突合し、以降はカーソル以降だけを
        // append する (保存は 100ms デバウンスで頻発するため、毎回の全読みは長セッションで
        // 保存を線形に重くする)。
        let newEventsCount = 0;
        const cursor = this.savedEventCursor.get(id);
        if (cursor === undefined) {
          // 初回 (リロード復旧直後など): 既存シーケンスと突合して欠落も補修する (従来挙動)
          const existingEvents = await this.sessionService.getEvents(id);
          const existingSequences = new Set(existingEvents.map((e) => e.sequence));
          for (const event of proofState.events) {
            if (event && !existingSequences.has(event.sequence)) {
              await this.sessionService.appendEvent(id, event);
              newEventsCount++;
            }
          }
        } else {
          for (let i = cursor; i < proofState.events.length; i++) {
            const event = proofState.events[i];
            if (event) {
              await this.sessionService.appendEvent(id, event);
              newEventsCount++;
            }
          }
        }
        this.savedEventCursor.set(id, proofState.events.length);

        if (newEventsCount > 0) {
          debugLog(
            `[TabManager] SAVE: Tab ${id}: saved ${newEventsCount} new events (total: ${proofState.events.length})`
          );
        }
      } catch (e) {
        if (e instanceof EventChainConflictError) {
          // 同じセッションに別インスタンスが先に違う hash のイベントを書いていた (#484 / #237)。
          // 保存層は events も tabs も変えずに拒否したので、ここで自分のスナップショットを
          // saveTab で上書きして汚さない。cursor も進めず、他のタブと sessionStorage の保存は続ける。
          // 検出時の read-only 化・UI は #237 PR-3
          console.error(`[TabManager] SAVE: skipped tab ${id}: ${e.message}`);
          continue;
        }
        throw e;
      }

      const tabData = this.buildStoredTabData(id, tab, sessionId, tab.model.getValue(), proofState);
      await this.sessionService.saveTab(tabData);
      savedTabs.add(id);
    }

    // アクティブタブとタブ順序を更新
    if (this.activeTabId) {
      await this.sessionService.updateActiveTabId(this.activeTabId);
    }
    await this.sessionService.updateTabOrder(this.tabOrder);
    return savedTabs;
  }

  /**
   * IndexedDBへの保存を完了させる（エクスポート前やbeforeunloadで呼び出す）
   *
   * 以下の処理を行う：
   * 1. デバウンスタイマー・再試行タイマーが動作中ならキャンセル
   * 2. 現在実行中の保存処理があれば完了を待機
   * 3. needsSaveがtrueなら（保存待ちの変更があれば）最新状態を保存
   * 4. 最新の状態を確実にIndexedDBに保存
   *
   * reject しない (#543)。保存の成否は戻り値で返す。export は proof をメモリ上のチェーンから
   * 作るので、保存先の障害で止めない (失敗の扱いは呼び出し側が決める)。
   */
  async flushToIndexedDB(): Promise<PersistOutcome> {
    debugLog('[TabManager] Flushing to IndexedDB...');

    // 1. デバウンスタイマーがあればキャンセル（即座に保存するため）
    if (this.saveDebounceTimer) {
      clearTimeout(this.saveDebounceTimer);
      this.saveDebounceTimer = null;
    }

    // 2. 現在実行中の保存処理があれば完了を待機 (reject しない)
    if (this.currentSavePromise) {
      debugLog('[TabManager] Waiting for current save to complete...');
      await this.currentSavePromise;
    }

    // この flush が再試行を兼ねる (待っている間に張られた再試行も含めて取り消す。#543)
    this.cancelSaveRetry();

    // 3. needsSaveがtrue（デバウンス中に変更があった）、または
    //    念のため最新状態を保存
    // executeSave と同じく保存の前に needsSave をクリアする。保存の await 中に来た
    // saveToStorage() は needsSave を立て直すので、その要求を握りつぶさずに残せる
    this.needsSave = false;
    debugLog('[TabManager] Saving latest state to IndexedDB...');
    // 閉じたタブの削除がこの保存を待てるように登録する (#833)
    const persisting = this.persistAll();
    this.flushPersists.add(persisting);
    let outcome: PersistOutcome;
    try {
      outcome = await persisting;
    } finally {
      this.flushPersists.delete(persisting);
    }

    // 4. 同期状態を確定する (#456)
    // 1. でデバウンスタイマーを取り消したので、状態を決める executeSave の完了処理は走らない。
    // flush の間に新しい保存要求が来ていれば (needsSave・タイマー・実行中の保存)、その保存が決める
    if (!this.needsSave && !this.saveDebounceTimer && !this.currentSavePromise) {
      this.settleSyncStatus(outcome);
    }

    debugLog('[TabManager] IndexedDB flush complete');
    return outcome;
  }

  /**
   * 復元 content をチェーン replay に整合させ、食い違った元の content を保全する (#142 / #413)。
   *
   * バッファは replay 版にして proof を valid に保つ (整合の判断は純関数 `reconcileRestoredContent`)。
   * 元の content は IndexedDB の `unprovenContents` に追記で残し (tabs の put とは別のストアなので、
   * この後の保存で上書きされない)、`restoreDivergences` に積んで main.ts の通知に渡す。保全を待ってから
   * 返すので、復元したバッファを保存する (`saveTab`) より先に元の content が残る。
   *
   * 2 回目以降の復元では replay が合うので何もしないが、保全済みの元の content は毎回読み戻して
   * `TabState.unprovenContents` に載せる (救出はメモリだけを読む = ADR-0042)。IndexedDB が使えなくても
   * 復元は止めず、元の content はメモリに残す。
   *
   * `gap` (保存済みのイベント列の飛び。#878) があれば、`events` は飛びの手前で切り詰めた後のもの。
   * replay が合っても合わなくても元の content を保全して知らせ、飛びより後のイベントは同じ transaction で
   * `unprovenContents` に写して events ストアから外す (`preserveTruncatedEvents`。ADR-0058)。外さないと、
   * 続きの入力が古い行と食い違って保存できない。
   */
  private async restoreContent(
    tab: { id: string; filename: string; language: string },
    savedContent: string,
    events: readonly StoredEvent[],
    gap: RestoredSequenceGap | null = null
  ): Promise<{ content: string; unprovenContents: StoredUnprovenContentData[] }> {
    const reconciled = reconcileRestoredContent(savedContent, events);
    if (reconciled.replayError !== undefined) {
      console.error(`[TabManager] Tab ${tab.id}: content replay failed during restore: ${reconciled.replayError}`);
    }

    const canPersist = this.sessionService.isInitialized();
    let preserved: StoredUnprovenContentData[] = [];
    if (canPersist) {
      try {
        // 飛びで外したイベント (#878) はメモリに載せない (救出は元のコードだけを読む)
        preserved = (await this.sessionService.getUnprovenContents(tab.id)).map(
          ({ truncatedEvents: _truncated, ...rest }) => rest
        );
      } catch (e) {
        console.error(`[TabManager] Tab ${tab.id}: could not read preserved original contents:`, e);
      }
    }

    if (gap) {
      const chainContent = reconciled.content;
      const base: StoredUnprovenContentData = {
        tabId: tab.id,
        sessionId: this.sessionService.getCurrentSessionId(),
        filename: tab.filename,
        language: tab.language,
        content: savedContent,
        chainContentLength: chainContent.length,
        chainEventCount: events.length,
        detectedAt: Date.now(),
      };
      // メモリ (救出が読む) には外したイベントを載せない。イベントは保存した行にだけ残す
      const record: StoredUnprovenContentData = { ...base, reason: 'sequence-gap' };
      if (canPersist) {
        try {
          await this.sessionService.preserveTruncatedEvents(base, gap.keptEventCount);
        } catch (e) {
          // 写せなければイベントも消さない (同じ transaction)。元の content だけでも残す
          console.error(`[TabManager] Tab ${tab.id}: could not move the events after the sequence gap:`, e);
          try {
            await this.sessionService.appendUnprovenContent(record);
          } catch (e2) {
            console.error(`[TabManager] Tab ${tab.id}: could not preserve the original content:`, e2);
          }
        }
      }
      this.restoreDivergences.push({
        tabId: tab.id,
        filename: tab.filename,
        language: tab.language,
        original: savedContent,
        chainContent,
        reason: 'sequence-gap',
      });
      return { content: chainContent, unprovenContents: [...preserved, record] };
    }

    const divergence = reconciled.divergence;
    if (divergence) {
      console.warn(
        `[TabManager] Tab ${tab.id}: restored content differs from the event chain ` +
          `(pending events were not restored). Buffer uses the chain version ` +
          `(${divergence.original.length} -> ${divergence.chainContent.length} chars); ` +
          `the original is preserved (#413).`
      );
      // 同じ元の content を既に残している (前回の復元の後、保存される前に閉じた) なら重ねない
      if (!preserved.some((record) => record.content === divergence.original)) {
        const record: StoredUnprovenContentData = {
          tabId: tab.id,
          sessionId: this.sessionService.getCurrentSessionId(),
          filename: tab.filename,
          language: tab.language,
          content: divergence.original,
          chainContentLength: divergence.chainContent.length,
          chainEventCount: events.length,
          detectedAt: Date.now(),
        };
        if (canPersist) {
          try {
            await this.sessionService.appendUnprovenContent(record);
          } catch (e) {
            // 保存できなくても、メモリ (TabState) には残して通知・ダウンロード・救出で取り出せるようにする
            console.error(`[TabManager] Tab ${tab.id}: could not preserve the original content:`, e);
          }
        }
        preserved = [...preserved, record];
      }
      this.restoreDivergences.push({
        tabId: tab.id,
        filename: tab.filename,
        language: tab.language,
        original: divergence.original,
        chainContent: divergence.chainContent,
        reason: 'pending-events',
      });
    }

    return { content: reconciled.content, unprovenContents: preserved };
  }

  /**
   * 保存済みのイベント列を、続きを記録できる形にそろえる (#878。判断は純関数 `trimRestoredChain`)。
   * 飛びがあれば手前で切り詰め、残したイベントの外を指すチェックポイントを外す。保全と通知は `restoreContent`
   */
  private trimRestoredEvents(
    tabId: string,
    events: StoredEvent[],
    checkpoints: CheckpointData[] | undefined
  ): RestoredChain {
    if (events.length > 0 && events[0]!.sequence !== 0) {
      console.error(
        `[TabManager] Event chain broken for tab ${tabId}: first event has sequence ${events[0]!.sequence}, expected 0`
      );
    }
    const trimmed = trimRestoredChain(events, checkpoints);
    if (trimmed.gap) {
      console.warn(
        `[TabManager] Event sequence gap at tab ${tabId}: event ${trimmed.gap.keptEventCount} has sequence ` +
          `${trimmed.gap.foundSequence}. The record is truncated to ${trimmed.gap.keptEventCount} events ` +
          `(${trimmed.gap.truncatedEventCount} events after the gap are preserved, not proven. #878).`
      );
    }
    if (trimmed.droppedCheckpointCount > 0) {
      console.warn(
        `[TabManager] Tab ${tabId}: dropped ${trimmed.droppedCheckpointCount} checkpoint(s) pointing past the restored events`
      );
    }
    return trimmed;
  }

  /**
   * 保存先から読み取った 1 タブを、実行時のタブに組み直す (sessionStorage V2 と IndexedDB からの復元と、閉じたタブの
   * 開き直しで共通。#1187)。保存先ごとの読み出しは呼び出し側が行う。
   * 処理待ち (`pendingEvents`) は復元しない。チェーンの続きは `TypingProof.restoreState` が events 末尾の hash から
   * 決める (#322。`savedProof.currentHash` は events が空のときの初期ハッシュとしてだけ使われる)
   *
   * `this.tabs` には入れない。呼び出し側は、登録した後で未署名の cp の再送を頼む (#1197。署名の token は
   * `this.tabs` から探すので、ここで接続した署名サービスは token を見つけられずに待っている)
   */
  private async assembleRestoredTab(source: RestoredTabSource): Promise<TabState> {
    const { id, savedProof, chain } = source;
    const proofState: SerializedProofState = {
      events: chain.events,
      currentHash: savedProof.currentHash,
      initialHashNonce: savedProof.initialHashNonce,
      startTime: savedProof.startTime,
      checkpoints: chain.checkpoints,
      examContext: savedProof.examContext,
      // sessionStartToken (ADR-0017) を必ず引き継ぐ。落とすと casual/class の
      // サーバアンカーが失われ、復元後の proof が root 不一致で検証不能になる。
      sessionStartToken: savedProof.sessionStartToken ?? null,
      // 作成時の fingerprint (#944)。落とすと復元時の fingerprint で復元され、構成が変わっていれば root と食い違う
      ...fingerprintFieldOf(savedProof),
      // タブの記録の仕様 (#935)。落とすと新仕様のタブが legacy として復元されて失敗する。
      // 項目の無い旧い保存は legacy のまま (新仕様へ上げない)
      ...specFieldsOf(savedProof),
    };
    const typingProof = await TypingProof.fromSerializedState(
      proofState,
      this.restoreFingerprintHash(proofState),
      this.fingerprintComponents!,
      createPoswWorkerFor(proofState.spec ?? LEGACY_PROOF_SPEC)
    );

    // Pending Event の増減を保存 (即時) と表示の追従へつなぐ
    this.watchProofChanges(id, typingProof);

    // #142 / #413: content がチェーンより先行していたら replay 結果へ整合させ、元の content は保全する
    const restored = await this.restoreContent(source, source.content, chain.events, chain.gap);
    // 切り詰めたかは保全した行まで見て決めるので、restoreContent の後に attach する (#900)
    const signedCheckpointService = this.attachSignedCheckpointService(
      id,
      typingProof,
      typingProof.checkpoints,
      isTrimmedRecord(chain.gap, restored.unprovenContents)
    );
    const model = monaco.editor.createModel(restored.content, monacoLanguageOf(source.language));

    return {
      id,
      filename: source.filename,
      language: source.language,
      typingProof,
      model,
      createdAt: source.createdAt,
      verificationState: source.verificationState,
      verificationDetails: source.verificationDetails,
      signedCheckpointService,
      unprovenContents: restored.unprovenContents,
    };
  }

  /**
   * 今回の復元で元の content をバッファから外したタブを受け取る (受け取ると空になる。#413)
   */
  takeRestoreDivergences(): RestoreDivergence[] {
    const taken = this.restoreDivergences;
    this.restoreDivergences = [];
    return taken;
  }

  /**
   * 保存先からタブを戻す処理を、復元中 (`isRestoring`) として走らせる (#1263)。その間に求められた保存は、終わってから
   * 1 回だけ頼む (デバウンスの保存なので、最後の `switchTab` の分とも 1 回にまとまる)。
   * 例外で抜けても頼む: 署名の付与や cp の作成が求めた保存を捨てると、署名の前の状態で復元されうる (#654)
   */
  private async whileRestoring<T>(restore: () => Promise<T>): Promise<T> {
    this.isRestoring = true;
    try {
      return await restore();
    } finally {
      this.isRestoring = false;
      if (this.saveRequestedWhileRestoring) {
        this.saveRequestedWhileRestoring = false;
        this.saveToStorage();
      }
    }
  }

  /**
   * sessionStorageから読み込み
   * V1フォーマット: eventsあり（従来形式）
   * V2フォーマット: eventsなし（軽量版）→ IndexedDBからevents取得
   */
  async loadFromStorage(): Promise<boolean> {
    try {
      const data = sessionStorage.getItem(tabsKey());
      if (!data) {
        // sessionStorageが空の場合、IndexedDBからのフォールバックを試みる
        debugLog('[TabManager] sessionStorage is empty, trying IndexedDB fallback');
        const sessionId = this.sessionService.getCurrentSessionId();
        if (sessionId && this.fingerprint && this.fingerprintComponents) {
          debugLog('[TabManager] Falling back to IndexedDB, sessionId:', sessionId);
          return await this.loadFromIndexedDB(sessionId, this.fingerprint, this.fingerprintComponents);
        }
        return false;
      }

      let rawStorage: ReturnType<typeof JSON.parse>;
      try {
        rawStorage = JSON.parse(data);
      } catch {
        // JSON.parse の例外は原文 (答案・開始トークン) の断片を文言に含むので、console に渡さない (#1337)
        console.error(`[TabManager] The saved tabs are not valid JSON (${data.length} chars)`);
        return false;
      }

      // バージョン別に処理を分岐
      if (rawStorage.version === 1) {
        // V1: 従来形式（eventsあり）→ そのまま読み込み、次回保存でV2に移行
        debugLog('[TabManager] Loading V1 format (will migrate to V2 on next save)');
        return await this.whileRestoring(() => this.loadFromStorageV1(rawStorage));
      } else if (rawStorage.version === 2) {
        // V2: 軽量形式（eventsなし）→ IndexedDBからevents取得
        debugLog('[TabManager] Loading V2 format (lightweight)');
        return await this.whileRestoring(() => this.loadFromStorageV2(rawStorage));
      } else {
        console.warn(`[TabManager] Unknown storage version: ${rawStorage.version}`);
        sessionStorage.removeItem(tabsKey());
        return false;
      }
    } catch (e) {
      console.error('[TabManager] Failed to load from storage:', e);
      return false;
    }
  }

  /**
   * V1フォーマット（従来形式）からの読み込み
   * eventsがsessionStorageに含まれている。復元中 (`whileRestoring`) として呼ぶ
   * @private
   */
  private async loadFromStorageV1(rawStorage: MultiTabStorage): Promise<boolean> {
    // tabOrder が無い / 空 / 一部欠けていても、保存済みのタブを取りこぼさない (#326)
    const tabOrder = resolveRestoreOrder(rawStorage.tabOrder, Object.keys(rawStorage.tabs));

    // タブを復元（tabOrder順に処理）
    for (const id of tabOrder) {
      const serializedTab = rawStorage.tabs[id];
      if (!serializedTab) continue;

      let typingProof: TypingProof;

      // Workerをeditorパッケージから作成
      const poswWorker = createPoswWorkerFor(serializedTab.proofState?.spec ?? LEGACY_PROOF_SPEC);

      if (serializedTab.proofState) {
        typingProof = await TypingProof.fromSerializedState(
          serializedTab.proofState,
          this.restoreFingerprintHash(serializedTab.proofState),
          this.fingerprintComponents!,
          poswWorker
        );
      } else {
        typingProof = new TypingProof();
        await typingProof.initialize(this.fingerprint!, this.fingerprintComponents!, poswWorker);
      }

      // Pending Event の増減を保存 (即時) と表示の追従へつなぐ
      this.watchProofChanges(id, typingProof);

      // 既存 checkpoints を渡して signing service を attach (chain state を復元)
      const signedCheckpointService = this.attachSignedCheckpointService(id, typingProof, typingProof.checkpoints);

      // #142 / #413: content がチェーンより先行していたら replay 結果へ整合させ、元の content は保全する
      const restored = await this.restoreContent(
        { id, filename: serializedTab.filename, language: serializedTab.language },
        serializedTab.content,
        serializedTab.proofState?.events ?? []
      );
      const model = monaco.editor.createModel(restored.content, monacoLanguageOf(serializedTab.language));

      const tab: TabState = {
        id,
        filename: serializedTab.filename,
        language: serializedTab.language,
        typingProof,
        model,
        createdAt: serializedTab.createdAt,
        verificationState: serializedTab.verificationState ?? 'skipped',
        verificationDetails: serializedTab.verificationDetails,
        signedCheckpointService,
        unprovenContents: restored.unprovenContents,
      };

      this.tabs.set(id, tab);
      this.tabOrder.push(id);
    }
    this.retryAllPendingSignatures();

    // タブ切り替え履歴を復元 (V1 の控えは sessionId を持たないので、今のセッションの履歴を IndexedDB から読む。#891)
    this.tabSwitches = await this.tabSwitchesForCurrentSession(undefined, rawStorage.tabSwitches);

    // アクティブタブを復元 (復元中なので、合成スイッチを履歴に足さない)
    if (rawStorage.activeTabId && this.tabs.has(rawStorage.activeTabId)) {
      await this.switchTab(rawStorage.activeTabId);
    } else if (this.tabs.size > 0) {
      const firstTabId = Array.from(this.tabs.keys())[0]!;
      await this.switchTab(firstTabId);
    }

    debugLog('[TabManager] V1 format loaded, will migrate to V2 on next save');
    return true;
  }

  /**
   * V2フォーマット（軽量版）からの読み込み
   * eventsはIndexedDBから取得。控えに無い開いているタブも IndexedDB から足す (#1270)。復元中 (`whileRestoring`) として呼ぶ
   * @private
   */
  private async loadFromStorageV2(storage: LightweightMultiTabStorage): Promise<boolean> {
    // タブを復元（tabOrder順に処理）
    for (const id of storage.tabOrder) {
      const lightweightTab = storage.tabs[id];
      if (!lightweightTab) continue;

      // 1. IndexedDBからイベントを読み込み、飛びがあれば手前で切り詰める (#878)
      const trimmed = this.trimRestoredEvents(
        id,
        await this.sessionService.getEvents(id),
        lightweightTab.proofState.checkpoints
      );
      const events = trimmed.events;
      debugLog(`[TabManager] Tab ${id}: loaded ${events.length} events from IndexedDB`);

      // 2. 同期確認
      // currentHash は TypingProof.restoreState が events 末尾の hash から決める (#322)。
      // sessionStorage の currentHash は非同期保存の遅延で古いことがあるので、events が空の
      // ときの初期ハッシュとしてだけ渡す。
      const expectedSequence = lightweightTab.proofState.lastEventSequence;
      const actualSequence = events.length - 1;

      if (actualSequence < expectedSequence) {
        console.warn(
          `[TabManager] Event sync mismatch for tab ${id}: expected seq ${expectedSequence}, got ${actualSequence}. Using IndexedDB hash as currentHash.`
        );
        // 一部イベントが未保存の可能性があるが、IndexedDBのデータを正とする
      }

      // 3. 読み取った内容からタブを組み直す（contentはsessionStorageから）
      const tab = await this.assembleRestoredTab({
        id,
        filename: lightweightTab.filename,
        language: lightweightTab.language,
        createdAt: lightweightTab.createdAt,
        content: lightweightTab.content,
        verificationState: lightweightTab.verificationState ?? 'skipped',
        verificationDetails: lightweightTab.verificationDetails,
        savedProof: lightweightTab.proofState,
        chain: trimmed,
      });
      this.tabs.set(id, tab);
      this.tabOrder.push(id);
    }
    await this.restoreTabsMissingFromSnapshot(storage.sessionId);
    this.retryAllPendingSignatures();

    // タブ切り替え履歴を復元 (別のセッションの控えなら持ち越さない。#891)
    this.tabSwitches = await this.tabSwitchesForCurrentSession(storage.sessionId, storage.tabSwitches);

    // アクティブタブを復元 (復元中なので、合成スイッチを履歴に足さない)
    if (storage.activeTabId && this.tabs.has(storage.activeTabId)) {
      await this.switchTab(storage.activeTabId);
    } else if (this.tabs.size > 0) {
      const firstTabId = Array.from(this.tabs.keys())[0]!;
      await this.switchTab(firstTabId);
    }

    return true;
  }

  /**
   * 今のセッションの開いているタブのうち、控えに無いものを IndexedDB から戻して末尾に足す (#1270)。
   * 開き直し・作成・閉じる操作は IndexedDB の行と控えを別の時に書くので、その間にページが無くなると、行は開いている
   * (`archived` でない) のに控えに無いタブが残る。戻さないと、閉じたタブの一覧にも出ず、画面から開けない。
   * 閉じ終えたタブは `loadTabs` が外す。閉じる途中だったタブは、開いているタブとして戻る (消さない側)。
   *
   * 控えが別のセッションのものなら足さない。行を読めない・組み立てられないときは、そのタブを足さずに続ける
   * (行は残る。ほかのタブの復元を止めない)。
   */
  private async restoreTabsMissingFromSnapshot(snapshotSessionId: string): Promise<void> {
    const sessionId = this.sessionService.getCurrentSessionId();
    if (!sessionId || snapshotSessionId !== sessionId) return;

    let missing: StoredTabData[];
    try {
      const openTabs = await this.sessionService.loadTabs(sessionId);
      missing = openTabs.filter((row) => !this.tabs.has(row.id)).sort((a, b) => a.createdAt - b.createdAt);
    } catch (e) {
      console.error('[TabManager] Failed to look for open tabs missing from sessionStorage:', e);
      return;
    }

    for (const row of missing) {
      try {
        const tab = await this.restoreTabFromIndexedDB(row);
        this.tabs.set(row.id, tab);
        this.tabOrder.push(row.id);
      } catch (e) {
        console.error(`[TabManager] Failed to restore tab ${row.id}, missing from sessionStorage:`, e);
      }
    }
  }

  /**
   * sessionStorage の控えから戻すタブ切り替え履歴 (#891)。履歴はセッション単位 (IndexedDB の tabSwitches は
   * sessionId で引き、閉じて再開すると今のセッションの分だけが戻る) なので、メモリの履歴もそれに揃える:
   * 控えが今のセッションのものなら控えの履歴 (IndexedDB への追記より新しいことがある) を使い、そうでなければ
   * 今のセッションの履歴を IndexedDB から読む。そうでない控えは、最後のタブを閉じてからリロードして新しい
   * セッションになったとき (開いたタブが無いので main.ts が新しいセッションを作る) と、sessionId を持たない V1。
   * 前のセッションの履歴を持ち越すと、export の `tab-switches.json` が「リロードしたか、閉じて再開したか」で変わる。
   * IndexedDB から読めなければ空にする (`tab-switches.json` はチェーン外の監査用の情報で、復元を止めない)。
   */
  private async tabSwitchesForCurrentSession(
    snapshotSessionId: string | undefined,
    snapshotSwitches: TabSwitchEvent[] | undefined
  ): Promise<TabSwitchEvent[]> {
    const currentSessionId = this.sessionService.getCurrentSessionId();
    // セッションが無い (IndexedDB を使えていない) ときは、比べる相手も読む先も無いので控えのまま (従来どおり)
    if (!currentSessionId || snapshotSessionId === currentSessionId) return snapshotSwitches ?? [];
    try {
      return await this.sessionService.getTabSwitches(currentSessionId);
    } catch (e) {
      console.warn('[TabManager] Failed to read the tab switches of the current session:', e);
      return [];
    }
  }

  /**
   * IndexedDBからセッションを復旧
   * ブラウザタブを閉じた後の復旧に使用。復元中 (`whileRestoring`) として走る
   */
  async loadFromIndexedDB(
    sessionId: string,
    fingerprintHash?: string,
    fingerprintComponents?: FingerprintComponents
  ): Promise<boolean> {
    return this.whileRestoring(() =>
      this.restoreSessionFromIndexedDB(sessionId, fingerprintHash, fingerprintComponents)
    );
  }

  private async restoreSessionFromIndexedDB(
    sessionId: string,
    fingerprintHash?: string,
    fingerprintComponents?: FingerprintComponents
  ): Promise<boolean> {
    try {
      debugLog('[TabManager] Loading from IndexedDB, sessionId:', sessionId);

      // fingerprint が引数として渡された場合は設定
      if (fingerprintHash && fingerprintComponents) {
        this.fingerprint = fingerprintHash;
        this.fingerprintComponents = fingerprintComponents;
      }

      // fingerprint が未設定の場合はエラー
      if (!this.fingerprint || !this.fingerprintComponents) {
        console.error('[TabManager] Fingerprint not set');
        return false;
      }

      // セッションを再開
      await this.sessionService.resumeSession(sessionId);

      // タブデータを読み込み
      const storedTabs = await this.sessionService.loadTabs(sessionId);
      debugLog('[TabManager] Found tabs in IndexedDB:', storedTabs.length);

      if (storedTabs.length === 0) {
        return false;
      }

      // セッションメタデータからタブ順序を取得
      const session = await this.sessionService.getLatestSession();
      // createSession は tabOrder: [] / activeTabId: '' で初期化するので `??` では fallback が効かない (#326)。
      // 保存済みタブ行を取りこぼさない順序へ解決し、active が空なら復元順の先頭にする。
      const tabOrder = resolveRestoreOrder(
        session?.tabOrder,
        storedTabs.map((t) => t.id)
      );
      const activeTabId = session?.activeTabId || tabOrder[0];

      // タブを復元（tabOrder順に処理）
      for (const tabId of tabOrder) {
        const storedTab = storedTabs.find((t) => t.id === tabId);
        if (!storedTab) continue;

        const tab = await this.restoreTabFromIndexedDB(storedTab);

        this.tabs.set(storedTab.id, tab);
        this.tabOrder.push(storedTab.id);
      }
      this.retryAllPendingSignatures();

      // タブ切り替え履歴を復元
      this.tabSwitches = await this.sessionService.getTabSwitches(sessionId);

      // アクティブタブを復元 (復元中なので、合成スイッチを履歴に足さない)
      if (activeTabId && this.tabs.has(activeTabId)) {
        await this.switchTab(activeTabId);
      } else if (this.tabs.size > 0) {
        const firstTabId = Array.from(this.tabs.keys())[0]!;
        await this.switchTab(firstTabId);
      }

      debugLog('[TabManager] Session restored from IndexedDB, tabs:', this.tabs.size);
      return true;
    } catch (e) {
      console.error('[TabManager] Failed to load from IndexedDB:', e);
      return false;
    }
  }

  /**
   * IndexedDB の tabs 行と events から、タブの実行時状態を組み立てる (IndexedDB からの再開と、閉じたタブを
   * 開き直す経路で共通。#317)。this.tabs には入れない
   */
  private async restoreTabFromIndexedDB(storedTab: StoredTabData): Promise<TabState> {
    // イベントを読み込み、飛びがあれば手前で切り詰める (#878)
    const trimmed = this.trimRestoredEvents(
      storedTab.id,
      await this.sessionService.getEvents(storedTab.id),
      storedTab.checkpoints
    );
    debugLog(`[TabManager] Tab ${storedTab.id}: ${trimmed.events.length} events loaded`);

    return this.assembleRestoredTab({
      id: storedTab.id,
      filename: storedTab.filename,
      language: storedTab.language,
      createdAt: storedTab.createdAt,
      content: storedTab.content,
      verificationState: storedTab.verificationState,
      verificationDetails: storedTab.verificationDetails,
      savedProof: storedTab,
      chain: trimmed,
    });
  }

  /**
   * 閉じたタブの一覧 (#317。メインメニューの「閉じたタブ」)。前のセッションのものも含め、閉じた時刻の新しい順
   */
  async listArchivedTabs(): Promise<ArchivedTabSummary[]> {
    if (!this.sessionService.isInitialized()) return [];
    return this.sessionService.listArchivedTabs();
  }

  /**
   * 閉じたタブを開き直す (#317)。tabs 行と events からタブを組み立て (`restoreTabFromIndexedDB`)、
   * 今のセッションの開いているタブとして tabs 行を書き直して (`archived` を外し sessionId を今のセッションへ)、
   * アクティブにする。前のセッションのタブも開き直せる。タブは独立した proof (root・チェーン) を持つので、
   * 記録はそのまま続く。署名は proof が結びついたセッションのまま続ける (`attachSignedCheckpointService`)。
   *
   * 書き直しが失敗したら (所有権を失った・容量切れなど) 組み立てたタブを捨てて null を返す。行は閉じたタブの
   * まま残る (消えない)。exam (タブロック中)・行が無い・閉じたタブでない・既に開いているときも null。
   */
  async reopenArchivedTab(tabId: string): Promise<TabState | null> {
    if (this.examLocked) return null;
    // 既に開いている・同じタブを開き直している最中 (二度押し) なら何もしない
    if (this.tabs.has(tabId) || this.reopeningTabs.has(tabId)) return null;
    if (!this.fingerprint || !this.fingerprintComponents) return null;
    const sessionId = this.sessionService.getCurrentSessionId();
    if (!sessionId || !this.sessionService.isInitialized()) return null;

    this.reopeningTabs.add(tabId);
    try {
      const stored = await this.sessionService.getTab(tabId);
      if (!stored?.archived) return null;

      const tab = await this.restoreTabFromIndexedDB(stored);
      try {
        const proofState = tab.typingProof.serializeState();
        await this.sessionService.saveTab(
          this.buildStoredTabData(tabId, tab, sessionId, tab.model.getValue(), proofState)
        );
      } catch (e) {
        console.error('[TabManager] Failed to reopen the closed tab (it stays closed):', e);
        this.discardTab(tab);
        return null;
      }

      this.tabs.set(tabId, tab);
      this.tabOrder.push(tabId);
      // 閉じる前に残った未署名の cp を送る (#1197)。root の token は、一覧に入ったここから見つかる
      tab.signedCheckpointService?.retryPendingSignatures();
      await this.switchTab(tabId);
      this.saveToStorage();
      return tab;
    } finally {
      this.reopeningTabs.delete(tabId);
    }
  }

  /** 組み立てたが this.tabs に入れなかったタブを片付ける (Worker・モデル・署名のリスナを残さない) */
  private discardTab(tab: TabState): void {
    tab.model.dispose();
    tab.signedCheckpointService?.dispose();
    this.settleSaveWaiters((id) => id === tab.id, false);
    tab.typingProof.dispose();
  }

  /**
   * タブ数を取得
   */
  getTabCount(): number {
    return this.tabs.size;
  }
}
