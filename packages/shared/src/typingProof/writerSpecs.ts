/**
 * 記録の仕様ごとの、書き手の違い (#1175)。
 *
 * `TypingProof` は仕様の名前で分岐せず、ここの表 (`WRITER_SPECS`) から選んだ 1 つの定義を使う。1 つの定義が持つのは
 * 「許すイベント型・入口の検査・イベントの hash の求め方・PoSW の有無・cp の打ち方」と、typing-proof@1 以降だけが持つ
 * 「root と最終 hash の式・書き出しの識別子・保存の項目」(`tagged`)。式そのものは `specs/typingProofV1/`・`specs/typingProofV2/`
 * (legacy は `HashChainManager`) が正本で、ここは組み合わせるだけ。
 */

import type {
  EventHashData,
  ExportedProofV1,
  ExportedProofV2,
  PoSWData,
  ProofWriterSpec,
  RecordEventInput,
  SerializedProofState,
  StoredEvent,
  TypingProofV1Context,
  TypingProofV2Context,
} from '../types.js';
import { POSW_ITERATIONS } from '../version.js';
import {
  LEGACY_1_2_0_EVENT_TYPES,
  TYPING_PROOF_V1_EVENT_TYPES,
  TYPING_PROOF_V2_EVENT_TYPES,
} from '../specs/eventTypes.js';
import {
  EXAM_PACKAGE_SPEC_V1,
  LANGUAGE_PATTERN_V1,
  LANGUAGE_SET_EVENT_TYPE_V1,
  MAX_IDENTIFIER_LENGTH_V1,
  POSW_ITERATIONS_V1,
  SIGNATURE_ALGORITHM_V1,
  SPEC_VERSION_V1,
  TYPING_PROOF_SPEC_V1,
  canonicalizeV1,
  computeContentHashV1,
  computeEventHashV1,
  computeFinalHashV1,
  computePoswSeedInputV1,
  computeRootV1,
  isPlainObjectV1,
  validateSessionTokenPayloadV1,
  validateSignedCheckpointPayloadV1,
  type FinalHashInputV1,
  type ProofModeV1,
  type SignedEnvelopeV1,
} from '../specs/typingProofV1/index.js';
import type { RootAnchorOf, RootInputOf } from '../specs/typingProofV1/formulas.js';
import {
  EXAM_PACKAGE_SPEC_V2,
  SPEC_VERSION_V2,
  TYPING_PROOF_SPEC_V2,
  computeCheckpointEnvelopeHashV2,
  computeEventHashV2,
  computeFinalHashV2,
  computeRootV2,
  validateEventDataV2,
  validateEventEditV2,
  validateSessionTokenPayloadV2,
  validateSignedCheckpointPayloadV2,
  type CheckpointReceivedDataV2,
  type SignedCheckpointPayloadV2,
} from '../specs/typingProofV2/index.js';
import {
  DEFAULT_CHECKPOINT_CADENCE,
  type CheckpointCadence,
  type CheckpointContentHasher,
} from './CheckpointManager.js';
import type { HashChainManager } from './HashChainManager.js';
import type { PoswManager } from './PoswManager.js';

/** typing-proof@1 以降の mode と anchor の元 (root に束縛される。仕様ごとに別の型) */
export type TaggedProofContext = TypingProofV1Context | TypingProofV2Context;
type AnchorSource = TaggedProofContext['anchor'];

/** hash を求める前のイベント (hash の対象の項目だけ)。`edit` は、それを記録する仕様だけが持つ */
export type UnsealedEvent = Omit<EventHashData, 'posw'> & Pick<StoredEvent, 'edit'>;

/** hash を求めたイベント。`posw` は、PoSW を持つ仕様だけが持つ (持たない仕様はキーごと無い) */
export interface SealedEvent {
  fields: UnsealedEvent & { posw?: PoSWData };
  hash: string;
}

export interface EventSealTools {
  hashChain: HashChainManager;
  posw: PoswManager;
}

/** typing-proof@1 以降だけが持つ、式・識別子・保存の項目 */
export interface TaggedWriterSpec {
  /** proof.json の `specVersion` */
  readonly specVersion: 1 | 2;
  /** anchor の元のうち root に入らない項目を検査する (root に入る項目は `computeRoot` が検査する) */
  validateAnchorSource(anchor: AnchorSource): void;
  computeRoot(input: { mode: ProofModeV1; fingerprintHash: string; nonce: string; anchor: AnchorSource }): string;
  computeFinalHash(input: FinalHashInputV1): string;
  /** proof に載せる anchor の値 (session の token・exam の識別子)。none は何も載せない */
  anchorProofFields(anchor: AnchorSource): Pick<ExportedProofV1 | ExportedProofV2, 'sessionStartToken' | 'exam'>;
  /** 署名 cp の envelope の形 (payload の検査・方式・eventIndex の一致) */
  assertSignedCheckpoint(eventIndex: number, envelope: unknown): void;
  /** 署名 cp の受領の記録 (`checkpointReceived`) の `data` を envelope から作る (#1147)。null は、受領を記録しない仕様 */
  readonly checkpointReceiptOf: ((envelope: unknown) => CheckpointReceivedDataV2) | null;
  /** 保存してあったイベントが、この仕様で記録したものか */
  isStoredEvent(event: StoredEvent): boolean;
  /** 状態の保存のうち、mode と anchor の元を持つ項目 */
  readonly contextField: ContextField;
}

type ContextField = 'typingProofV1' | 'typingProofV2';
export const CONTEXT_FIELDS: readonly ContextField[] = ['typingProofV1', 'typingProofV2'];

export interface WriterSpec {
  readonly spec: ProofWriterSpec;
  /** PoSW の反復数。null は PoSW を計算しない (Worker も起動しない) */
  readonly poswIterations: number | null;
  /** `edit` (編集の原因) を記録するか。しない仕様では、渡されても記録の入口で落とす */
  readonly recordsEdit: boolean;
  /** 最初のイベント (index 0) に cp を作るか (開始直後に署名を 1 つ取り、開始の時刻の幅を縮める) */
  readonly checkpointsFirstEvent: boolean;
  /** cp を作る間隔 */
  readonly checkpointCadence: CheckpointCadence;
  /** 未署名 cp の `contentHash` の求め方。null は legacy の既定 (`CheckpointManager.createCheckpoint`) */
  readonly checkpointContentHasher: CheckpointContentHasher | null;
  /** 仕様が許すイベント型か */
  allowsEventType(type: string): boolean;
  /** イベント 1 件だけで決まる入口の検査。許さなければ throw する */
  assertEvent(event: RecordEventInput): void;
  /** イベントの hash (と、持つ仕様なら PoSW) を求める */
  seal(event: UnsealedEvent, tools: EventSealTools): Promise<SealedEvent>;
  /** legacy は null */
  readonly tagged: TaggedWriterSpec | null;
}

/** n byte の乱数の小文字 hex */
export function randomHex(hashChain: HashChainManager, bytes: number): string {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return hashChain.arrayBufferToHex(data);
}

// ============================================================================
// legacy 1.2.0
// ============================================================================

const LEGACY_EVENT_TYPES: ReadonlySet<string> = new Set(LEGACY_1_2_0_EVENT_TYPES);

const LEGACY_WRITER_SPEC: WriterSpec = {
  spec: 'legacy',
  poswIterations: POSW_ITERATIONS,
  recordsEdit: false,
  checkpointsFirstEvent: false,
  checkpointCadence: DEFAULT_CHECKPOINT_CADENCE,
  checkpointContentHasher: null,
  allowsEventType: (type) => LEGACY_EVENT_TYPES.has(type),
  assertEvent(event) {
    if (!LEGACY_EVENT_TYPES.has(event.type)) {
      throw new Error(`Event type ${String(event.type)} is not part of legacy 1.2.0 proofs`);
    }
  },
  async seal(event, { hashChain, posw: poswManager }) {
    const posw = await poswManager.computePoSW(
      hashChain.getCurrentHash() ?? '',
      hashChain.deterministicStringify(event)
    );
    const fields = { ...event, posw };
    const hash = await hashChain.computeHash(hashChain.getCurrentHash() + hashChain.deterministicStringify(fields));
    return { fields, hash };
  },
  tagged: null,
};

// ============================================================================
// typing-proof@1 以降に共通の部分
// ============================================================================

/** 未署名 cp の `contentHash`: `SHA-256(UTF-8(C(data ?? null)))` (常に 64 桁の hex)。typing-proof@1 と @2 で同じ */
async function taggedCheckpointContentHash(event: StoredEvent): Promise<string> {
  return computeContentHashV1(canonicalizeV1(event.data ?? null));
}

/** anchor の元から root の anchor を作る */
function rootAnchorOf<PackageSpec extends string>(
  anchor: AnchorSource,
  packageSpec: PackageSpec
): RootAnchorOf<PackageSpec> {
  switch (anchor.type) {
    case 'none':
      return { type: 'none' };
    case 'session':
      return { type: 'session', serverNonce: anchor.serverNonce };
    case 'exam':
      return {
        type: 'exam',
        packageSpec,
        packageHash: anchor.packageHash,
        startToken: anchor.startToken,
        problemId: anchor.problemId,
        problemContentHash: anchor.problemContentHash,
      };
  }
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

/** 型と `languageSet` の形の検査 (内容を持つイベントより前に `languageSet` があるかは、チェーンを持つ `TypingProof` が見る) */
function assertTaggedEvent(spec: ProofWriterSpec, eventTypes: ReadonlySet<string>, event: RecordEventInput): void {
  if (!eventTypes.has(event.type)) throw new Error(`Event type ${String(event.type)} is not part of ${spec}`);
  if (event.type === LANGUAGE_SET_EVENT_TYPE_V1 && !isWellFormedLanguageSet(event)) {
    throw new Error('languageSet must carry only {language} (see recordLanguageSet)');
  }
}

interface TaggedSpecParts<PackageSpec extends string> {
  spec: ProofWriterSpec;
  specVersion: 1 | 2;
  contextField: ContextField;
  packageSpec: PackageSpec;
  computeRoot(input: RootInputOf<PackageSpec>): string;
  computeFinalHash(input: FinalHashInputV1): string;
  validateSessionTokenPayload(raw: unknown): { serverNonce: string };
  validateSignedCheckpointPayload(raw: unknown): { eventIndex: number };
  checkpointReceiptOf: TaggedWriterSpec['checkpointReceiptOf'];
  isStoredEvent(event: StoredEvent): boolean;
}

/** 版ごとの式と識別子から `TaggedWriterSpec` を組む。手順は版によらない */
function taggedWriterSpec<PackageSpec extends string>(parts: TaggedSpecParts<PackageSpec>): TaggedWriterSpec {
  const { spec, packageSpec } = parts;
  return {
    specVersion: parts.specVersion,
    contextField: parts.contextField,
    computeFinalHash: parts.computeFinalHash,
    isStoredEvent: parts.isStoredEvent,
    checkpointReceiptOf: parts.checkpointReceiptOf,
    computeRoot: ({ mode, fingerprintHash, nonce, anchor }) =>
      parts.computeRoot({ mode, fingerprintHash, nonce, anchor: rootAnchorOf(anchor, packageSpec) }),
    validateAnchorSource(anchor) {
      if (anchor.type === 'session') {
        const token = anchor.sessionStartToken;
        if (!isPlainObjectV1(token)) throw new Error(`${spec}: sessionStartToken must be an envelope`);
        const payload = parts.validateSessionTokenPayload(token.payload);
        if (token.algorithm !== SIGNATURE_ALGORITHM_V1 || typeof token.signature !== 'string') {
          throw new Error(`${spec}: sessionStartToken envelope is malformed`);
        }
        if (payload.serverNonce !== anchor.serverNonce) {
          throw new Error(`${spec}: serverNonce does not match the session token payload`);
        }
      } else if (anchor.type === 'exam') {
        const isId = (v: unknown): boolean =>
          typeof v === 'string' && v.length > 0 && v.length <= MAX_IDENTIFIER_LENGTH_V1;
        if (!isId(anchor.examId)) throw new Error(`${spec}: exam.examId is invalid`);
        if (anchor.variant !== null && !isId(anchor.variant)) throw new Error(`${spec}: exam.variant is invalid`);
      }
    },
    anchorProofFields(anchor) {
      if (anchor.type === 'session') return { sessionStartToken: anchor.sessionStartToken };
      if (anchor.type === 'none') return {};
      const exam = {
        packageSpec,
        examId: anchor.examId,
        problemId: anchor.problemId,
        variant: anchor.variant,
        packageHash: anchor.packageHash,
        problemContentHash: anchor.problemContentHash,
        startToken: anchor.startToken,
      };
      return { exam } as Pick<ExportedProofV1 | ExportedProofV2, 'exam'>;
    },
    assertSignedCheckpoint(eventIndex, envelope) {
      const name = `signed-checkpoint@${parts.specVersion}`;
      if (!isPlainObjectV1(envelope)) throw new Error(`${name} envelope must be an object`);
      const payload = parts.validateSignedCheckpointPayload(envelope.payload);
      if (envelope.algorithm !== SIGNATURE_ALGORITHM_V1 || typeof envelope.signature !== 'string') {
        throw new Error(`${name} envelope is malformed`);
      }
      if (payload.eventIndex !== eventIndex) {
        throw new Error(`${name} eventIndex ${payload.eventIndex} does not match checkpoint ${eventIndex}`);
      }
    },
  };
}

// ============================================================================
// typing-proof@1
// ============================================================================

const V1_EVENT_TYPES: ReadonlySet<string> = new Set(TYPING_PROOF_V1_EVENT_TYPES);

const TYPING_PROOF_V1_WRITER_SPEC: WriterSpec = {
  spec: TYPING_PROOF_SPEC_V1,
  poswIterations: POSW_ITERATIONS_V1,
  recordsEdit: false,
  checkpointsFirstEvent: false,
  checkpointCadence: DEFAULT_CHECKPOINT_CADENCE,
  checkpointContentHasher: taggedCheckpointContentHash,
  allowsEventType: (type) => V1_EVENT_TYPES.has(type),
  assertEvent: (event) => assertTaggedEvent(TYPING_PROOF_SPEC_V1, V1_EVENT_TYPES, event),
  /**
   * PoSW の nonce と種の正準文字列は主スレッドで作り、反復だけを Worker (落ちていればメインスレッド) に任せる
   * (system-spec §4.11)
   */
  async seal(event, { hashChain, posw: poswManager }) {
    const nonce = randomHex(hashChain, 16);
    const posw = await poswManager.computePoSWV1(computePoswSeedInputV1({ ...event }, nonce), nonce);
    const fields = { ...event, posw };
    return { fields, hash: computeEventHashV1(fields) };
  },
  tagged: taggedWriterSpec({
    spec: TYPING_PROOF_SPEC_V1,
    specVersion: SPEC_VERSION_V1,
    contextField: 'typingProofV1',
    packageSpec: EXAM_PACKAGE_SPEC_V1,
    computeRoot: computeRootV1,
    computeFinalHash: computeFinalHashV1,
    validateSessionTokenPayload: validateSessionTokenPayloadV1,
    validateSignedCheckpointPayload: validateSignedCheckpointPayloadV1,
    checkpointReceiptOf: null,
    isStoredEvent: (event) => V1_EVENT_TYPES.has(event.type) && event.posw?.iterations === POSW_ITERATIONS_V1,
  }),
};

// ============================================================================
// typing-proof@2
// ============================================================================

const V2_EVENT_TYPES: ReadonlySet<string> = new Set(TYPING_PROOF_V2_EVENT_TYPES);

/** `edit` が仕様の形か (`contentChange` では必須、ほかの型では null) */
function hasValidEdit(event: StoredEvent): boolean {
  try {
    validateEventEditV2(event.type, event.edit);
    return true;
  } catch {
    return false;
  }
}

/**
 * typing-proof@2 の cp の間隔 (ADR-1330)。PoSW を待たないので、署名の待ちが伸びて疎になる余裕を多く取らなくてよい。
 * 検証側の密度の閾値 (500 イベント・50 秒。ADR-0016) の 1/2.5 で、休まず打つ間に署名を 1 つ取り損ねても疎にならない
 */
const V2_CHECKPOINT_CADENCE: CheckpointCadence = { maxEventsPerCheckpoint: 200, maxIntervalMs: 20_000 };

const TYPING_PROOF_V2_WRITER_SPEC: WriterSpec = {
  spec: TYPING_PROOF_SPEC_V2,
  poswIterations: null,
  recordsEdit: true,
  checkpointsFirstEvent: true,
  checkpointCadence: V2_CHECKPOINT_CADENCE,
  checkpointContentHasher: taggedCheckpointContentHash,
  allowsEventType: (type) => V2_EVENT_TYPES.has(type),
  /**
   * `edit` とイベントごとの `data` は hash の式も検査するが、そこで落ちると記録待ちに入った後で捨てられる。
   * 呼び出し側へ throw で返すため、入口でも同じ検査を掛ける
   */
  assertEvent(event) {
    assertTaggedEvent(TYPING_PROOF_SPEC_V2, V2_EVENT_TYPES, event);
    validateEventEditV2(event.type, event.edit);
    validateEventDataV2(event.type, event.data);
  },
  // PoSW は無い。イベントに `posw` のキーを持たせない (null でも仕様違反で、hash の式が拒否する)
  seal: async (event) => ({ fields: event, hash: computeEventHashV2({ ...event }) }),
  tagged: taggedWriterSpec({
    spec: TYPING_PROOF_SPEC_V2,
    specVersion: SPEC_VERSION_V2,
    contextField: 'typingProofV2',
    packageSpec: EXAM_PACKAGE_SPEC_V2,
    computeRoot: computeRootV2,
    computeFinalHash: computeFinalHashV2,
    validateSessionTokenPayload: validateSessionTokenPayloadV2,
    validateSignedCheckpointPayload: validateSignedCheckpointPayloadV2,
    checkpointReceiptOf(raw) {
      const envelope = raw as SignedEnvelopeV1<SignedCheckpointPayloadV2>;
      // hash の式が envelope の形 (4 つのキー・署名の hex・payload) を検査してから hash を取る
      const envelopeHash = computeCheckpointEnvelopeHashV2(envelope);
      return { checkpointIndex: envelope.payload.checkpointIndex, envelopeHash };
    },
    isStoredEvent: (event) => V2_EVENT_TYPES.has(event.type) && !Object.hasOwn(event, 'posw') && hasValidEdit(event),
  }),
};

// ============================================================================
// 表
// ============================================================================

export const WRITER_SPECS: Readonly<Record<ProofWriterSpec, WriterSpec>> = {
  legacy: LEGACY_WRITER_SPEC,
  [TYPING_PROOF_SPEC_V1]: TYPING_PROOF_V1_WRITER_SPEC,
  [TYPING_PROOF_SPEC_V2]: TYPING_PROOF_V2_WRITER_SPEC,
};

/** 保存された状態の仕様の定義 (項目が無ければ legacy)。知らない仕様は throw する (別の仕様で読まない) */
export function writerSpecOfState(state: Pick<SerializedProofState, 'spec'>): WriterSpec {
  const spec = state.spec ?? 'legacy';
  if (!Object.hasOwn(WRITER_SPECS, spec)) throw new Error(`Unknown proof spec in serialized state: ${String(spec)}`);
  return WRITER_SPECS[spec];
}
