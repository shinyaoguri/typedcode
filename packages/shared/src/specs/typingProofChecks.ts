/**
 * typing-proof@1 と @2 の検証器が共有する検査の手順 (#914 / #1141、system-spec §6.5.1)。
 *
 * 手順は版によらず同じで、違うのは式と識別子だけなので、式は呼び出し側 (`typingProofV1Verifier.ts`・
 * `typingProofV2Verifier.ts`) が引数で渡す。ここに版の比較や「どちらの版か」の分岐を置かない。
 * PoSW は typing-proof@1 だけが持つので、PoSW の検査と `posw` の軸は各検証器に置く。
 *
 * 結果は legacy 1.2.0 と同じ共通の軸 (`types.ts`) に載せる。legacy より甘くしない: legacy の `verifyProofFile` が見る検査
 * (sequence・時刻・previousHash・hash・最終 hash・メタデータの再カウント・内容の再生・cp の照合値・署名 cp の連鎖と
 * 鍵の有効期間・token の鍵と fingerprint・sessionId の突合) は、ここでもすべて fail-closed で見る。
 *
 * 鍵の環境 (#987) も legacy と同じ順序で見る: 署名 cp・token の検査をすべて通った後で、信頼の範囲
 * (`trust.checkpointKeyEnvironments`) の外の鍵があれば、その証拠を「無い」ものとして扱う (失敗にしない。不変条件 16)。
 *
 * 隠れた入力を持たない (時計・ネットワークを使わない)。鍵の有効期間は証拠側の時刻で判定する。
 *
 * 中断 (#1060): イベント数か cp の数に比例する処理は 1 件ごとに仕事量を `yield` する generator に置き、`runSteps` が `gate` で
 * 中断を見ながら進める。`gate` は検査の `try` / `catch` の中から呼ばない (中断が検査の失敗に化ける)。
 */

import {
  evaluateAcceptancePolicy,
  normalizeAcceptancePolicy,
  type AcceptancePolicyResult,
} from '../acceptancePolicy.js';
import { findCheckpointPublicKey } from '../checkpointKeys/index.js';
import { checkRegistryKeyValidityAt, registryKeyTrustStatus } from '../checkpointKeys/keyValidity.js';
import {
  computeCoverage,
  computeDensity,
  computeTemporal,
  eventTimeMs,
  sessionAnchorPoint,
  type ComputeDensityOptions,
  type TimedAnchor,
} from '../signedCheckpoints.js';
import type { CheckpointData, ProofData, StoredEvent } from '../types/proof.js';
import type { SignedCheckpointEnvelope } from '../types/signedCheckpoint.js';
import type { ExamProofBlockV1 } from '../types/typingProofV1.js';
import type { ChainFailureCode } from '../types/verification.js';
import { runSteps, type AbortGate } from '../utils/abortGate.js';
import { contentReplaySteps, proofMetadataSteps, type EventArrayStructureResult } from '../verification.js';
import { NOT_APPLICABLE, NOT_CHECKED, PASS, fail, keyEntry, withKeyEnvironment } from './checkResults.js';
import { canonicalizeV1 } from './typingProofV1/canonical.js';
import type { ProofModeV1 } from './typingProofV1/constants.js';
import { SpecV1Error } from './typingProofV1/errors.js';
import {
  computeContentHashV1,
  computeFingerprintHashV1,
  type FinalHashInputV1,
  type RootInputOf,
} from './typingProofV1/formulas.js';
import { deriveLanguageHistoryV1, type LanguageHistoryEntryV1 } from './typingProofV1/languageHistory.js';
import type {
  EnvelopeVerificationV1,
  SessionTokenPayloadV1,
  SignedCheckpointPayloadV1,
  SignedEnvelopeV1,
} from './typingProofV1/payloads.js';
import { importVerifyKeyV1 } from './typingProofV1/signatures.js';
import type {
  SpecCheck,
  SpecChecks,
  SpecIntegrity,
  SpecLimitationCode,
  SpecTrustedKey,
  SpecVerificationContext,
  TypingProofV1Detail,
} from './types.js';

/** 検証器の結果のうち、入口 (`verifyProofBySpec.ts`) が共通の結果に組み込む部分 */
export interface TypingProofOutcome<Detail> {
  integrity: SpecIntegrity;
  checks: SpecChecks;
  limitations: SpecLimitationCode[];
  keys: SpecTrustedKey[];
  acceptance: AcceptancePolicyResult;
  detail: Detail;
}

/** payload が名乗る識別子と、仕様の定数の項目 (版で値か有無が違う) */
type VersionFields = 'specVersion' | 'proofSpec' | 'poswIterations';
/** 署名 cp の payload のうち、版によらず同じ項目 */
export type SignedCheckpointFields = Omit<SignedCheckpointPayloadV1, VersionFields>;
/** token の payload のうち、版によらず同じ項目 */
export type SessionTokenFields = Omit<SessionTokenPayloadV1, VersionFields>;

/**
 * 共有する検査が読む proof の形。typing-proof@1 の proof (`ExportedProofV1`) はそのまま渡せる。typing-proof@2 の
 * イベントは `posw` を持たないので、検証器が境界で写す (ここの検査は `posw` を読まない)。
 */
export interface TypingProofView {
  mode: ProofModeV1;
  language: string;
  typingProofHash: string;
  typingProofData: FinalHashInputV1;
  proof: { totalEvents: number; finalHash: string; events: StoredEvent[] };
  fingerprint: { hash: string; components: unknown };
  checkpoints?: Array<Omit<CheckpointData, 'signature'> & { signature?: SignedEnvelopeV1<SignedCheckpointFields> }>;
  sessionStartToken?: SignedEnvelopeV1<SessionTokenFields>;
  exam?: Omit<ExamProofBlockV1, 'packageSpec'>;
  content: string;
}

/** 署名 cp の証拠 (被覆・密度・post-hoc の照合) */
export type SignedCheckpointsEvidence = NonNullable<TypingProofV1Detail['signedCheckpoints']>;

/** SpecV1Error (入力が式の検査に合わない) だけを false に落とす。それ以外の例外はそのまま投げる */
export function equalsOrFalse(compute: () => string, expected: unknown): boolean {
  try {
    return compute() === expected;
  } catch (error) {
    if (error instanceof SpecV1Error) return false;
    throw error;
  }
}

/** 未署名 cp と署名 cp の `contentHash`: `SHA-256(UTF-8(C(event.data ?? null)))` (system-spec §4.11) */
function checkpointContentHash(event: StoredEvent): string {
  return computeContentHashV1(canonicalizeV1(event.data ?? null));
}

// ============================================================================
// root
// ============================================================================

/**
 * proof の申告値から root の入力を組む (exam と token は構造の検査で同居しない)。`packageSpec` は、その仕様が組める
 * 問題パッケージの仕様 (proof の値ではなく定数。proof の値は構造の検査が照合済み)
 */
export function rootInputOf<PackageSpec extends string>(
  proof: TypingProofView,
  packageSpec: PackageSpec
): RootInputOf<PackageSpec> {
  const { fingerprintHash, nonce } = proof.typingProofData;
  const base = { mode: proof.mode, fingerprintHash, nonce };
  if (proof.exam) {
    const { packageHash, startToken, problemId, problemContentHash } = proof.exam;
    return { ...base, anchor: { type: 'exam', packageSpec, packageHash, startToken, problemId, problemContentHash } };
  }
  if (proof.sessionStartToken) {
    return { ...base, anchor: { type: 'session', serverNonce: proof.sessionStartToken.payload.serverNonce } };
  }
  return { ...base, anchor: { type: 'none' } };
}

export interface RootOutcome {
  check: SpecCheck;
  /** 申告の mode が anchor と合わない (`mode === 'exam'` ⇔ exam の anchor) */
  modeMismatch: boolean;
}

/**
 * root を再計算し (`computeRoot`)、`initialEventChainHash` と最初のイベントの `previousHash` (イベントが無ければ
 * `proof.finalHash`) に照合する。mode と anchor の値を書き換えた proof はここで落ちる (`root-mismatch`)。その前に、root に
 * 入る `fingerprintHash` を `fingerprint.hash` と、`fingerprint.components` からの再計算 (`computeFingerprintHashV1`) の両方に
 * 照合する (`fingerprint-mismatch`。legacy の `verifyInitialHashRoot` と同じく、表示に使う components の差し替えを落とす)。
 */
export function checkRoot(proof: TypingProofView, computeRoot: () => string): RootOutcome {
  const data = proof.typingProofData;
  const fingerprint = proof.fingerprint;
  const fingerprintMatches =
    fingerprint.hash === data.fingerprintHash &&
    equalsOrFalse(() => computeFingerprintHashV1(fingerprint.components), data.fingerprintHash);
  let root: string;
  try {
    root = computeRoot();
  } catch (error) {
    if (!(error instanceof SpecV1Error)) throw error;
    return { check: fail('root-mismatch'), modeMismatch: error.code === 'mode-anchor-mismatch' };
  }
  if (!fingerprintMatches) return { check: fail('fingerprint-mismatch'), modeMismatch: false };
  const rootUsedByEvents = proof.proof.events[0]?.previousHash ?? proof.proof.finalHash;
  const valid = root === data.initialEventChainHash && rootUsedByEvents === root;
  return { check: valid ? PASS : fail('root-mismatch'), modeMismatch: false };
}

// ============================================================================
// chain
// ============================================================================

export interface ChainOutcome {
  failure?: ChainFailureCode;
  /** 最後のイベントの hash (イベントが無ければ null)。失敗したら無い */
  computedHash?: string | null;
}

/** イベント 1 件の、版で違う検査 */
export interface ChainEventRule {
  /** 連結の検査の後で、イベント自身の値 (hash と、仕様によっては PoSW) を確かめる。合わなければ失敗のコード */
  check: (event: StoredEvent) => ChainFailureCode | undefined;
  /** 1 件の仕事量 (単位は `YIELD_BUDGET`) */
  cost: number;
}

/**
 * イベントの連結を検証する (legacy の `verifyChain` と同じ順の検査)。sequence は index と一致、timestamp は単調非減少、
 * previousHash は直前の hash、そのあとでイベント自身の値 (`rule.check`)。最初に合わなかった検査で止まる。
 */
export function* chainSteps(
  events: readonly StoredEvent[],
  rule: ChainEventRule,
  onProgress: SpecVerificationContext['onProgress']
): Generator<number, ChainOutcome> {
  let hash: string | null = events[0]?.previousHash ?? null;
  let lastTimestamp = -Infinity;
  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;
    if (event.sequence !== i) return { failure: 'sequence-mismatch' };
    if (event.timestamp < lastTimestamp) return { failure: 'timestamp-regression' };
    lastTimestamp = event.timestamp;
    if (event.previousHash !== hash) return { failure: 'previous-hash-mismatch' };
    try {
      const failure = rule.check(event);
      if (failure !== undefined) return { failure };
    } catch (error) {
      // E⁻ や posw の形が式の検査に合わない = hash を再現できない
      if (error instanceof SpecV1Error) return { failure: 'hash-mismatch' };
      throw error;
    }
    hash = event.hash;
    onProgress?.(i + 1, events.length);
    yield rule.cost;
  }
  return { computedHash: hash };
}

/** 検証したチェーンの終端を `proof.finalHash` と `typingProofData.finalEventChainHash` に照合する */
export function finalHashCheck(proof: TypingProofView, chain: ChainOutcome): SpecCheck {
  if (chain.failure !== undefined) return NOT_CHECKED;
  const computed = chain.computedHash ?? proof.typingProofData.initialEventChainHash;
  const valid = proof.proof.finalHash === computed && proof.typingProofData.finalEventChainHash === computed;
  return valid ? PASS : fail('final-hash-mismatch');
}

// ============================================================================
// metadata・content・未署名 cp
// ============================================================================

export interface MetadataRules {
  /** 最終 hash の式 */
  computeFinalHash: (input: FinalHashInputV1) => string;
  /** 再カウントの前に通す events の構造検査 (識別のときと同じもの) */
  checkStructure: (events: unknown) => EventArrayStructureResult;
}

/**
 * `typingProofHash = computeFinalHash(typingProofData)` と `finalContentHash = computeContentHashV1(content)`、
 * メタデータの再カウント (legacy の `verifyProofMetadata` と同じ `proofMetadataSteps`)、`proof.totalEvents` の件数。
 */
export async function metadataCheck(
  proof: TypingProofView,
  rules: MetadataRules,
  gate: AbortGate | undefined
): Promise<SpecCheck> {
  const data = proof.typingProofData;
  const hashValid =
    equalsOrFalse(() => rules.computeFinalHash(data), proof.typingProofHash) &&
    equalsOrFalse(() => computeContentHashV1(proof.content), data.finalContentHash);
  if (!hashValid) return fail('typing-proof-hash-mismatch');
  const events = proof.proof.events;
  // 再カウントが読むのは metadata だけ (legacy の ProofData の他の項目は見ない)
  const steps = proofMetadataSteps(data as unknown as ProofData, events, rules.checkStructure);
  const recount = await runSteps(steps, gate);
  if (!recount.valid || proof.proof.totalEvents !== events.length) return fail('event-metadata-mismatch');
  return PASS;
}

/** 内容に効くイベントを再生して `content` と一致するか (legacy の `verifyContentReplay` と同じ `contentReplaySteps`。languageSet は内容を変えない) */
export async function contentCheck(proof: TypingProofView, gate: AbortGate | undefined): Promise<SpecCheck> {
  const replay = await runSteps(contentReplaySteps(proof.proof.events, proof.content), gate);
  return replay.valid ? PASS : fail('content-mismatch');
}

/**
 * 未署名 cp の照合値 (legacy の `verifyCheckpoints` と同じ項目): eventIndex は整数で狭義増加、指すイベントが
 * あり、hash・timestamp が一致し、contentHash が新仕様の式 (`SHA-256(UTF-8(C(data ?? null)))`)。
 */
export function* checkpointsSteps(proof: TypingProofView): Generator<number, SpecCheck> {
  const checkpoints = proof.checkpoints ?? [];
  if (checkpoints.length === 0) return NOT_APPLICABLE;
  const events = proof.proof.events;
  let lastIndex = -1;
  for (const checkpoint of checkpoints) {
    yield 1;
    const eventIndex = checkpoint.eventIndex;
    if (!Number.isInteger(eventIndex) || eventIndex <= lastIndex) return fail('checkpoint-mismatch');
    const event = events[eventIndex];
    if (!event || checkpoint.hash !== event.hash || checkpoint.timestamp !== event.timestamp) {
      return fail('checkpoint-mismatch');
    }
    if (!equalsOrFalse(() => checkpointContentHash(event), checkpoint.contentHash)) return fail('checkpoint-mismatch');
    lastIndex = eventIndex;
  }
  return PASS;
}

// ============================================================================
// 署名 cp
// ============================================================================

/** 署名 cp の payload の、版で違う式 */
export interface SignedCheckpointRules<P extends SignedCheckpointFields> {
  /** payload の検査 (識別子・キー集合・各項目の形)。合わなければ SpecV1Error */
  validatePayload: (raw: unknown) => P;
  verify: (envelope: unknown, publicKey: CryptoKey) => Promise<EnvelopeVerificationV1<P>>;
  computeLinkHash: (payload: P) => string;
  /** 密度の計量のしかた */
  density: ComputeDensityOptions;
}

/** 検査をすべて通った署名 cp 1 つ */
export interface VerifiedSignedCheckpoint<P extends SignedCheckpointFields> {
  payload: P;
  envelope: SignedEnvelopeV1<P>;
}

export interface SignedCheckpointsOutcome<P extends SignedCheckpointFields> {
  check: SpecCheck;
  keys: SpecTrustedKey[];
  /**
   * 検査をすべて通ったときだけ (受理方針の材料)。`temporal` は token の検証の後で `withTemporal` が足す
   * (基点に検証済み token の issuedAt を使うため)
   */
  evidence: Omit<SignedCheckpointsEvidence, 'temporal'> | null;
  /** 検査を通った署名 cp の時刻 (post-hoc の照合の点。#939)。検査が途中で落ちた・信頼しない環境の鍵なら空 */
  anchors: TimedAnchor[];
  /**
   * 検査をすべて通った署名 cp (checkpointIndex の順。`verified[i]` の checkpointIndex は i)。信頼しない環境の鍵で数えない
   * ときも入る (数えるかは `check` で見る)。検査が落ちたら null
   */
  verified: VerifiedSignedCheckpoint<P>[] | null;
}

/** 署名 cp の鍵の記録。同じ鍵・同じ状態は 1 件にまとめ、anchor は最後のもの (legacy と同じ) */
export class KeyRecorder {
  private readonly byIdentity = new Map<string, SpecTrustedKey>();
  record(entry: SpecTrustedKey): void {
    this.byIdentity.set(`${entry.keyId ?? ''}\u0000${entry.status}`, entry);
  }
  list(): SpecTrustedKey[] {
    return [...this.byIdentity.values()];
  }
  /** 信頼しない環境の鍵が 1 つでもあるか (#987) */
  hasUntrustedEnvironment(): boolean {
    return this.list().some((key) => key.untrustedEnvironment !== undefined);
  }
}

/** 公開鍵を CryptoKey にする。registry のエントリが壊れていて読めなければ null */
export async function importOrNull(jwk: JsonWebKey): Promise<CryptoKey | null> {
  try {
    return await importVerifyKeyV1(jwk);
  } catch {
    return null;
  }
}

/**
 * 署名 cp を検証する。各 cp で: payload がその仕様の形 (別の版の envelope はここで落ちる) → keyId を
 * `trust.checkpointKeys` で引く → 署名 → 鍵の有効期間 (`serverTimestamp` で判定) → 連鎖と照合値。鍵を信頼できなければ
 * `signed-checkpoint-key-untrusted`、それ以外の不一致は `signed-checkpoint-invalid`。全 cp が検査を通った後で、信頼しない
 * 環境の鍵が 1 つでもあれば署名 cp が無いのと同じ結果を返す (#987。legacy の `verifySignedCheckpoints` と同じ規則)。
 *
 * 照合値: sessionId・firstSeenAt は全 cp で同じ、checkpointIndex は 0 からの連番、eventIndex と
 * serverTimestamp は狭義増加、`previousSignedCheckpointHash` は直前の cp の連鎖 hash (最初は null)、
 * `totalEventsSincePrevious` は直前の cp の eventIndex (最初は -1) からの差、
 * chainHash・contentHash は包む cp と指すイベント、`initialEventChainHash` は proof の root (cp 自身の eventIndex は
 * 未署名 cp の検査が cp の hash と指すイベントで縛る)。
 */
export async function checkSignedCheckpoints<P extends SignedCheckpointFields>(
  proof: TypingProofView,
  rules: SignedCheckpointRules<P>,
  context: SpecVerificationContext,
  gate: AbortGate | undefined
): Promise<SignedCheckpointsOutcome<P>> {
  const events = proof.proof.events;
  const signed = (proof.checkpoints ?? []).filter((cp) => cp.signature !== undefined);
  const verified: VerifiedSignedCheckpoint<P>[] = [];
  /** 時刻の証拠に数える署名 cp が無いときの結果 */
  const absent = (keys: SpecTrustedKey[]): SignedCheckpointsOutcome<P> => ({
    check: NOT_APPLICABLE,
    keys,
    evidence: { coverage: computeCoverage(events, []), density: null },
    anchors: [],
    verified,
  });
  if (signed.length === 0) return absent([]);

  const keys = new KeyRecorder();
  const stop = (
    code: 'signed-checkpoint-invalid' | 'signed-checkpoint-key-untrusted'
  ): SignedCheckpointsOutcome<P> => ({
    check: fail(code),
    keys: keys.list(),
    evidence: null,
    anchors: [],
    verified: null,
  });

  let first: P | null = null;
  let previousLink: string | null = null;
  let previousEventIndex = -1;
  let previousServerMs = -Infinity;
  // post-hoc の照合の点 (legacy の `verifySignedCheckpoints` と同じ組み方: cp のサーバ時刻・cp が指すイベントの時刻。#939)
  const anchors: TimedAnchor[] = [];

  for (const [i, checkpoint] of signed.entries()) {
    if (gate) await gate.step();
    const envelope = checkpoint.signature as unknown as Record<string, unknown>;
    let payload: P;
    try {
      payload = rules.validatePayload(envelope.payload);
    } catch (error) {
      if (error instanceof SpecV1Error) return stop('signed-checkpoint-invalid');
      throw error;
    }

    const entry =
      typeof envelope.keyId === 'string'
        ? findCheckpointPublicKey(envelope.keyId, context.trust.checkpointKeys)
        : undefined;
    if (!entry) {
      keys.record(keyEntry('checkpoint', envelope.keyId, 'unknown', payload.serverTimestamp));
      return stop('signed-checkpoint-key-untrusted');
    }
    const publicKey = await importOrNull(entry.publicKeyJwk);
    if (!publicKey || !(await rules.verify(envelope, publicKey)).valid) {
      return stop('signed-checkpoint-invalid');
    }
    const serverMs = Date.parse(payload.serverTimestamp);
    const verdict = checkRegistryKeyValidityAt(entry, serverMs);
    keys.record(
      withKeyEnvironment(
        keyEntry('checkpoint', entry.keyId, registryKeyTrustStatus(verdict), payload.serverTimestamp),
        entry.environment,
        context.trust.checkpointKeyEnvironments
      )
    );
    if (!verdict.ok) return stop('signed-checkpoint-key-untrusted');

    first ??= payload;
    const event = events[payload.eventIndex];
    const consistent =
      payload.sessionId === first.sessionId &&
      payload.firstSeenAt === first.firstSeenAt &&
      payload.checkpointIndex === i &&
      payload.eventIndex > previousEventIndex &&
      serverMs > previousServerMs &&
      payload.previousSignedCheckpointHash === previousLink &&
      payload.totalEventsSincePrevious === payload.eventIndex - previousEventIndex &&
      payload.initialEventChainHash === proof.typingProofData.initialEventChainHash &&
      event !== undefined &&
      payload.chainHash === event.hash &&
      payload.chainHash === checkpoint.hash &&
      payload.contentHash === checkpoint.contentHash &&
      equalsOrFalse(() => checkpointContentHash(event), payload.contentHash);
    if (!consistent) return stop('signed-checkpoint-invalid');

    anchors.push({ eventMs: eventTimeMs(event), serverMs, clientMs: Date.parse(payload.clientTimestamp) });
    verified.push({ payload, envelope: envelope as unknown as SignedEnvelopeV1<P> });
    previousLink = rules.computeLinkHash(payload);
    previousEventIndex = payload.eventIndex;
    previousServerMs = serverMs;
  }

  // 信頼しない環境の鍵の署名は、検査をすべて通っても数えない。検査の途中では見ない: 途中で見ると、壊れた署名や
  // 連鎖の切れを「証拠が無い」に隠す
  if (keys.hasUntrustedEnvironment()) return absent(keys.list());

  // 被覆と密度が読むのは payload の eventIndex・serverTimestamp・firstSeenAt だけ (legacy と同じ項目)
  const asLegacyShape = signed as unknown as Array<CheckpointData & { signature: SignedCheckpointEnvelope }>;
  return {
    check: PASS,
    keys: keys.list(),
    evidence: {
      coverage: computeCoverage(events, asLegacyShape),
      density: computeDensity(events, asLegacyShape, rules.density),
    },
    anchors,
    verified,
  };
}

/**
 * 署名 cp の証拠に post-hoc の照合 (#320) を足す (#939)。照合そのものは legacy と同じ `computeTemporal` で、点も
 * legacy と同じく、検査を通った署名 cp と、token が検証済み (`sessionAnchor` が `pass` = root も検証済み) のときだけ
 * その `issuedAt` を基点に置く。署名 cp が無ければ null (legacy と同じ)。
 */
export function withTemporal(
  proof: TypingProofView,
  signedCheckpoints: Pick<SignedCheckpointsOutcome<SignedCheckpointFields>, 'evidence' | 'anchors'>,
  sessionAnchor: SessionAnchorOutcome
): SignedCheckpointsEvidence | null {
  if (signedCheckpoints.evidence === null) return null;
  const base =
    sessionAnchor.check.status === 'pass' ? sessionAnchorPoint(proof.proof.events, sessionAnchor.issuedAt) : null;
  return { ...signedCheckpoints.evidence, temporal: computeTemporal(signedCheckpoints.anchors, base) };
}

// ============================================================================
// session token
// ============================================================================

export interface SessionAnchorOutcome {
  check: SpecCheck;
  keys: SpecTrustedKey[];
  /** 検証済みの token の `issuedAt` (post-hoc の照合の基点。`check` が `pass` のときだけ付く。#939) */
  issuedAt?: string;
}

/**
 * sessionStartToken を検証する: keyId を `trust.checkpointKeys` で引く (無ければ `token-unknown-key`) → 署名
 * (`verifyToken`。別の版の token や、署名 cp の envelope を token として使ったものは payload の検査で落ちる) →
 * 鍵の有効期間 (`issuedAt` で判定) → fingerprintHash が proof と一致 → sessionId が署名 cp と一致。serverNonce は root の
 * anchor そのもので、root の照合で束縛済み。root が合わなければアンカーは確かめていない (`not-checked`)。すべて通った後で、
 * 鍵の環境が信頼の範囲の外なら token が無いのと同じ `not-applicable` (#987。legacy の `rootAnchorUntrustedKey` と同じ扱い)。
 */
export async function checkSessionAnchor(
  proof: TypingProofView,
  root: SpecCheck,
  verifyToken: (envelope: unknown, publicKey: CryptoKey) => Promise<EnvelopeVerificationV1<SessionTokenFields>>,
  context: SpecVerificationContext
): Promise<SessionAnchorOutcome> {
  const token = proof.sessionStartToken as unknown as Record<string, unknown> | undefined;
  if (!token) return { check: NOT_APPLICABLE, keys: [] };
  const claimed = token.payload as Record<string, unknown>;

  const entry =
    typeof token.keyId === 'string' ? findCheckpointPublicKey(token.keyId, context.trust.checkpointKeys) : undefined;
  if (!entry) {
    return {
      check: fail('token-unknown-key'),
      keys: [keyEntry('session-token', token.keyId, 'unknown', claimed.issuedAt)],
    };
  }
  const publicKey = await importOrNull(entry.publicKeyJwk);
  const verified = publicKey ? await verifyToken(token, publicKey) : null;
  if (!verified?.valid) return { check: fail('token-invalid'), keys: [] };

  const payload = verified.payload;
  const verdict = checkRegistryKeyValidityAt(entry, Date.parse(payload.issuedAt));
  const key = withKeyEnvironment(
    keyEntry('session-token', entry.keyId, registryKeyTrustStatus(verdict), payload.issuedAt),
    entry.environment,
    context.trust.checkpointKeyEnvironments
  );
  const keys = [key];
  if (!verdict.ok) return { check: fail('token-invalid'), keys };
  if (payload.fingerprintHash !== proof.typingProofData.fingerprintHash) {
    return { check: fail('token-fingerprint-mismatch'), keys };
  }
  // 別セッションの token の流用を弾く (legacy と同じく、最初の署名 cp の sessionId と突き合わせる)
  const signedSessionId = (proof.checkpoints ?? []).find((cp) => cp.signature !== undefined)?.signature?.payload
    ?.sessionId;
  if (signedSessionId !== undefined && signedSessionId !== payload.sessionId) {
    return { check: fail('token-session-mismatch'), keys };
  }
  if (root.status !== 'pass') return { check: NOT_CHECKED, keys };
  if (key.untrustedEnvironment !== undefined) return { check: NOT_APPLICABLE, keys };
  return { check: PASS, keys, issuedAt: payload.issuedAt };
}

// ============================================================================
// 申告 (mode・言語)
// ============================================================================

export interface DeclarationsOutcome {
  check: SpecCheck;
  /** 言語の履歴。規則に合わなければ null */
  history: LanguageHistoryEntryV1[] | null;
}

/**
 * 申告が証拠と合うか: mode は anchor と合う (root の入力の検査)、`language` はチェーンの `languageSet` から
 * 導いた言語の履歴 (`deriveLanguageHistoryV1`) の最後と一致する (#731)。
 */
export function checkDeclarations(proof: TypingProofView, root: RootOutcome): DeclarationsOutcome {
  const derived = deriveLanguageHistoryV1(proof.proof.events);
  const history = derived.ok ? derived.history : null;
  if (root.modeMismatch) return { check: fail('mode-mismatch'), history };
  if (!history) return { check: fail('language-history-invalid'), history };
  const last = history[history.length - 1];
  return { check: last?.language === proof.language ? PASS : fail('language-mismatch'), history };
}

// ============================================================================
// 受理ポリシー
// ============================================================================

/**
 * 受理ポリシー (ADR-0043) を評価する。整合性が落ちたら評価しない。exam の root アンカー免除は束縛を検証できたときだけ (#131)
 */
export function evaluateAcceptance(
  proof: TypingProofView,
  checks: SpecChecks,
  integrity: SpecIntegrity,
  signedCheckpoints: SignedCheckpointsEvidence | null,
  context: SpecVerificationContext
): AcceptancePolicyResult {
  const applied = normalizeAcceptancePolicy(context.policy ?? {});
  if (integrity === 'failed' || signedCheckpoints === null) return { applied, evaluated: false, violations: [] };
  return {
    applied,
    evaluated: true,
    violations: evaluateAcceptancePolicy(
      {
        rootAnchored: checks.sessionAnchor.status === 'pass',
        examExempt: checks.problemBinding.status === 'pass',
        isExam: proof.exam !== undefined,
        signedCheckpoints,
      },
      applied
    ),
  };
}
