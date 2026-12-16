/**
 * typing-proof@1 の検証器 (#914、system-spec §4.11 / §5.3 / §6.5)。
 *
 * 式は段階 A の純関数 (`specs/typingProofV1/`) を使い、ここでは再実装しない。順序は
 * 構造 (識別で済み) → root → chain → PoSW (full のみ) → 最終 hash → metadata の再カウント → content →
 * 未署名 cp → 署名 cp → session token → post-hoc の照合 (署名 cp の時刻) → 申告 (mode・言語) → 問題束縛 (exam のとき)。
 *
 * 結果は legacy 1.2.0 と同じ共通の軸 (`types.ts`) に載せ、整合性は `deriveIntegrity` (checks だけ) で導く。
 * legacy より甘くしない: legacy の `verifyProofFile` が見る検査 (sequence・時刻・previousHash・反復数・hash・
 * 最終 hash・メタデータの再カウント・内容の再生・cp の照合値・署名 cp の連鎖と鍵の有効期間・token の鍵と
 * fingerprint・sessionId の突合・問題束縛と starter) は、ここでもすべて fail-closed で見る。
 * 違うのは、反復数が仕様の定数 1,000 であること、root・最終 hash に mode と anchor が束縛されること、
 * 言語の履歴を申告と許可言語の両方に照合すること。post-hoc (事後の一括署名。#320) の照合は legacy と同じ
 * `computeTemporal` で計量し、`detail.signedCheckpoints.temporal` に返す (結論は三層保証の時刻アンカー層が読む。#939)。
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
  type TimedAnchor,
} from '../signedCheckpoints.js';
import type { ExportedProofV1 } from '../types/typingProofV1.js';
import type { CheckpointData, ProofData, StoredEvent } from '../types/proof.js';
import type { SignedCheckpointEnvelope } from '../types/signedCheckpoint.js';
import type { ChainFailureCode } from '../types/verification.js';
import { poswCost, runSteps, type AbortGate } from '../utils/abortGate.js';
import { contentReplaySteps, proofMetadataSteps } from '../verification.js';
import {
  NOT_APPLICABLE,
  NOT_CHECKED,
  PASS,
  deriveIntegrity,
  fail,
  keyEntry,
  withKeyEnvironment,
} from './checkResults.js';
import { verifyProblemBindingV1 } from './typingProofV1ProblemBinding.js';
import { canonicalizeV1 } from './typingProofV1/canonical.js';
import { EXAM_PACKAGE_SPEC_V1, POSW_ITERATIONS_V1 } from './typingProofV1/constants.js';
import { SpecV1Error } from './typingProofV1/errors.js';
import {
  computeContentHashV1,
  computeEventHashV1,
  computeFinalHashV1,
  computeFingerprintHashV1,
  computeRootV1,
  verifyPoswV1,
  type RootAnchorV1,
} from './typingProofV1/formulas.js';
import { deriveLanguageHistoryV1, type LanguageHistoryEntryV1 } from './typingProofV1/languageHistory.js';
import {
  computeCheckpointLinkHashV1,
  validateSignedCheckpointPayloadV1,
  verifySessionTokenV1,
  verifySignedCheckpointV1,
  type SignedCheckpointPayloadV1,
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

/** typing-proof@1 の検証の結果のうち、入口が共通の結果に組み込む部分 */
export interface TypingProofV1Outcome {
  integrity: SpecIntegrity;
  checks: SpecChecks;
  limitations: SpecLimitationCode[];
  keys: SpecTrustedKey[];
  acceptance: AcceptancePolicyResult;
  detail: TypingProofV1Detail;
}

type SignedCheckpointsEvidence = NonNullable<TypingProofV1Detail['signedCheckpoints']>;

/** SpecV1Error (入力が式の検査に合わない) だけを false に落とす。それ以外の例外はそのまま投げる */
function equalsOrFalse(compute: () => string, expected: unknown): boolean {
  try {
    return compute() === expected;
  } catch (error) {
    if (error instanceof SpecV1Error) return false;
    throw error;
  }
}

/** 未署名 cp と署名 cp の `contentHash`: `SHA-256(UTF-8(C(event.data ?? null)))` (system-spec §4.11) */
function checkpointContentHashV1(event: StoredEvent): string {
  return computeContentHashV1(canonicalizeV1(event.data ?? null));
}

// ============================================================================
// root
// ============================================================================

/** proof の申告値から root の anchor を組む (exam と token は構造の検査で同居しない) */
function rootAnchorOf(proof: ExportedProofV1): RootAnchorV1 {
  if (proof.exam) {
    return {
      type: 'exam',
      packageSpec: EXAM_PACKAGE_SPEC_V1,
      packageHash: proof.exam.packageHash,
      startToken: proof.exam.startToken,
      problemId: proof.exam.problemId,
      problemContentHash: proof.exam.problemContentHash,
    };
  }
  if (proof.sessionStartToken) return { type: 'session', serverNonce: proof.sessionStartToken.payload.serverNonce };
  return { type: 'none' };
}

interface RootOutcome {
  check: SpecCheck;
  /** 申告の mode が anchor と合わない (`mode === 'exam'` ⇔ exam の anchor) */
  modeMismatch: boolean;
}

/**
 * root = `computeRootV1({mode, fingerprintHash, nonce, anchor})` を再計算し、`initialEventChainHash` と
 * 最初のイベントの `previousHash` (イベントが無ければ `proof.finalHash`) に照合する。mode と anchor の値を
 * 書き換えた proof はここで落ちる (`root-mismatch`)。その前に、root に入る `fingerprintHash` を
 * `fingerprint.hash` と、`fingerprint.components` からの再計算 (`computeFingerprintHashV1`) の両方に照合する
 * (`fingerprint-mismatch`。legacy の `verifyInitialHashRoot` と同じく、表示に使う components の差し替えを落とす)。
 */
function checkRoot(proof: ExportedProofV1): RootOutcome {
  const data = proof.typingProofData;
  const fingerprint = proof.fingerprint;
  const fingerprintMatches =
    fingerprint.hash === data.fingerprintHash &&
    equalsOrFalse(() => computeFingerprintHashV1(fingerprint.components), data.fingerprintHash);
  let root: string;
  try {
    root = computeRootV1({
      mode: proof.mode,
      fingerprintHash: data.fingerprintHash,
      nonce: data.nonce,
      anchor: rootAnchorOf(proof),
    });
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
// chain と PoSW
// ============================================================================

interface ChainOutcome {
  failure?: ChainFailureCode;
  /** 最後のイベントの hash (イベントが無ければ null)。失敗したら無い */
  computedHash?: string | null;
}

/**
 * イベントの連結を検証する (legacy の `verifyChain` と同じ順の検査)。sequence は index と一致、
 * timestamp は単調非減少、previousHash は直前の hash、`posw.iterations` は仕様の定数 1,000、PoSW は
 * full のときだけ再計算、hash は `computeEventHashV1`。最初に合わなかった検査で止まる。
 */
function* chainSteps(
  events: readonly StoredEvent[],
  skipPosw: boolean,
  onProgress: SpecVerificationContext['onProgress']
): Generator<number, ChainOutcome> {
  let hash: string | null = events[0]?.previousHash ?? null;
  let lastTimestamp = -Infinity;
  const cost = skipPosw ? 1 : poswCost(POSW_ITERATIONS_V1);
  for (let i = 0; i < events.length; i++) {
    const event = events[i]!;
    if (event.sequence !== i) return { failure: 'sequence-mismatch' };
    if (event.timestamp < lastTimestamp) return { failure: 'timestamp-regression' };
    lastTimestamp = event.timestamp;
    if (event.previousHash !== hash) return { failure: 'previous-hash-mismatch' };
    // 反復数はファイルから読まない。legacy の 10,000 を名乗るイベントは fast でも full でもここで落ちる (#611)
    if (event.posw.iterations !== POSW_ITERATIONS_V1) return { failure: 'posw-iterations-mismatch' };
    try {
      if (!skipPosw && !verifyPoswV1({ ...event })) return { failure: 'posw-mismatch' };
      if (computeEventHashV1({ ...event }) !== event.hash) return { failure: 'hash-mismatch' };
    } catch (error) {
      // posw や E⁻ の形が式の検査に合わない = hash を再現できない
      if (error instanceof SpecV1Error) return { failure: 'hash-mismatch' };
      throw error;
    }
    hash = event.hash;
    onProgress?.(i + 1, events.length);
    yield cost;
  }
  return { computedHash: hash };
}

function chainCheck(chain: ChainOutcome): SpecCheck {
  if (chain.failure === undefined) return PASS;
  // PoSW で止まったら、その先のイベントの連結は確かめていない
  return chain.failure === 'posw-mismatch' ? NOT_CHECKED : fail(chain.failure);
}

function poswCheck(chain: ChainOutcome, skipPosw: boolean): SpecCheck {
  if (skipPosw) return NOT_CHECKED;
  if (chain.failure === undefined) return PASS;
  // 連結の検査で止まったら、その先のイベントの PoSW は再計算していない
  return chain.failure === 'posw-mismatch' ? fail('posw-mismatch') : NOT_CHECKED;
}

/** 検証したチェーンの終端を `proof.finalHash` と `typingProofData.finalEventChainHash` に照合する */
function finalHashCheck(proof: ExportedProofV1, chain: ChainOutcome): SpecCheck {
  if (chain.failure !== undefined) return NOT_CHECKED;
  const computed = chain.computedHash ?? proof.typingProofData.initialEventChainHash;
  const valid = proof.proof.finalHash === computed && proof.typingProofData.finalEventChainHash === computed;
  return valid ? PASS : fail('final-hash-mismatch');
}

// ============================================================================
// metadata・content・未署名 cp
// ============================================================================

/**
 * `typingProofHash = computeFinalHashV1(typingProofData)` と `finalContentHash = computeContentHashV1(content)`、
 * メタデータの再カウント (legacy の `verifyProofMetadata` と同じ `proofMetadataSteps`)、`proof.totalEvents` の件数。
 */
async function metadataCheck(proof: ExportedProofV1, gate: AbortGate | undefined): Promise<SpecCheck> {
  const data = proof.typingProofData;
  const hashValid =
    equalsOrFalse(() => computeFinalHashV1(data), proof.typingProofHash) &&
    equalsOrFalse(() => computeContentHashV1(proof.content), data.finalContentHash);
  if (!hashValid) return fail('typing-proof-hash-mismatch');
  const events = proof.proof.events;
  // 再カウントが読むのは metadata だけ (legacy の ProofData の他の項目は見ない)
  const recount = await runSteps(proofMetadataSteps(data as unknown as ProofData, events), gate);
  if (!recount.valid || proof.proof.totalEvents !== events.length) return fail('event-metadata-mismatch');
  return PASS;
}

/** 内容に効くイベントを再生して `content` と一致するか (legacy の `verifyContentReplay` と同じ `contentReplaySteps`。languageSet は内容を変えない) */
async function contentCheck(proof: ExportedProofV1, gate: AbortGate | undefined): Promise<SpecCheck> {
  const replay = await runSteps(contentReplaySteps(proof.proof.events, proof.content), gate);
  return replay.valid ? PASS : fail('content-mismatch');
}

/**
 * 未署名 cp の照合値 (legacy の `verifyCheckpoints` と同じ項目): eventIndex は整数で狭義増加、指すイベントが
 * あり、hash・timestamp が一致し、contentHash が typing-proof@1 の式 (`SHA-256(UTF-8(C(data ?? null)))`)。
 */
function* checkpointsSteps(proof: ExportedProofV1): Generator<number, SpecCheck> {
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
    if (!equalsOrFalse(() => checkpointContentHashV1(event), checkpoint.contentHash))
      return fail('checkpoint-mismatch');
    lastIndex = eventIndex;
  }
  return PASS;
}

// ============================================================================
// 署名 cp
// ============================================================================

interface SignedCheckpointsOutcome {
  check: SpecCheck;
  keys: SpecTrustedKey[];
  /**
   * 検査をすべて通ったときだけ (受理方針の材料)。`temporal` は token の検証の後で `withTemporal` が足す
   * (基点に検証済み token の issuedAt を使うため)
   */
  evidence: Omit<SignedCheckpointsEvidence, 'temporal'> | null;
  /** 検査を通った署名 cp の時刻 (post-hoc の照合の点。#939)。検査が途中で落ちた・信頼しない環境の鍵なら空 */
  anchors: TimedAnchor[];
}

/** 署名 cp の鍵の記録。同じ鍵・同じ状態は 1 件にまとめ、anchor は最後のもの (legacy と同じ) */
class KeyRecorder {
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
async function importOrNull(jwk: JsonWebKey): Promise<CryptoKey | null> {
  try {
    return await importVerifyKeyV1(jwk);
  } catch {
    return null;
  }
}

/**
 * 署名 cp を検証する。各 cp で: payload が signed-checkpoint@1 の形 (legacy の `version: 1` の envelope は
 * ここで落ちる) → keyId を `trust.checkpointKeys` で引く → 署名 (`verifySignedCheckpointV1`) → 鍵の有効期間
 * (`serverTimestamp` で判定) → 連鎖と照合値。鍵を信頼できなければ `signed-checkpoint-key-untrusted`、
 * それ以外の不一致は `signed-checkpoint-invalid`。全 cp が検査を通った後で、信頼しない環境の鍵が 1 つでもあれば
 * 署名 cp が無いのと同じ結果を返す (#987。legacy の `verifySignedCheckpoints` と同じ規則)。
 *
 * 照合値: sessionId・firstSeenAt は全 cp で同じ、checkpointIndex は 0 からの連番、eventIndex と
 * serverTimestamp は狭義増加、`previousSignedCheckpointHash` は直前の cp の `computeCheckpointLinkHashV1`
 * (最初は null)、`totalEventsSincePrevious` は直前の cp の eventIndex (最初は -1) からの差、
 * chainHash・contentHash は包む cp と指すイベント、`initialEventChainHash` は proof の root (cp 自身の eventIndex は
 * 未署名 cp の検査が cp の hash と指すイベントで縛る)。
 */
async function checkSignedCheckpoints(
  proof: ExportedProofV1,
  context: SpecVerificationContext,
  gate: AbortGate | undefined
): Promise<SignedCheckpointsOutcome> {
  const events = proof.proof.events;
  const signed = (proof.checkpoints ?? []).filter((cp) => cp.signature !== undefined);
  /** 時刻の証拠に数える署名 cp が無いときの結果 */
  const absent = (keys: SpecTrustedKey[]): SignedCheckpointsOutcome => ({
    check: NOT_APPLICABLE,
    keys,
    evidence: { coverage: computeCoverage(events, []), density: null },
    anchors: [],
  });
  if (signed.length === 0) return absent([]);

  const keys = new KeyRecorder();
  const stop = (code: 'signed-checkpoint-invalid' | 'signed-checkpoint-key-untrusted'): SignedCheckpointsOutcome => ({
    check: fail(code),
    keys: keys.list(),
    evidence: null,
    anchors: [],
  });

  let first: SignedCheckpointPayloadV1 | null = null;
  let previousLink: string | null = null;
  let previousEventIndex = -1;
  let previousServerMs = -Infinity;
  // post-hoc の照合の点 (legacy の `verifySignedCheckpoints` と同じ組み方: cp のサーバ時刻・cp が指すイベントの時刻。#939)
  const anchors: TimedAnchor[] = [];

  for (const [i, checkpoint] of signed.entries()) {
    if (gate) await gate.step();
    const envelope = checkpoint.signature as unknown as Record<string, unknown>;
    let payload: SignedCheckpointPayloadV1;
    try {
      payload = validateSignedCheckpointPayloadV1(envelope.payload);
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
    if (!publicKey || !(await verifySignedCheckpointV1(envelope, publicKey)).valid) {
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
      equalsOrFalse(() => checkpointContentHashV1(event), payload.contentHash);
    if (!consistent) return stop('signed-checkpoint-invalid');

    anchors.push({ eventMs: eventTimeMs(event), serverMs, clientMs: Date.parse(payload.clientTimestamp) });
    previousLink = computeCheckpointLinkHashV1(payload);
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
    evidence: { coverage: computeCoverage(events, asLegacyShape), density: computeDensity(events, asLegacyShape) },
    anchors,
  };
}

/**
 * 署名 cp の証拠に post-hoc の照合 (#320) を足す (#939)。照合そのものは legacy と同じ `computeTemporal` で、点も
 * legacy と同じく、検査を通った署名 cp と、token が検証済み (`sessionAnchor` が `pass` = root も検証済み) のときだけ
 * その `issuedAt` を基点に置く。署名 cp が無ければ null (legacy と同じ)。
 */
function withTemporal(
  proof: ExportedProofV1,
  signedCheckpoints: SignedCheckpointsOutcome,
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

interface SessionAnchorOutcome {
  check: SpecCheck;
  keys: SpecTrustedKey[];
  /** 検証済みの token の `issuedAt` (post-hoc の照合の基点。`check` が `pass` のときだけ付く。#939) */
  issuedAt?: string;
}

/**
 * sessionStartToken (session-token@1) を検証する: keyId を `trust.checkpointKeys` で引く (無ければ
 * `token-unknown-key`) → 署名 (`verifySessionTokenV1`。legacy の `version: 1` の token や、署名 cp の
 * envelope を token として使ったものは payload の検査で落ちる) → 鍵の有効期間 (`issuedAt` で判定) →
 * fingerprintHash が proof と一致 → sessionId が署名 cp と一致。serverNonce は root の anchor そのもので、
 * root の照合で束縛済み。root が合わなければアンカーは確かめていない (`not-checked`)。すべて通った後で、鍵の環境が
 * 信頼の範囲の外なら token が無いのと同じ `not-applicable` (#987。legacy の `rootAnchorUntrustedKey` と同じ扱い)。
 */
async function checkSessionAnchor(
  proof: ExportedProofV1,
  root: SpecCheck,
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
  const verified = publicKey ? await verifySessionTokenV1(token, publicKey) : null;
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

interface DeclarationsOutcome {
  check: SpecCheck;
  /** 言語の履歴。規則に合わなければ null */
  history: LanguageHistoryEntryV1[] | null;
}

/**
 * 申告が証拠と合うか: mode は anchor と合う (root の入力の検査)、`language` はチェーンの `languageSet` から
 * 導いた言語の履歴 (`deriveLanguageHistoryV1`) の最後と一致する (#731)。
 */
function checkDeclarations(proof: ExportedProofV1, root: RootOutcome): DeclarationsOutcome {
  const derived = deriveLanguageHistoryV1(proof.proof.events);
  const history = derived.ok ? derived.history : null;
  if (root.modeMismatch) return { check: fail('mode-mismatch'), history };
  if (!history) return { check: fail('language-history-invalid'), history };
  const last = history[history.length - 1];
  return { check: last?.language === proof.language ? PASS : fail('language-mismatch'), history };
}

// ============================================================================
// 入口
// ============================================================================

/**
 * typing-proof@1 の proof を検証する。`proof` は `identifyProofSpec` が `supported` と判定した入力
 * (構造は `isTypingProofV1Structure` で確かめ済み)。`gate` は中断 (#1060)。中断されたら結果を返さず reject する。
 */
export async function verifyTypingProofV1(
  proof: ExportedProofV1,
  context: SpecVerificationContext,
  gate?: AbortGate
): Promise<TypingProofV1Outcome> {
  const mode = context.mode ?? 'full';
  const skipPosw = mode === 'fast';

  const root = checkRoot(proof);
  const chain = await runSteps(chainSteps(proof.proof.events, skipPosw, context.onProgress), gate);
  const signedCheckpoints = await checkSignedCheckpoints(proof, context, gate);
  const sessionAnchor = await checkSessionAnchor(proof, root.check, context);
  const signedCheckpointsEvidence = withTemporal(proof, signedCheckpoints, sessionAnchor);
  const declarations = checkDeclarations(proof, root);
  const problem = await verifyProblemBindingV1(proof, declarations.history, context);

  const checks: SpecChecks = {
    structure: PASS,
    metadata: await metadataCheck(proof, gate),
    root: root.check,
    chain: chainCheck(chain),
    posw: poswCheck(chain, skipPosw),
    finalHash: finalHashCheck(proof, chain),
    content: await contentCheck(proof, gate),
    checkpoints: await runSteps(checkpointsSteps(proof), gate),
    signedCheckpoints: signedCheckpoints.check,
    sessionAnchor: sessionAnchor.check,
    problemBinding: problem.check,
    declarations: declarations.check,
  };

  // 識別子 (kind・specVersion) は root と最終 hash のドメイン分離タグに入るので、legacy の
  // `legacy-spec-version-unbound` は付かない
  const limitations: SpecLimitationCode[] = [];
  if (skipPosw) limitations.push('posw-not-recomputed');
  limitations.push(...problem.limitations);

  const integrity = deriveIntegrity(checks);
  const applied = normalizeAcceptancePolicy(context.policy ?? {});
  // 受理ポリシーは整合性が落ちたら評価しない (ADR-0043)。exam の root アンカー免除は束縛を検証できたときだけ (#131)
  const acceptance: AcceptancePolicyResult =
    integrity === 'failed' || signedCheckpointsEvidence === null
      ? { applied, evaluated: false, violations: [] }
      : {
          applied,
          evaluated: true,
          violations: evaluateAcceptancePolicy(
            {
              rootAnchored: checks.sessionAnchor.status === 'pass',
              examExempt: checks.problemBinding.status === 'pass',
              isExam: proof.exam !== undefined,
              signedCheckpoints: signedCheckpointsEvidence,
            },
            applied
          ),
        };

  const detail: TypingProofV1Detail = {
    languageHistory: declarations.history,
    signedCheckpoints: signedCheckpointsEvidence,
  };
  if (problem.detail) detail.examBinding = problem.detail;

  return {
    integrity,
    checks,
    limitations,
    keys: [...sessionAnchor.keys, ...signedCheckpoints.keys, ...problem.keys],
    acceptance,
    detail,
  };
}
