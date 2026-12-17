/**
 * TypingProof - タイピング証明システム
 * コピペを禁止し、全ての操作をハッシュ鎖として記録
 *
 * このクラスは各種Managerへのファサードとして機能し、
 * 既存のPublic APIを維持しながら内部実装を委譲する
 */

import type {
  RecordEventInput,
  RecordEventResult,
  EventHashData,
  StoredEvent,
  SignatureData,
  ExportedProof,
  RecordingStatus,
  TypingStats,
  TypingStatistics,
  TypingProofHashResult,
  ProofData,
  FingerprintComponents,
  InputType,
  PoSWData,
  SerializedProofState,
  SerializedFingerprint,
  LightweightProofState,
  CheckpointData,
  HumanAttestationEventData,
  TemplateInjectionEventData,
  PendingEventData,
  ExamOpenedEventData,
  ExamSessionContext,
  SessionStartToken,
  ProofMetadata,
  ProofWriterSpec,
  TypingProofV1AnchorSource,
  TypingProofV1Context,
  ExportedProofV1,
  ExamProofBlockV1,
  CheckpointDataV1,
} from '../types.js';
import { PROOF_FORMAT_VERSION } from '../version.js';
import { buildExamProofBlock } from '../exam/examPackage.js';
import { HashChainManager } from './HashChainManager.js';
import { PoswManager } from './PoswManager.js';
import { CheckpointManager } from './CheckpointManager.js';
import type { CheckpointCreatedHook } from './CheckpointManager.js';
import type { SignedCheckpointEnvelope } from '../types.js';
import { StatisticsCalculator } from './StatisticsCalculator.js';
import { isAllowedInputType, isProhibitedInputType } from './InputTypeValidator.js';
import { evaluatePureTyping } from './structuralEdit.js';
import { waitForQueueDrain, type QueueDrainOptions, type QueueDrainResult } from './queueDrain.js';
import { sharedDebugLog } from '../utils/debug.js';
import { LEGACY_1_2_0_EVENT_TYPES, TYPING_PROOF_V1_EVENT_TYPES } from '../specs/eventTypes.js';
import {
  CONTENT_EVENT_TYPES_V1,
  EXAM_PACKAGE_SPEC_V1,
  LANGUAGE_PATTERN_V1,
  LANGUAGE_SET_EVENT_TYPE_V1,
  MAX_IDENTIFIER_LENGTH_V1,
  POSW_ITERATIONS_V1,
  SIGNATURE_ALGORITHM_V1,
  TYPING_PROOF_SPEC_V1,
  canonicalizeV1,
  computeContentHashV1,
  computeEventHashV1,
  computeFinalHashV1,
  computeFingerprintHashV1,
  computePoswSeedInputV1,
  computeRootV1,
  deriveLanguageHistoryV1,
  isPlainObjectV1,
  validateSessionTokenPayloadV1,
  validateSignedCheckpointPayloadV1,
  type FinalHashInputV1,
  type ProofModeV1,
  type RootAnchorV1,
  type SignedCheckpointPayloadV1,
  type SignedEnvelopeV1,
} from '../specs/typingProofV1/index.js';

/**
 * イベントがチェーンに確定した (events に push された) ときの通知 (#877)。
 * `event` は `events[index]` と同じもの。recordQueue が直列なので、通知の順はチェーンへの確定順と一致する。
 */
export type EventCommittedHook = (event: StoredEvent, index: number) => void;

const LEGACY_EVENT_TYPE_SET: ReadonlySet<string> = new Set(LEGACY_1_2_0_EVENT_TYPES);
const V1_EVENT_TYPE_SET: ReadonlySet<string> = new Set(TYPING_PROOF_V1_EVENT_TYPES);
const V1_CONTENT_EVENT_TYPE_SET: ReadonlySet<string> = new Set(CONTENT_EVENT_TYPES_V1);

/** `initializeV1` の引数 (#914) */
export interface InitializeV1Options {
  mode: ProofModeV1;
  /**
   * fingerprint の構成要素。fingerprintHash は書き手がここから導く (`computeFingerprintHashV1`。
   * `SHA-256(UTF-8(C(components)))`)。呼び出し側は hash を渡さない (legacy の `JSON.stringify` の hash とは別の値)
   */
  fingerprintComponents: FingerprintComponents;
  /** root の anchor の元。`mode === 'exam'` ⇔ `anchor.type === 'exam'` */
  anchor: TypingProofV1AnchorSource;
  /** 外部から提供された PoSW Worker (symlinked パッケージ対応) */
  externalWorker?: Worker;
}

/**
 * 状態に保存してある、初期化したときの fingerprint (#944)。項目が無い (旧い状態) なら null。
 * 項目があるのに形が合わなければ throw する (別の値で黙って復元しない)
 */
function savedFingerprintOf(state: SerializedProofState): SerializedFingerprint | null {
  const saved: unknown = state.fingerprint;
  if (saved === undefined || saved === null) return null;
  const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!isObject(saved) || typeof saved.hash !== 'string' || !isObject(saved.components)) {
    throw new Error('serialized fingerprint must carry a hash string and a components object');
  }
  return { hash: saved.hash, components: saved.components as unknown as FingerprintComponents };
}

/**
 * typing-proof@1 の proof に書き出す components (JSON を通した値)。fingerprintHash はこの値から求めるので、
 * 書き出した `fingerprint.components` から検証器が同じ hash を再計算できる (`undefined` の項目は書き出されない)
 */
function writtenComponentsV1(components: FingerprintComponents): FingerprintComponents {
  return JSON.parse(JSON.stringify(components)) as FingerprintComponents;
}

/**
 * typing-proof@1 のイベントの `data` を、書き出される形 (JSON を通した値) にする (#935)。
 * editor の記録元は `flightTime: undefined` のように未設定の項目を持つ data を渡す。legacy の直列化は
 * `undefined` の項目を読み飛ばすが、typing-proof@1 の正準化は `undefined` を拒否する (曖昧さを残さない)。
 * ハッシュに入れる値と、export・保存に残る値 (どちらも JSON) を同じにするため、記録の入口で `undefined` の項目を落とす。
 * `data` が無いイベント (`undefined`) はそのまま
 */
function writtenEventDataV1(data: unknown): unknown {
  return data === undefined ? undefined : JSON.parse(JSON.stringify(data));
}

/** typing-proof@1 の未署名 cp の `contentHash`: `SHA-256(UTF-8(C(data ?? null)))` (常に 64 桁の hex) */
async function checkpointContentHashV1(event: StoredEvent): Promise<string> {
  return computeContentHashV1(canonicalizeV1(event.data ?? null));
}

/** anchor の元から root の anchor (`RootAnchorV1`) を作る */
function rootAnchorOfV1(anchor: TypingProofV1AnchorSource): RootAnchorV1 {
  switch (anchor.type) {
    case 'none':
      return { type: 'none' };
    case 'session':
      return { type: 'session', serverNonce: anchor.serverNonce };
    case 'exam':
      return {
        type: 'exam',
        packageSpec: EXAM_PACKAGE_SPEC_V1,
        packageHash: anchor.packageHash,
        startToken: anchor.startToken,
        problemId: anchor.problemId,
        problemContentHash: anchor.problemContentHash,
      };
  }
}

/**
 * anchor の元のうち root に入らない項目を検査する (root に入る項目は `computeRootV1` が検査する)。
 * session は envelope の payload が session-token@1 の形で、その serverNonce が root に焼く値と同じこと。
 */
function validateAnchorSourceV1(anchor: TypingProofV1AnchorSource): void {
  if (anchor.type === 'session') {
    const token = anchor.sessionStartToken;
    if (!isPlainObjectV1(token)) throw new Error('typing-proof@1: sessionStartToken must be an envelope');
    const payload = validateSessionTokenPayloadV1(token.payload);
    if (token.algorithm !== SIGNATURE_ALGORITHM_V1 || typeof token.signature !== 'string') {
      throw new Error('typing-proof@1: sessionStartToken envelope is malformed');
    }
    if (payload.serverNonce !== anchor.serverNonce) {
      throw new Error('typing-proof@1: serverNonce does not match the session token payload');
    }
  } else if (anchor.type === 'exam') {
    const isId = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && v.length <= MAX_IDENTIFIER_LENGTH_V1;
    if (!isId(anchor.examId)) throw new Error('typing-proof@1: exam.examId is invalid');
    if (anchor.variant !== null && !isId(anchor.variant)) throw new Error('typing-proof@1: exam.variant is invalid');
  }
}

/** proof に載せる anchor の値 (session の token・exam の識別子)。none は何も載せない */
function anchorProofFieldsV1(anchor: TypingProofV1AnchorSource): Pick<ExportedProofV1, 'sessionStartToken' | 'exam'> {
  if (anchor.type === 'session') return { sessionStartToken: anchor.sessionStartToken };
  if (anchor.type === 'exam') {
    const exam: ExamProofBlockV1 = {
      packageSpec: EXAM_PACKAGE_SPEC_V1,
      examId: anchor.examId,
      problemId: anchor.problemId,
      variant: anchor.variant,
      packageHash: anchor.packageHash,
      problemContentHash: anchor.problemContentHash,
      startToken: anchor.startToken,
    };
    return { exam };
  }
  return {};
}

/** `languageSet` の形 (data は `{language}` だけ、inputType と range 系は null) を満たすか */
function isWellFormedLanguageSet(event: RecordEventInput): boolean {
  const nullish = (v: unknown): boolean => v === undefined || v === null;
  if (
    !nullish(event.inputType) ||
    !nullish(event.rangeOffset) ||
    !nullish(event.rangeLength) ||
    !nullish(event.range)
  ) {
    return false;
  }
  const data = event.data;
  if (!isPlainObjectV1(data) || Object.keys(data).length !== 1) return false;
  const language = data.language;
  return typeof language === 'string' && LANGUAGE_PATTERN_V1.test(language);
}

export class TypingProof {
  events: StoredEvent[] = [];
  fingerprint: string | null = null;
  fingerprintComponents: FingerprintComponents | null = null;
  initialHashNonce: string | null = null;
  startTime: number = performance.now();
  initialized: boolean = false;

  /**
   * 試験モード (ADR-0006) の束縛コンテキスト。`initializeExam` で確定し、
   * `exportProof` で proof の `exam` ブロックを組み立てるのに使う。casual では null。
   */
  examContext: ExamSessionContext | null = null;

  /**
   * セッション開始トークン (ADR-0017)。casual/class で session/start が成功し
   * `initializeAnchored` で root をアンカーしたときに確定する。`exportProof` で proof に焼く。
   * 未取得 (オフライン劣化 / exam / 旧経路) では null。
   */
  sessionStartToken: SessionStartToken | null = null;

  /**
   * 記録の仕様 (#914)。既定は legacy 1.2.0 で、`initializeV1` か typing-proof@1 の状態の復元でだけ
   * typing-proof@1 になる。1 つのインスタンスで仕様は混ぜない。
   */
  private writerSpec: ProofWriterSpec = 'legacy';
  /** typing-proof@1 の mode と anchor の元。legacy では null */
  private v1Context: TypingProofV1Context | null = null;

  private recordQueue: Promise<RecordEventResult> = Promise.resolve({ hash: '', index: -1, recorded: false });
  private queuedEventCount: number = 0;

  /**
   * PoSW計算が完了していないイベント
   * リロード時に sessionStorage へ保存される。ただし復元時は破棄される (restoreState)
   */
  private pendingEvents: PendingEventData[] = [];

  /**
   * Pending Eventが変更されたときに呼ばれるコールバック
   * sessionStorageへの即時保存に使用
   */
  private onPendingEventChange: ((pending: PendingEventData[]) => void) | null = null;

  /**
   * イベントがチェーンに確定したときに同期で呼ばれる通知 (#877)。
   * editor はこれを受けて IndexedDB へ確定順に append する (記録の入口によらず 1 か所で受ける)
   */
  private onEventCommitted: EventCommittedHook | null = null;

  // 内部マネージャー
  private hashChainManager: HashChainManager;
  private poswManager: PoswManager;
  private checkpointManager: CheckpointManager;
  private statisticsCalculator: StatisticsCalculator;

  constructor() {
    this.hashChainManager = new HashChainManager();
    this.poswManager = new PoswManager(this.hashChainManager);
    this.checkpointManager = new CheckpointManager(this.hashChainManager);
    this.statisticsCalculator = new StatisticsCalculator();
  }

  // currentHashへのアクセサ（後方互換性のため）
  get currentHash(): string | null {
    return this.hashChainManager.getCurrentHash();
  }

  set currentHash(value: string | null) {
    this.hashChainManager.setCurrentHash(value);
  }

  // checkpointsへのアクセサ（後方互換性のため）
  get checkpoints(): CheckpointData[] {
    return this.checkpointManager.getCheckpoints();
  }

  set checkpoints(value: CheckpointData[]) {
    this.checkpointManager.setCheckpoints(value);
  }

  /**
   * Web Workerを初期化
   * @param externalWorker - 外部から提供されたWorker（symlinkedパッケージ対応）
   */
  initWorker(externalWorker?: Worker): void {
    this.poswManager.initWorker(externalWorker);
  }

  /**
   * 初期化（非同期）
   * フィンガープリントを生成して初期ハッシュを設定
   * @param fingerprintHash - フィンガープリントハッシュ
   * @param fingerprintComponents - フィンガープリントコンポーネント
   * @param externalWorker - 外部から提供されたWorker（symlinkedパッケージ対応）
   */
  async initialize(
    fingerprintHash: string,
    fingerprintComponents: FingerprintComponents,
    externalWorker?: Worker
  ): Promise<void> {
    this.fingerprint = fingerprintHash;
    this.fingerprintComponents = fingerprintComponents;
    const initial = await this.hashChainManager.generateInitialHash(fingerprintHash);
    this.initialHashNonce = initial.nonce;
    this.hashChainManager.setCurrentHash(initial.hash);

    // Web Workerを初期化
    this.poswManager.initWorker(externalWorker);

    sharedDebugLog('[TypingProof] Initialized with fixed PoSW iterations:', this.poswManager.getPoSWIterations());

    this.initialized = true;
  }

  /**
   * 試験モード (ADR-0006) の初期化。casual の `initialize` と異なり、チェーン根を
   *   SHA-256(fingerprintHash ‖ nonce ‖ packageHash ‖ startToken)
   * で確定する。**genesis は監督コード入力の瞬間 (= T0)** なので、セッション初期化ではなく
   * 復号が成立した時点でこれを呼ぶ。以降の #0 humanAttestation / #1 examOpened はこの root に連なる。
   *
   * @param examContext 復号で確定した束縛 (examId / problemId / variant / packageHash /
   *   startToken<正準形> / problemContentHash)。`exportProof` で proof.exam を組み立てる。
   */
  async initializeExam(
    fingerprintHash: string,
    fingerprintComponents: FingerprintComponents,
    examContext: ExamSessionContext,
    externalWorker?: Worker
  ): Promise<void> {
    this.fingerprint = fingerprintHash;
    this.fingerprintComponents = fingerprintComponents;
    const initial = await this.hashChainManager.generateExamInitialHash(
      fingerprintHash,
      examContext.packageHash,
      examContext.startToken,
      // v2 (N問バンドル, ADR-0012): root に per-problem hash を焼く。v1 は undefined で従来式。
      examContext.rootBinding === 'v2' ? examContext.problemContentHash : undefined
    );
    this.initialHashNonce = initial.nonce;
    this.hashChainManager.setCurrentHash(initial.hash);
    this.examContext = examContext;

    this.poswManager.initWorker(externalWorker);

    sharedDebugLog('[TypingProof] Initialized in exam mode (root bound to packageHash + startToken)');

    this.initialized = true;
  }

  /**
   * セッション開始トークン (ADR-0017) でチェーン根をサーバアンカーして初期化する (casual/class)。
   * casual の `initialize` と異なり root を
   *   SHA-256(fingerprintHash ‖ localNonce ‖ serverNonce)
   * で確定する。serverNonce は session/start でサーバが署名トークンに焼いた値。exam の
   * `initializeExam` と同じ「**サーバトークン取得後に root 確定**」フロー。
   *
   * session/start が不達なら呼び出し側は従来の `initialize` にフォールバックする (root 未アンカー)。
   *
   * @param serverNonce session/start トークンの payload.serverNonce
   * @param sessionStartToken proof に同梱する署名済みトークン (検証器が registry で検証する)
   */
  async initializeAnchored(
    fingerprintHash: string,
    fingerprintComponents: FingerprintComponents,
    serverNonce: string,
    sessionStartToken: SessionStartToken,
    externalWorker?: Worker
  ): Promise<void> {
    this.fingerprint = fingerprintHash;
    this.fingerprintComponents = fingerprintComponents;
    const initial = await this.hashChainManager.generateAnchoredInitialHash(fingerprintHash, serverNonce);
    this.initialHashNonce = initial.nonce;
    this.hashChainManager.setCurrentHash(initial.hash);
    this.sessionStartToken = sessionStartToken;

    this.poswManager.initWorker(externalWorker);

    sharedDebugLog('[TypingProof] Initialized with server-anchored root (ADR-0017)');

    this.initialized = true;
  }

  /**
   * 新仕様 typing-proof@1 で初期化する (#914、system-spec §4.11)。legacy の `initialize` /
   * `initializeExam` / `initializeAnchored` とは別の経路で、以後の記録・export はこの仕様の式を使う。
   *
   * root = `computeRootV1({mode, fingerprintHash, nonce, anchor})`。nonce は 32 byte の乱数。
   * fingerprintHash は components を JSON に通した値 (書き出す値。`undefined` の項目は落ちる) から
   * `computeFingerprintHashV1` で導く。
   * 内容を持つイベント (`CONTENT_EVENT_TYPES_V1`) より前に `recordLanguageSet` で言語を記録すること。
   *
   * @throws 既に初期化済み (仕様を混ぜない)、mode と anchor の組が合わない、anchor の値が仕様に合わない
   */
  async initializeV1(options: InitializeV1Options): Promise<void> {
    if (this.initialized) {
      throw new Error('TypingProof is already initialized (typing-proof@1 must start from a fresh instance)');
    }
    const context: TypingProofV1Context = { mode: options.mode, anchor: options.anchor };
    validateAnchorSourceV1(context.anchor);
    const components = writtenComponentsV1(options.fingerprintComponents);
    const fingerprintHash = computeFingerprintHashV1(components);
    const nonce = this.randomHex(32);
    const root = computeRootV1({
      mode: context.mode,
      fingerprintHash,
      nonce,
      anchor: rootAnchorOfV1(context.anchor),
    });

    this.fingerprint = fingerprintHash;
    this.fingerprintComponents = components;
    this.initialHashNonce = nonce;
    this.hashChainManager.setCurrentHash(root);
    this.applySpec(TYPING_PROOF_SPEC_V1, context);

    this.poswManager.initWorker(options.externalWorker);

    sharedDebugLog(`[TypingProof] Initialized as typing-proof@1 (mode=${context.mode}, anchor=${context.anchor.type})`);

    this.initialized = true;
  }

  /** 記録の仕様 (既定は legacy 1.2.0) */
  get spec(): ProofWriterSpec {
    return this.writerSpec;
  }

  /** typing-proof@1 の mode と anchor の元。legacy では null */
  getTypingProofV1Context(): TypingProofV1Context | null {
    return this.v1Context;
  }

  /** 仕様を確定する。typing-proof@1 では未署名 cp の contentHash も仕様の式にする */
  private applySpec(spec: ProofWriterSpec, context: TypingProofV1Context | null): void {
    this.writerSpec = spec;
    this.v1Context = context;
    this.checkpointManager.setContentHasher(spec === TYPING_PROOF_SPEC_V1 ? checkpointContentHashV1 : null);
  }

  /** typing-proof@1 でなければ throw し、その文脈を返す */
  private requireV1(operation: string): TypingProofV1Context {
    if (this.writerSpec !== TYPING_PROOF_SPEC_V1 || !this.v1Context) {
      throw new Error(`${operation} is only available for typing-proof@1 (call initializeV1 first)`);
    }
    return this.v1Context;
  }

  /** legacy でなければ throw する (legacy の式で typing-proof@1 の状態を書き出さない) */
  private requireLegacy(operation: string): void {
    if (this.writerSpec !== 'legacy') {
      throw new Error(`${operation} is only available for legacy 1.2.0 proofs (this proof records typing-proof@1)`);
    }
  }

  /** n byte の乱数の小文字 hex */
  private randomHex(bytes: number): string {
    const data = new Uint8Array(bytes);
    crypto.getRandomValues(data);
    return this.hashChainManager.arrayBufferToHex(data);
  }

  /**
   * 人間認証をevent #0として記録
   * reCAPTCHA attestationをハッシュチェーンの最初のイベントとして記録し、
   * 「人間がファイルを作り始めた」ことを証明する
   * @param attestation - reCAPTCHA認証結果
   * @throws 既にイベントが存在する場合はエラー
   */
  async recordHumanAttestation(attestation: HumanAttestationEventData): Promise<RecordEventResult> {
    if (this.events.length > 0) {
      throw new Error('Human attestation must be event #0 (no events should exist yet)');
    }

    return await this.recordEvent({
      type: 'humanAttestation',
      data: attestation,
      description: `Human verified (score: ${attestation.score.toFixed(2)}, action: ${attestation.action})`,
    });
  }

  /**
   * 封印問題パッケージの開封を `examOpened` イベントとして記録する (ADR-0006)。
   * 監督コード入力で genesis を確定し #0 humanAttestation を記録した直後、**#1** として記録する。
   *
   * 権威ある束縛は root + proof.exam が担うため、event index が厳密に #1 でなくても束縛の
   * 健全性は損なわれない (本イベントはタイムライン上の可読な監査印)。ただし #0 humanAttestation の
   * 不在は根の信頼性に関わるため、その場合のみ throw する。
   */
  async recordExamOpened(data: ExamOpenedEventData): Promise<RecordEventResult> {
    if (!this.hasHumanAttestation()) {
      throw new Error('examOpened must follow #0 humanAttestation (none recorded yet)');
    }
    if (this.events.length !== 1) {
      console.warn(
        `[TypingProof] examOpened expected at #1 but recording at #${this.events.length} (binding still valid via root + proof.exam)`
      );
    }
    return await this.recordEvent({
      type: 'examOpened',
      data,
      description: `Exam opened: ${data.examId}/${data.problemId}`,
    });
  }

  /**
   * 人間認証イベントを持っているかチェック
   */
  hasHumanAttestation(): boolean {
    return this.events.length > 0 && this.events[0]?.type === 'humanAttestation';
  }

  /**
   * 人間認証イベントを取得
   */
  getHumanAttestation(): HumanAttestationEventData | null {
    if (!this.hasHumanAttestation()) return null;
    return this.events[0]?.data as HumanAttestationEventData;
  }

  /**
   * エクスポート前の人間認証を記録
   * ファイル作成時（event #0）とは別に、エクスポート直前の認証を記録する
   * @param attestation - Turnstile認証結果
   */
  async recordPreExportAttestation(attestation: HumanAttestationEventData): Promise<RecordEventResult> {
    return await this.recordEvent({
      type: 'preExportAttestation',
      data: attestation,
      description: `Pre-export verification (score: ${attestation.score.toFixed(2)}, action: ${attestation.action})`,
    });
  }

  /**
   * テンプレート注入イベントを記録
   * paste/dropとは異なり、isPureTypingには影響しない
   * @param injectionData - テンプレート注入データ
   */
  async recordTemplateInjection(injectionData: TemplateInjectionEventData): Promise<RecordEventResult> {
    return await this.recordEvent({
      type: 'templateInjection',
      data: injectionData,
      description: `Template "${injectionData.templateName}" - ${injectionData.filename} (${injectionData.contentLength} chars)`,
    });
  }

  /**
   * 言語の決定・変更を `languageSet` として記録する (typing-proof@1 だけ。#731、system-spec §4.11)。
   * 内容を持つ最初のイベントより前に 1 件以上要り、言語を変えるたびに 1 件足す。
   *
   * @throws legacy で呼んだ (legacy 1.2.0 の proof は `languageSet` を持たない)、`language` が
   *   `LANGUAGE_PATTERN_V1` に合わない
   */
  async recordLanguageSet(language: string): Promise<RecordEventResult> {
    this.requireV1('recordLanguageSet');
    if (typeof language !== 'string' || !LANGUAGE_PATTERN_V1.test(language)) {
      throw new Error(`Invalid language for languageSet: ${JSON.stringify(language)}`);
    }
    return await this.recordEvent({
      type: LANGUAGE_SET_EVENT_TYPE_V1,
      data: { language },
      description: `Language set: ${language}`,
    });
  }

  /**
   * 初期ハッシュを生成（フィンガープリント + ランダム値）
   */
  async initialHash(fingerprintHash: string): Promise<string> {
    return await this.hashChainManager.initialHash(fingerprintHash);
  }

  /**
   * ArrayBufferを16進数文字列に変換
   */
  arrayBufferToHex(buffer: ArrayBuffer | Uint8Array): string {
    return this.hashChainManager.arrayBufferToHex(buffer);
  }

  /**
   * 文字列からSHA-256ハッシュを計算
   */
  async computeHash(data: string): Promise<string> {
    return await this.hashChainManager.computeHash(data);
  }

  /**
   * Proof of Sequential Work を計算（Worker使用）
   */
  async computePoSW(previousHash: string, eventDataString: string): Promise<PoSWData> {
    return await this.poswManager.computePoSW(previousHash, eventDataString);
  }

  /**
   * PoSW反復回数を取得（固定値）
   */
  getPoSWIterations(): number {
    return this.writerSpec === TYPING_PROOF_SPEC_V1 ? POSW_ITERATIONS_V1 : this.poswManager.getPoSWIterations();
  }

  /**
   * イベントを記録してハッシュ鎖を更新（排他制御付き）
   * エラーが発生しても可能な限りチェーンを継続し、部分的な検証を可能にする
   *
   * 2段階記録方式:
   * 1. イベントをpendingEventsに追加（即時、同期的）→ コールバックでsessionStorage保存
   * 2. PoSW計算後にevents配列に追加、pendingEventsから削除
   *
   * @param event イベント入力データ
   * @param tabId タブID（Pending Event保存用、省略時は空文字）
   * @returns ハッシュと配列のインデックス
   * @throws 初期化前に呼び出された場合はエラー
   */
  async recordEvent(event: RecordEventInput, tabId: string = ''): Promise<RecordEventResult> {
    // 初期化チェック
    if (!this.initialized) {
      throw new Error('TypingProof not initialized. Call initialize() first.');
    }

    // 仕様が許さないイベントは記録しない (fail-closed。#914)
    this.assertEventAllowedBySpec(event);
    // typing-proof@1 は書き出される形の data をハッシュする (#935)。legacy の入力は変えない
    if (this.writerSpec === TYPING_PROOF_SPEC_V1 && event.data !== undefined) {
      event = { ...event, data: writtenEventDataV1(event.data) as RecordEventInput['data'] };
    }

    // キュー待ち数を増加
    this.queuedEventCount++;

    // Phase 1: Pending Eventを即座に作成・保存（同期的）
    const timestamp = performance.now() - this.startTime;
    const sequence = this.events.length + this.pendingEvents.length;
    const pendingEvent: PendingEventData = {
      input: {
        type: event.type,
        inputType: event.inputType,
        data: event.data,
        rangeOffset: event.rangeOffset,
        rangeLength: event.rangeLength,
        range: event.range,
        description: event.description,
        isMultiLine: event.isMultiLine,
        deletedLength: event.deletedLength,
        insertedText: event.insertedText,
        insertLength: event.insertLength,
        deleteDirection: event.deleteDirection,
        selectedText: event.selectedText,
      },
      timestamp,
      sequence,
      previousHash: this.currentHash,
      tabId,
      createdAt: Date.now(),
    };

    this.pendingEvents.push(pendingEvent);

    // コールバックで即時保存（sessionStorage）
    this.onPendingEventChange?.(this.pendingEvents);

    // Phase 2: PoSW計算（非同期）
    // 前のイベント記録が完了するまで待つ（排他制御）
    // エラーが発生してもチェーンを継続させる
    this.recordQueue = this.recordQueue
      .catch(() => {
        // 前のイベントでエラーが発生してもチェーンを継続
      })
      .then(async () => {
        // push 済みかどうかを catch で判定するための基準 (#284)
        const lengthBefore = this.events.length;
        try {
          const result = await this._recordEventInternal(event, pendingEvent);
          // PoSW計算完了後、pendingEventsから削除
          const idx = this.pendingEvents.indexOf(pendingEvent);
          if (idx >= 0) {
            this.pendingEvents.splice(idx, 1);
            this.onPendingEventChange?.(this.pendingEvents);
          }
          return result;
        } catch (error) {
          // エラー発生時もログを出力するがチェーンは継続
          console.error('[TypingProof] Event recording error (chain continues):', error);
          // pendingEventsから削除（エラー時も）
          const idx = this.pendingEvents.indexOf(pendingEvent);
          if (idx >= 0) {
            this.pendingEvents.splice(idx, 1);
            this.onPendingEventChange?.(this.pendingEvents);
          }
          // events.push の後段 (チェックポイント作成など) で throw した場合、
          // イベントはチェーンに載っている。載ったかは events の長さで判定する (#284)
          const stored = this.events[lengthBefore];
          if (stored) {
            return { hash: stored.hash, index: lengthBefore, recorded: true };
          }
          // チェーンに載らず捨てられた。直前イベントの index を返すと呼び出し側が
          // 別イベントを今回のイベントとして UI / IndexedDB に二重投入するため -1 を返す
          return { hash: this.currentHash ?? '', index: -1, recorded: false };
        } finally {
          // 処理完了後にキュー待ち数を減少
          this.queuedEventCount--;
        }
      });
    return this.recordQueue;
  }

  /**
   * 記録の仕様がこのイベントを許すか (#914)。許さなければ throw する (recordEvent は reject する)。
   *
   * - legacy 1.2.0: 型が `LEGACY_1_2_0_EVENT_TYPES` にあること (`languageSet` は持たない)
   * - typing-proof@1: 型が `TYPING_PROOF_V1_EVENT_TYPES` にあること、`languageSet` の形が正しいこと、
   *   内容を持つイベントより前に `languageSet` が記録済みか記録待ちであること
   */
  private assertEventAllowedBySpec(event: RecordEventInput): void {
    if (this.writerSpec !== TYPING_PROOF_SPEC_V1) {
      if (!LEGACY_EVENT_TYPE_SET.has(event.type)) {
        throw new Error(`Event type ${String(event.type)} is not part of legacy 1.2.0 proofs`);
      }
      return;
    }
    if (!V1_EVENT_TYPE_SET.has(event.type)) {
      throw new Error(`Event type ${String(event.type)} is not part of typing-proof@1`);
    }
    if (event.type === LANGUAGE_SET_EVENT_TYPE_V1) {
      if (!isWellFormedLanguageSet(event))
        throw new Error('languageSet must carry only {language} (see recordLanguageSet)');
      return;
    }
    if (
      V1_CONTENT_EVENT_TYPE_SET.has(event.type) &&
      !this.hasCommittedLanguageSet() &&
      !this.pendingEvents.some((pending) => pending.input.type === LANGUAGE_SET_EVENT_TYPE_V1)
    ) {
      throw new Error(`typing-proof@1 requires a languageSet before the first ${event.type} (call recordLanguageSet)`);
    }
  }

  /** チェーンに載った `languageSet` があるか */
  private hasCommittedLanguageSet(): boolean {
    return this.events.some((stored) => stored.type === LANGUAGE_SET_EVENT_TYPE_V1);
  }

  /**
   * typing-proof@1 の event の PoSW と hash (system-spec §4.11)。PoSW の nonce と種の正準文字列は
   * 主スレッドで作り、反復だけを Worker (落ちていればメインスレッド) に任せる。
   *
   * 記録待ちだった `languageSet` が捨てられた場合に備え、内容を持つイベントはチェーンに `languageSet` が
   * 載っていなければここでも拒否する (直列化された記録の中なので、前のイベントは確定している)。
   */
  private async computeEventV1(fields: Omit<EventHashData, 'posw'>): Promise<{ posw: PoSWData; hash: string }> {
    if (V1_CONTENT_EVENT_TYPE_SET.has(fields.type) && !this.hasCommittedLanguageSet()) {
      throw new Error(`typing-proof@1 requires a languageSet before the first ${fields.type}`);
    }
    const nonce = this.randomHex(16);
    const seedInput = computePoswSeedInputV1({ ...fields }, nonce);
    const posw = await this.poswManager.computePoSWV1(seedInput, nonce);
    const hash = computeEventHashV1({ ...fields, posw });
    return { posw, hash };
  }

  /**
   * イベントを記録する内部実装
   * @private
   */
  private async _recordEventInternal(
    event: RecordEventInput,
    pendingEvent: PendingEventData
  ): Promise<RecordEventResult> {
    // 1. シーケンス番号の検証・修正
    const sequenceResult = this.hashChainManager.validateSequence(pendingEvent.sequence, this.events.length);
    const sequence = sequenceResult.sequence;
    if (sequenceResult.wasCorrected) {
      pendingEvent.sequence = sequence;
    }

    // 2. タイムスタンプの単調増加保証
    const lastTimestamp = this.events[this.events.length - 1]?.timestamp ?? -Infinity;
    const timestampResult = this.hashChainManager.ensureMonotonicTimestamp(pendingEvent.timestamp, lastTimestamp);
    const timestamp = timestampResult.timestamp;
    if (timestampResult.wasAdjusted) {
      pendingEvent.timestamp = timestamp;
    }

    // 3. previousHashの整合性検証
    const previousHash = this.hashChainManager.validatePreviousHash(pendingEvent.previousHash, this.currentHash);
    if (pendingEvent.previousHash !== previousHash) {
      pendingEvent.previousHash = previousHash;
    }

    // 4. イベントデータの構築（PoSW計算前）
    const eventDataWithoutPoSW = {
      sequence,
      timestamp,
      type: event.type,
      inputType: event.inputType ?? null,
      data: event.data ?? null,
      rangeOffset: event.rangeOffset ?? null,
      rangeLength: event.rangeLength ?? null,
      range: event.range ?? null,
      previousHash,
    };

    let eventData: EventHashData;
    let newHash: string;
    if (this.writerSpec === TYPING_PROOF_SPEC_V1) {
      // 5-6. typing-proof@1 の PoSW とハッシュ (#914)
      const computed = await this.computeEventV1(eventDataWithoutPoSW);
      eventData = { ...eventDataWithoutPoSW, posw: computed.posw };
      newHash = computed.hash;
    } else {
      // 5. PoSW計算
      const eventDataString = this.hashChainManager.deterministicStringify(eventDataWithoutPoSW);
      const posw = await this.poswManager.computePoSW(this.currentHash ?? '', eventDataString);

      // 6. ハッシュ計算
      eventData = { ...eventDataWithoutPoSW, posw };
      const eventString = this.hashChainManager.deterministicStringify(eventData);
      newHash = await this.hashChainManager.computeHash(this.currentHash + eventString);
    }
    const posw = eventData.posw;
    this.hashChainManager.setCurrentHash(newHash);

    // 7. デバッグログ（最初の10イベントのみ）
    if (this.events.length < 10) {
      sharedDebugLog(`[Record] Event ${this.events.length}:`, {
        type: event.type,
        sequence,
        timestamp: timestamp.toFixed(2),
        poswIterations: posw.iterations,
        poswTimeMs: posw.computeTimeMs.toFixed(2),
        hash: newHash,
      });
    }

    // 8. イベントの保存
    const eventIndex = this.events.length;
    const storedEvent: StoredEvent = {
      ...eventData,
      hash: newHash,
      description: event.description ?? null,
      isMultiLine: event.isMultiLine ?? null,
      deletedLength: event.deletedLength ?? null,
      insertedText: event.insertedText ?? null,
      insertLength: event.insertLength ?? null,
      deleteDirection: event.deleteDirection ?? null,
      selectedText: event.selectedText ?? null,
    };
    this.events.push(storedEvent);

    // 確定の通知 (#877)。push と同じ同期区間で、checkpoint の作成より前に呼ぶ。
    // 受け手の失敗でチェーンの記録を壊さない (イベントは既に載っている)
    this.notifyEventCommitted(storedEvent, eventIndex);

    // 9. チェックポイントの自動作成
    if (this.checkpointManager.shouldCreateCheckpoint(eventIndex)) {
      await this.checkpointManager.createCheckpoint(eventIndex, this.events);
    }

    return { hash: newHash, index: eventIndex, recorded: true };
  }

  /**
   * 入力タイプが許可されているかチェック
   */
  isAllowedInputType(inputType: InputType): boolean {
    return isAllowedInputType(inputType);
  }

  /**
   * 禁止される操作かチェック
   */
  isProhibitedInputType(inputType: InputType): boolean {
    return isProhibitedInputType(inputType);
  }

  /**
   * 最終署名を生成
   * @param events - 対象イベント (省略時は現時点の this.events)。#143: exportProof は
   *   スナップショットを渡し、署名とメタデータと checkpoint が同じ配列を見るようにする
   * @param finalHash - events 末尾のハッシュ (省略時は this.currentHash)
   */
  async generateSignature(
    events: readonly StoredEvent[] = this.events,
    finalHash: string | null = this.currentHash
  ): Promise<SignatureData> {
    const finalData = {
      totalEvents: events.length,
      finalHash,
      startTime: this.startTime,
      endTime: performance.now(),
    };

    const signatureData = JSON.stringify(finalData);
    const signature = await this.hashChainManager.computeHash(signatureData);

    // エクスポート用にメタデータのnullフィールドを省略
    const compactEvents = events.map((event) => this.compactEventForExport(event));

    return {
      ...finalData,
      signature,
      events: compactEvents,
    };
  }

  /**
   * エクスポート用にイベントを最適化
   * ハッシュ計算に使用されないメタデータフィールドのみnullを省略
   * @private
   */
  private compactEventForExport(event: StoredEvent): StoredEvent {
    // メタデータフィールド（ハッシュ計算に使用されない）のnullを省略
    const compact: Partial<StoredEvent> = {
      // ハッシュ計算フィールド（必須）
      sequence: event.sequence,
      timestamp: event.timestamp,
      type: event.type,
      inputType: event.inputType,
      data: event.data,
      rangeOffset: event.rangeOffset,
      rangeLength: event.rangeLength,
      range: event.range,
      previousHash: event.previousHash,
      posw: event.posw,
      hash: event.hash,
    };

    // メタデータフィールド（nullでなければ追加）
    if (event.description !== null) compact.description = event.description;
    if (event.isMultiLine !== null) compact.isMultiLine = event.isMultiLine;
    if (event.deletedLength !== null) compact.deletedLength = event.deletedLength;
    if (event.insertedText !== null) compact.insertedText = event.insertedText;
    if (event.insertLength !== null) compact.insertLength = event.insertLength;
    if (event.deleteDirection !== null) compact.deleteDirection = event.deleteDirection;
    if (event.selectedText !== null) compact.selectedText = event.selectedText;

    return compact as StoredEvent;
  }

  /**
   * 証明データをエクスポート
   * @param finalContent - 最終的なコード
   *
   * #143: export は原子的でない — export 中も broadcast (スクショ/visibility 等) の記録で
   * `this.events` が伸びうる。署名・メタデータ・checkpoint が別々の時点の配列を見ると、
   * 「totalEvents が同梱 events と食い違う」「同梱 events に無い eventIndex を指す checkpoint」
   * を持つ proof ができ、verifier (verifyProofMetadata / verifyCheckpoints) で丸ごと invalid
   * になる。冒頭で 1 度だけスナップショットし、以降すべて同じ配列に対して計算する。
   * スナップショット後に記録されたイベントはこの export に含まれない (チェーンには残る)。
   *
   * #225: このスナップショット一貫性が守るのは署名 / メタデータ / checkpoint までで、
   * **`finalContent` との整合は守らない**。スナップショットに載っていない打鍵を含む content
   * を渡すと content replay (検証 Layer 4) が最終内容と一致せず proof 全体が invalid になる。
   * 呼び出し側は `waitForQueueDrain` で排出を確認してから content を確定すること。
   */
  async exportProof(finalContent: string): Promise<ExportedProof> {
    // typing-proof@1 の記録は generateTypingProofHash が拒否する (legacy の形で書き出さない。exportProofV1 を使う。#914)
    const events = this.events.slice();
    const lastEventIndex = events.length - 1;
    const finalHash = lastEventIndex >= 0 ? events[lastEventIndex]!.hash : this.currentHash;

    const signature = await this.generateSignature(events, finalHash);

    // タイピング証明ハッシュを生成 (メタデータ再カウントも同じスナップショットから)
    const typingProof = await this.generateTypingProofHash(finalContent, events, finalHash);

    const checkpoints = await this.finalizeCheckpointsForExport(events, lastEventIndex);

    const exported: ExportedProof = {
      version: PROOF_FORMAT_VERSION,
      typingProofHash: typingProof.typingProofHash,
      typingProofData: typingProof.proofData,
      proof: signature,
      fingerprint: {
        hash: this.fingerprint!,
        components: this.fingerprintComponents!,
      },
      metadata: {
        userAgent: navigator.userAgent,
        timestamp: new Date().toISOString(),
        isPureTyping: typingProof.compact.isPureTyping,
      },
      checkpoints,
    };

    // 試験モード (ADR-0006): 束縛ブロックを焼き込む。grader はこのブロック + 公開 package
    // だけで self-contained に検証できる (startToken も同梱)。
    if (this.examContext) {
      exported.exam = buildExamProofBlock(this.examContext);
    }

    // セッション開始トークン (ADR-0017): casual/class で session/start が成功していれば焼き込む。
    // 検証器は registry でトークンを検証し serverNonce 込みで root を再計算する。
    // exam は独自の root 束縛 (T0) を持つため rootAnchored は付けない (概念が異なる)。
    if (this.sessionStartToken) {
      exported.sessionStartToken = this.sessionStartToken;
      exported.rootAnchored = true;
    } else if (!this.examContext) {
      // casual/class でトークン未取得 (オフライン劣化) = root 未アンカーを明示する。
      exported.rootAnchored = false;
    }

    return exported;
  }

  /**
   * export のスナップショットに対する checkpoint を確定する (legacy と typing-proof@1 で共通)。
   * 重複を除いて最終イベントに cp を作り (まだ無ければ)、スナップショット外を指す cp は同梱しない。
   */
  private async finalizeCheckpointsForExport(events: StoredEvent[], lastEventIndex: number): Promise<CheckpointData[]> {
    // チェックポイントをクリーンアップして最終チェックポイントを作成
    if (lastEventIndex >= 0) {
      // 正規のチェックポイント以外を削除
      this.checkpointManager.cleanupForExport();

      // スナップショット最終イベントにチェックポイントを作成（まだ存在しない場合）
      const hasFinalCheckpoint = this.checkpointManager.getCheckpoints().some((cp) => cp.eventIndex === lastEventIndex);
      if (!hasFinalCheckpoint) {
        await this.checkpointManager.createCheckpoint(lastEventIndex, events);
      }
    }

    // スナップショット外 (export 開始後に伸びた分) を指す checkpoint は同梱しない
    return this.checkpointManager.getCheckpoints().filter((cp) => cp.eventIndex <= lastEventIndex);
  }

  /**
   * typing-proof@1 の proof を書き出す (#914、system-spec §4.11)。`filename` は呼び出し側が足す。
   *
   * legacy の `exportProof` と同じくスナップショット一貫 (#143) で、`finalContent` との整合は
   * 呼び出し側が `waitForQueueDrain` で守る (#225)。`typingProofData` は `FinalHashInputV1` そのもので、
   * `typingProofHash = computeFinalHashV1(typingProofData)`。`language` は言語の履歴の最後。
   * root は書かない (検証器が `mode`・`typingProofData`・`exam` / `sessionStartToken` から再計算する)。
   *
   * @throws legacy で呼んだ、言語の履歴が規則に合わない・空 (`recordLanguageSet` を呼んでいない)
   */
  async exportProofV1(finalContent: string): Promise<ExportedProofV1> {
    const context = this.requireV1('exportProofV1');
    const events = this.events.slice();
    const lastEventIndex = events.length - 1;
    const finalHash = lastEventIndex >= 0 ? events[lastEventIndex]!.hash : this.currentHash;
    const initialEventChainHash = events[0]?.previousHash ?? finalHash;
    if (
      finalHash === null ||
      initialEventChainHash === null ||
      this.fingerprint === null ||
      this.fingerprintComponents === null ||
      this.initialHashNonce === null
    ) {
      throw new Error('typing-proof@1 proof cannot be exported before initialization');
    }

    const history = deriveLanguageHistoryV1(events);
    if (!history.ok) {
      throw new Error(`typing-proof@1 language history is invalid: ${history.code} at event #${history.sequence}`);
    }
    const lastLanguage = history.history[history.history.length - 1];
    if (!lastLanguage) {
      throw new Error('typing-proof@1 proof needs at least one languageSet event (call recordLanguageSet)');
    }

    const typingProofData: FinalHashInputV1 = {
      initialEventChainHash,
      finalEventChainHash: finalHash,
      finalContentHash: computeContentHashV1(finalContent),
      fingerprintHash: this.fingerprint,
      nonce: this.initialHashNonce,
      metadata: this.buildProofMetadata(events),
    };
    const typingProofHash = computeFinalHashV1(typingProofData);

    const checkpoints = (await this.finalizeCheckpointsForExport(events, lastEventIndex)) as CheckpointDataV1[];

    return {
      kind: 'typing-proof',
      specVersion: 1,
      mode: context.mode,
      language: lastLanguage.language,
      typingProofHash,
      typingProofData,
      proof: {
        totalEvents: events.length,
        finalHash,
        startTime: this.startTime,
        endTime: performance.now(),
        events: events.map((event) => this.compactEventForExport(event)),
      },
      fingerprint: {
        hash: this.fingerprint,
        components: this.fingerprintComponents,
      },
      metadata: {
        userAgent: navigator.userAgent,
        timestamp: new Date().toISOString(),
        isPureTyping: evaluatePureTyping(events).isPureTyping,
      },
      checkpoints,
      ...anchorProofFieldsV1(context.anchor),
      content: finalContent,
    };
  }

  /**
   * 記録キュー (pendingEvents / PoSW 計算待ち) が空になるまで待つ (#143, #225)。
   *
   * exportProof はスナップショット一貫だが、直前の打鍵がまだキューにあると
   * 「content (エディタ buffer) には載っているのにチェーンに無い」export になり、
   * content replay (検証 Layer 4) が最終内容と一致せず **proof 全体が invalid** になる。
   * スナップショット一貫性が守るのは署名 / メタデータ / checkpoint の整合だけで、
   * content との整合は守らない。exporter は**タブ毎に**これを待ってから model 内容を
   * 確定して exportProof を呼び、**排出できなかったときは export を中止すること**
   * (アクティブタブだけ待つのでは不足)。
   *
   * 待ち方は進捗ベース (#225): PoSW は Worker 障害時もメインスレッドで必ず完了するため、
   * 排出が終わらない主因は「キューが長い」であって恒久停止ではない。固定 5 秒で諦めず、
   * 残件が減り続けている限り待ち、停滞したときだけ諦める (上限は `maxWaitMs`)。
   *
   * @returns 排出できたか (`drained`) と打ち切り理由・残件数。`drained === false` のとき
   *   content と chain は食い違いうるので、その content で proof を作ってはいけない。
   */
  async waitForQueueDrain(options: QueueDrainOptions = {}): Promise<QueueDrainResult> {
    return waitForQueueDrain(
      () => ({
        remaining: Math.max(this.pendingEvents.length, this.queuedEventCount),
        committed: this.events.length,
      }),
      options
    );
  }

  /**
   * 破棄する (#342)。PoSW Web Worker を終了する。タブを閉じるときに呼ぶ。
   *
   * 呼ぶ前に `waitForQueueDrain` で計算中のイベントの確定を待つこと。計算中に呼んだ場合、
   * Worker に出していた要求はその場でメインスレッドの計算に回り、イベントはチェーンに載る (#735)。
   * 破棄後に `recordEvent` を呼んでもメインスレッドの計算にフォールバックして完走するが、
   * Worker は戻らない (使い終えたインスタンスを作り直さずに使い回さないこと)。
   * 冪等 (二度呼んでも安全)。
   */
  dispose(): void {
    this.poswManager.dispose();
  }

  /**
   * 統計情報を取得 (種別の集計のため events を全件読む。打鍵のたびに読む表示には `getRecordingStatus` を使う)
   */
  getStats(): TypingStats {
    return this.statisticsCalculator.getStats(this.events, this.startTime, this.currentHash, this.queuedEventCount);
  }

  /**
   * 記録の状態 (件数・現在のハッシュ・PoSW 待ちの件数) を取得する (#1080)。
   *
   * ステータスバーが打鍵のたびに読むので、events を走査・複製せず定数時間で返す。値は同じ時点の
   * `getStats()` の同名のフィールドと一致する。待ち数は `pendingEvents.length` で代用しない: 確定の後、
   * pendingEvents からの削除 (と `onPendingEventChange` の通知) は `queuedEventCount` の減算より先に起きるので、
   * その間に読むと `getStats()` とずれる。
   */
  getRecordingStatus(): RecordingStatus {
    return {
      totalEvents: this.events.length,
      currentHash: this.currentHash,
      pendingCount: this.queuedEventCount,
    };
  }

  /**
   * 全てのイベントをクリアして初期状態に戻す
   */
  async reset(): Promise<void> {
    this.events = [];
    this.checkpointManager.clearCheckpoints();
    if (this.writerSpec === TYPING_PROOF_SPEC_V1 && this.v1Context && this.fingerprint) {
      // typing-proof@1: 同じ仕様・同じ mode・同じ anchor で root を作り直す (nonce だけ新しくする。#914)
      const nonce = this.randomHex(32);
      const root = computeRootV1({
        mode: this.v1Context.mode,
        fingerprintHash: this.fingerprint,
        nonce,
        anchor: rootAnchorOfV1(this.v1Context.anchor),
      });
      this.initialHashNonce = nonce;
      this.hashChainManager.setCurrentHash(root);
    } else if (this.fingerprint) {
      const initial = await this.hashChainManager.generateInitialHash(this.fingerprint);
      this.initialHashNonce = initial.nonce;
      this.hashChainManager.setCurrentHash(initial.hash);
    } else {
      this.initialHashNonce = null;
      this.hashChainManager.setCurrentHash(null);
    }
    this.startTime = performance.now();
  }

  /**
   * コンテンツスナップショットを記録
   * @param editorContent - エディタの全コンテンツ
   */
  async recordContentSnapshot(editorContent: string): Promise<RecordEventResult> {
    return await this.recordEvent({
      type: 'contentSnapshot',
      data: editorContent,
      description: `スナップショット（イベント${this.events.length}）`,
      isSnapshot: true,
    });
  }

  /**
   * タイピング統計を取得
   */
  getTypingStatistics(): TypingStatistics {
    return this.statisticsCalculator.getTypingStatistics(this.events, this.startTime);
  }

  /**
   * タイピング証明ハッシュを生成
   * @param finalContent - 最終的なコード
   */
  async generateTypingProofHash(
    finalContent: string,
    events: readonly StoredEvent[] = this.events,
    finalHash: string | null = this.currentHash
  ): Promise<TypingProofHashResult> {
    // legacy の式 (素の JSON.stringify) で typing-proof@1 の記録を hash しない (#914)
    this.requireLegacy('generateTypingProofHash');
    const finalContentHash = await this.hashChainManager.computeHash(finalContent);
    const stats = this.statisticsCalculator.getTypingStatistics(events as StoredEvent[], this.startTime);

    const proofData: ProofData = {
      finalContentHash,
      initialHashNonce: this.initialHashNonce ?? undefined,
      initialEventChainHash: events[0]?.previousHash ?? finalHash,
      finalEventChainHash: finalHash!,
      deviceId: this.fingerprint!,
      metadata: this.buildProofMetadata(events),
    };

    const proofString = JSON.stringify(proofData);
    const typingProofHash = await this.hashChainManager.computeHash(proofString);

    // isPureTyping (advisory): 判定は structuralEdit の単一定義に委譲する (#235)。採点側の
    // 再計算 (`verifyProofMetadata`) と同じ関数なので、proof に焼かれる自己申告と検証器の
    // 結論が食い違わない。以前はここだけ `bulkInsertEvents === 0` という benign 除外なしの
    // 式で、括弧自動閉じ (Monaco 既定 on) の `(` 1 つで false に落ちていた。
    const isPureTyping = evaluatePureTyping(events).isPureTyping;

    return {
      typingProofHash,
      proofData,
      compact: {
        hash: typingProofHash,
        content: finalContent,
        isPureTyping,
        deviceId: this.fingerprint!,
        totalEvents: stats.totalEvents,
      },
    };
  }

  /**
   * 最終 hash に入れるメタデータ (legacy と typing-proof@1 で同じ 9 項目・同じキー順)。
   * #143: exportProof はスナップショットを渡す。this.events を直接見ると export 中の
   * 追記でメタデータの再カウントが同梱 events と食い違い、verifyProofMetadata で fail する。
   */
  private buildProofMetadata(events: readonly StoredEvent[]): ProofMetadata & { bulkInsertEvents: number } {
    const stats = this.statisticsCalculator.getTypingStatistics(events as StoredEvent[], this.startTime);
    return {
      totalEvents: stats.totalEvents,
      pasteEvents: stats.pasteEvents,
      internalPasteEvents: stats.internalPasteEvents,
      dropEvents: stats.dropEvents,
      insertEvents: stats.insertEvents,
      deleteEvents: stats.deleteEvents,
      bulkInsertEvents: stats.bulkInsertEvents,
      totalTypingTime: stats.duration,
      averageTypingSpeed: stats.averageWPM,
    };
  }

  /** 状態の保存に載せる仕様の印。typing-proof@1 のときだけ書く (legacy の状態の形は変えない) */
  private serializeSpecFields(): Pick<SerializedProofState, 'spec' | 'typingProofV1'> {
    if (this.writerSpec !== TYPING_PROOF_SPEC_V1) return {};
    return { spec: this.writerSpec, typingProofV1: this.v1Context };
  }

  /**
   * 状態の保存に載せる、初期化したときの fingerprint (#944)。legacy でも typing-proof@1 でも書く。
   * root はこの hash に束縛されるので、復元 (`fromSerializedState`) は復元時の fingerprint ではなくこれを使う
   */
  private serializeFingerprintField(): Pick<SerializedProofState, 'fingerprint'> {
    if (this.fingerprint === null || this.fingerprintComponents === null) return {};
    return { fingerprint: { hash: this.fingerprint, components: this.fingerprintComponents } };
  }

  /**
   * 状態をシリアライズ（localStorage保存用）
   */
  serializeState(): SerializedProofState {
    return {
      events: this.events,
      currentHash: this.currentHash,
      initialHashNonce: this.initialHashNonce,
      startTime: this.startTime,
      pendingEvents: [...this.pendingEvents],
      checkpoints: [...this.checkpointManager.getCheckpoints()],
      examContext: this.examContext,
      sessionStartToken: this.sessionStartToken,
      ...this.serializeFingerprintField(),
      ...this.serializeSpecFields(),
    };
  }

  /**
   * 軽量状態をシリアライズ（sessionStorage用、eventsなし）
   * V2フォーマット用：イベントはIndexedDBに保存されるため、
   * sessionStorageにはメタデータのみ保存する
   */
  serializeLightweightState(): LightweightProofState {
    return {
      lastEventSequence: this.events.length - 1,
      currentHash: this.currentHash,
      initialHashNonce: this.initialHashNonce,
      startTime: this.startTime,
      // pendingEventsは復元時に使用しないため保存しない
      checkpoints: [...this.checkpointManager.getCheckpoints()],
      examContext: this.examContext,
      sessionStartToken: this.sessionStartToken,
      ...this.serializeFingerprintField(),
      ...this.serializeSpecFields(),
    };
  }

  /**
   * シリアライズされた状態から復元
   * @param state - シリアライズされた状態
   */
  restoreState(state: SerializedProofState): void {
    // 仕様の違う状態を混ぜない (#914)。検査が通ってから状態を書き換える
    const stateSpec = state.spec ?? 'legacy';
    this.assertRestorableState(state, stateSpec);

    this.events = state.events;
    // チェーンの続きは events 末尾の hash を正とする (#322)。state.currentHash は tabs レコード
    // 由来で、定期保存と append の競合で古い値に戻りうる。events が空のときだけ (初期ハッシュを
    // 保持している) 渡された値を使う。
    const lastEventForHash = state.events[state.events.length - 1];
    if (lastEventForHash && lastEventForHash.hash !== state.currentHash) {
      console.warn(
        `[TypingProof] restoreState: currentHash (${state.currentHash}) differs from the last event hash; using the last event hash (seq ${lastEventForHash.sequence})`
      );
    }
    this.hashChainManager.setCurrentHash(lastEventForHash?.hash ?? state.currentHash);
    this.initialHashNonce = state.initialHashNonce ?? null;
    this.examContext = state.examContext ?? null;
    this.sessionStartToken = state.sessionStartToken ?? null;

    // タイムスタンプの単調増加を保証するためにstartTimeを調整
    // 最後のイベントのタイムスタンプを取得し、次のイベントがそれより大きくなるようにする
    const lastEvent = this.events[this.events.length - 1];
    if (lastEvent) {
      // 現在の performance.now() から、最後のイベントのタイムスタンプ + マージンを引いた値を startTime とする
      // これにより、次のイベントのタイムスタンプは lastTimestamp + マージン 以上になる
      const lastTimestamp = lastEvent.timestamp;
      const margin = 10; // 10ms のマージンを追加
      this.startTime = performance.now() - (lastTimestamp + margin);
      sharedDebugLog(
        `[TypingProof] Adjusted startTime for session resume: lastTimestamp=${lastTimestamp.toFixed(2)}, newStartTime=${this.startTime.toFixed(2)}`
      );
    } else {
      this.startTime = state.startTime;
    }

    // Pending Eventsは復元しない（リロードで失われる）。PoSW計算中だったイベントは
    // チェーンに載らず、復元側が content を replay に整合させる (#142)。
    // export 時の content と chain の整合は waitForQueueDrain + 未排出時の中止 (#225) で担保する。
    this.pendingEvents = [];

    // チェックポイントを復元（サンプリング検証用）
    if (state.checkpoints && state.checkpoints.length > 0) {
      this.checkpointManager.setCheckpoints([...state.checkpoints]);
    }

    this.applySpec(stateSpec, stateSpec === TYPING_PROOF_SPEC_V1 ? (state.typingProofV1 ?? null) : null);
  }

  /**
   * 復元してよい状態か (#914)。仕様の違う状態を混ぜない:
   * - 既に初期化済み・記録ありのインスタンスに、別の仕様の状態を復元しない
   * - typing-proof@1 の状態は mode と anchor の元を持ち、legacy の束縛 (examContext / sessionStartToken) を
   *   持たず、events はどれも typing-proof@1 の型と反復数、署名 cp は signed-checkpoint@1
   * - legacy の状態は typing-proof@1 の文脈も `languageSet` も持たない
   */
  private assertRestorableState(state: SerializedProofState, stateSpec: ProofWriterSpec): void {
    if (stateSpec !== 'legacy' && stateSpec !== TYPING_PROOF_SPEC_V1) {
      throw new Error(`Unknown proof spec in serialized state: ${String(stateSpec)}`);
    }
    if ((this.initialized || this.events.length > 0) && this.writerSpec !== stateSpec) {
      throw new Error(`Cannot restore a ${stateSpec} state into a ${this.writerSpec} TypingProof`);
    }
    if (stateSpec === 'legacy') {
      if (state.typingProofV1) throw new Error('legacy state must not carry a typing-proof@1 context');
      if (state.events.some((event) => !LEGACY_EVENT_TYPE_SET.has(event.type))) {
        throw new Error('legacy state contains an event type outside legacy 1.2.0');
      }
      return;
    }
    const context = state.typingProofV1;
    if (!context || !isPlainObjectV1(context) || !isPlainObjectV1(context.anchor)) {
      throw new Error('typing-proof@1 state must carry its mode and anchor');
    }
    if (state.examContext || state.sessionStartToken) {
      throw new Error('typing-proof@1 state must not carry legacy exam / session bindings');
    }
    for (const event of state.events) {
      if (!V1_EVENT_TYPE_SET.has(event.type) || event.posw?.iterations !== POSW_ITERATIONS_V1) {
        throw new Error(`typing-proof@1 state contains a non typing-proof@1 event at #${event.sequence}`);
      }
    }
    for (const checkpoint of state.checkpoints ?? []) {
      if (checkpoint.signature !== undefined)
        this.assertSignedCheckpointV1(checkpoint.eventIndex, checkpoint.signature);
    }
  }

  /** signed-checkpoint@1 の envelope の形 (payload の検査・方式・eventIndex の一致) */
  private assertSignedCheckpointV1(eventIndex: number, envelope: unknown): void {
    if (!isPlainObjectV1(envelope)) throw new Error('signed-checkpoint@1 envelope must be an object');
    const payload: SignedCheckpointPayloadV1 = validateSignedCheckpointPayloadV1(envelope.payload);
    if (envelope.algorithm !== SIGNATURE_ALGORITHM_V1 || typeof envelope.signature !== 'string') {
      throw new Error('signed-checkpoint@1 envelope is malformed');
    }
    if (payload.eventIndex !== eventIndex) {
      throw new Error(`signed-checkpoint@1 eventIndex ${payload.eventIndex} does not match checkpoint ${eventIndex}`);
    }
  }

  /**
   * Pending Eventsを取得
   */
  getPendingEvents(): PendingEventData[] {
    return [...this.pendingEvents];
  }

  /**
   * Pending Event変更コールバックを設定
   */
  setOnPendingEventChange(callback: ((pending: PendingEventData[]) => void) | null): void {
    this.onPendingEventChange = callback;
  }

  /**
   * イベントがチェーンに確定したときの通知を設定する (#877)。null で外す。
   * 通知は `events` への push の直後に同期で、確定順に 1 件ずつ来る (hook の中で `events[index]` が読める)。
   * 復元 (`restoreState` / `fromSerializedState`) と `reset` では呼ばない (確定ではない)。
   * hook が throw しても記録は続く (ログに出して握る)。
   */
  setOnEventCommitted(hook: EventCommittedHook | null): void {
    this.onEventCommitted = hook;
  }

  private notifyEventCommitted(event: StoredEvent, index: number): void {
    const hook = this.onEventCommitted;
    if (!hook) return;
    try {
      hook(event, index);
    } catch (error) {
      console.error('[TypingProof] onEventCommitted hook failed (chain continues):', error);
    }
  }

  /**
   * 新規 checkpoint 作成時のフックを設定。
   * SignedCheckpointService から購読され、署名 API に payload を送るのに使う。
   */
  setOnCheckpointCreated(hook: CheckpointCreatedHook | null): void {
    this.checkpointManager.setOnCheckpointCreated(hook);
  }

  /**
   * 非同期に取得した署名 envelope を該当 checkpoint に書き戻す。
   * 該当が無ければ false (例: checkpoint が cleanup 済み)。
   */
  attachSignedCheckpoint(eventIndex: number, envelope: SignedCheckpointEnvelope): boolean {
    // legacy (version: 1) の署名 cp を typing-proof@1 の proof に混ぜない (#914)
    this.requireLegacy('attachSignedCheckpoint');
    return this.checkpointManager.updateSignature(eventIndex, envelope);
  }

  /**
   * typing-proof@1 の署名 envelope (signed-checkpoint@1) を該当 checkpoint に書き戻す (#914)。
   * 該当が無ければ false。payload が signed-checkpoint@1 の形でない・eventIndex が違えば throw する。
   */
  attachSignedCheckpointV1(eventIndex: number, envelope: SignedEnvelopeV1<SignedCheckpointPayloadV1>): boolean {
    this.requireV1('attachSignedCheckpointV1');
    this.assertSignedCheckpointV1(eventIndex, envelope);
    // CheckpointManager は envelope を不透明な値として持つ。書き出しは CheckpointDataV1 として読む
    return this.checkpointManager.updateSignature(eventIndex, envelope as unknown as SignedCheckpointEnvelope);
  }

  /**
   * 初期チェーンハッシュ (= proof root) を返す。
   * - events が存在すれば events[0].previousHash
   * - そうでなければ HashChainManager の currentHash
   * 署名 payload の initialEventChainHash に使う。
   */
  getInitialEventChainHash(): string | null {
    return this.events[0]?.previousHash ?? this.currentHash;
  }

  /**
   * シリアライズされた状態から新しいインスタンスを作成
   *
   * fingerprint は、状態に保存してある初期化したときの値 (`state.fingerprint`。#944) を使い、引数の値は使わない。
   * root はその hash に束縛されているので、復元時に集め直した fingerprint (ブラウザの構成が変われば違う値) で
   * 置き換えると、復元後の proof が root と食い違う。項目の無い旧い状態だけ、従来どおり引数の値で復元する。
   *
   * @param state - シリアライズされた状態
   * @param fingerprintHash - 状態に fingerprint が無いときに使うフィンガープリントハッシュ (復元時の値)
   * @param fingerprintComponents - 状態に fingerprint が無いときに使うフィンガープリント構成要素 (復元時の値)
   * @param externalWorker - 外部から提供されたWorker（symlinkedパッケージ対応）
   */
  static async fromSerializedState(
    state: SerializedProofState,
    fingerprintHash: string,
    fingerprintComponents: FingerprintComponents,
    externalWorker?: Worker
  ): Promise<TypingProof> {
    const saved = savedFingerprintOf(state);
    const hash = saved?.hash ?? fingerprintHash;
    const savedOrPassed = saved?.components ?? fingerprintComponents;
    // typing-proof@1 の状態では fingerprintHash は components から導いた値でなければならない (#914)。
    // 保存してあった値にも同じ検査を掛ける (#944)
    const components = state.spec === TYPING_PROOF_SPEC_V1 ? writtenComponentsV1(savedOrPassed) : savedOrPassed;
    if (state.spec === TYPING_PROOF_SPEC_V1 && computeFingerprintHashV1(components) !== hash) {
      throw new Error('typing-proof@1 fingerprintHash must be computeFingerprintHashV1 of the fingerprint components');
    }
    const proof = new TypingProof();
    proof.fingerprint = hash;
    proof.fingerprintComponents = components;
    proof.restoreState(state);
    proof.initWorker(externalWorker);
    proof.initialized = true;

    // Pending Eventsは復元しない（restoreStateで空配列に設定済み）

    return proof;
  }
}
