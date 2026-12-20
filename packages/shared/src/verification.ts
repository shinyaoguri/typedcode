/**
 * Verification utilities for TypedCode proof files
 * Platform-agnostic verification functions that can be used in both browser and Node.js
 */

import type {
  StoredEvent,
  VerificationResult,
  ContentReplayVerificationResult,
  ProofMetadataVerificationResult,
  ProofData,
  ProofMetadata,
  PoSWData,
  EventHashData,
  ExportedProof,
  SessionStartTokenVerificationResult,
  ChainFailureCode,
} from './types.js';

// Re-export hash utilities for backward compatibility
export {
  deterministicStringify,
  arrayBufferToHex,
  computeHash,
} from './utils/hashUtils.js';

import { poswCost, runSteps, runToEnd, type AbortGate } from './utils/abortGate.js';
import { deterministicStringify, computeHash, iterateSha256HexSync } from './utils/hashUtils.js';
import { computeExamChainRoot } from './exam/examPackage.js';
import { pureTypingSteps } from './typingProof/structuralEdit.js';
import { isTemplateInjectionData, offsetFromRange } from './typingProof/replay.js';
import { POSW_ITERATIONS, EXAM_ROOT_BINDING_V2 } from './version.js';
import { verifyProofSignedCheckpoints } from './signedCheckpoints.js';
import {
  evaluateAcceptancePolicy,
  normalizeAcceptancePolicy,
  type AcceptancePolicy,
  type AcceptancePolicyResult,
} from './acceptancePolicy.js';
import { verifySessionStartToken, computeAnchoredChainRoot } from './sessionStartToken.js';
import {
  CHECKPOINT_PUBLIC_KEYS,
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  isCheckpointKeyEnvironmentTrusted,
} from './checkpointKeys/index.js';
import type { SignedCheckpointsVerificationResult } from './types.js';
import type { CheckpointKeyEnvironment, CheckpointPublicKey, UntrustedEnvironmentKey } from './checkpointKeys/index.js';

/**
 * Proof file with content (extends ExportedProof)
 */
export interface ProofFile extends ExportedProof {
  content: string;
  language: string;
}

/**
 * Result of full verification
 */
export interface FullVerificationResult {
  /**
   * 総合の結論 = `integrityValid && policy.violations.length === 0`。verify-cli の exit code の元。
   * 受理ポリシー (#296) を何も立てなければ `integrityValid` と同じ値。
   */
  valid: boolean;
  /**
   * 受理ポリシーを何も足さないときの結論 (#296 / ADR-0043)。version・メタデータ・チェーン・token の
   * 検証失敗 (#329)・署名 cp の失敗・token と cp の sessionId の不一致のどれも無いとき true。
   *
   * ADR-0020 の `assurance.integrity` (三層保証の整合性。token の失敗や署名 cp の失敗では落ちない) や、
   * Tier A バンドルの `integrityValid` (verify-cli の `toBundleIntegrityValid` = `integrity` が `proven` / `partial`)
   * とは**別の値**。こちらは「opt-in の受理要件を外したときに `valid` がどうなるか」を表す。
   */
  integrityValid: boolean;
  /**
   * 受理ポリシー (#296 / ADR-0043) の評価結果。`integrityValid` が false なら評価せず
   * (`evaluated: false`、`violations` は空)、違反は整合性の失敗と混ざらない。
   */
  policy: AcceptancePolicyResult;
  metadataValid: boolean;
  /**
   * `metadataValid` の内訳 (#809)。`typingProofHash` と `content` の照合 (`finalContentHash` を含む) が合ったか。
   * `typingProofHash` / `typingProofData` / `content` のどれかが無くて照合しなかったときは付かない。
   * `metadataValid` = `typingProofHashValid && rootValid && eventMetadataValid`。
   */
  typingProofHashValid?: boolean;
  /** `metadataValid` の内訳 (#809)。イベント列の構造検査とメタデータの再カウント (`verifyProofMetadata`) が合ったか。付く条件は `typingProofHashValid` と同じ */
  eventMetadataValid?: boolean;
  rootValid?: boolean;
  chainValid: boolean;
  /**
   * `verifyChain` が止まった検査 (#809)。チェーンの連結 (sequence・時刻・previousHash・反復数・hash) と PoSW の
   * 再計算のどちらで落ちたかを `errorMessage` の文字列を読まずに分ける。`verifyChain` が通れば付かない
   * (`chainValid` は finalHash・cp・content も含む複合なので、`chainFailure` が無くても false になりうる)。
   */
  chainFailure?: ChainFailureCode;
  finalHashValid?: boolean;
  contentValid?: boolean;
  checkpointValid?: boolean;
  isPureTyping: boolean;
  errorAt?: number;
  errorMessage?: string;
  poswSkipped?: boolean;
  signedCheckpoints?: SignedCheckpointsVerificationResult;
  /**
   * root がサーバアンカーされているか (ADR-0017)。`sessionStartToken` で root がアンカーされていれば true。
   * exam / 旧 proof / オフライン劣化では false。warning 判定は呼び出し側 (exam は除外)。
   */
  rootAnchored?: boolean;
  /**
   * root は token の serverNonce 込みの式で自己整合しているが、その token を検証できなかった (#329)。
   * 未知の keyId (検証器の registry が古い可能性) / 署名不正 / fingerprintHash の不一致。
   * 改ざんではないので `metadataValid` (整合性) は落とさず、`rootAnchored: false` と `valid: false` に
   * だけ反映する (未知 keyId の署名 cp と同じ扱い)。`errorMessage` には `reason` が入る。
   */
  rootAnchorFailure?: RootAnchorFailure;
  /**
   * token の署名は検証できたが、鍵の環境を信頼しなかったので root をアンカーに数えなかった (#321)。
   * `rootAnchorFailure` と違い `valid` / `integrityValid` は落とさない (token の無い proof と同じ扱い)。
   * 署名 cp の側は `signedCheckpoints.untrustedKeys` に出る。
   */
  rootAnchorUntrustedKey?: UntrustedEnvironmentKey;
  /**
   * `sessionStartToken` の sessionId と署名 cp の sessionId が食い違ったか (spec §6.3 / ADR-0017)。
   * true = 別セッションのトークンを流用した proof。`valid` には既に反映済みだが、UI が
   * 「どの層が落ちたか」を chain ではなく時刻アンカー層として提示できるよう独立に返す
   * (chain に畳み込むと「改ざんされた」と誤って告発する — #211)。
   */
  sessionTokenMismatch?: boolean;
}

/**
 * 検証モード。
 * - fast: PoSW 再計算をスキップ。chain integrity / content replay / metadata / signed checkpoint は実施。
 *   PoSW の値と proof の一貫性は見るが、反復を実際に計算したかは確かめない (docs/system-spec.md §8.2)
 * - audit: fast + 決定的 PoSW サンプリング (現実装は full と同等のプレースホルダ)
 * - full: 全 PoSW 再計算を含む完全検証
 */
export type VerificationMode = 'fast' | 'audit' | 'full';

/**
 * `verifyProofFile` の options (shared の内部。index から公開しない = #1034)。受理ポリシー (#296 / ADR-0043) の 4 要件
 * (`requireRootAnchor` / `requireAnchorDensity` / `requireSignedCheckpoints` / `requireTerminalAnchor`) は
 * `AcceptancePolicy` から受ける。どれも既定 false で、違反は `policy.violations` に出て `valid` だけを落とす
 * (`integrityValid` は落とさない)。
 */
export interface VerifyProofFileOptions extends AcceptancePolicy {
  mode?: VerificationMode;
  /** 公開鍵レジストリ (テスト/CLI から注入) */
  signedCheckpointKeyRegistry?: readonly CheckpointPublicKey[];
  /**
   * 時刻証拠 (sessionStartToken・署名 cp) に数える鍵の環境 (#321)。既定は
   * `DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS` (production と development)。staging と beta を足すのは
   * verify-cli の `--allow-staging-keys` / `--allow-beta-keys` と、staging 用 / beta 用にビルドした verify だけ
   * (`trustedCheckpointKeyEnvironments({ allowStaging, allowBeta })`)。範囲の外の鍵の証拠は「無い」ものとして扱い、
   * 整合性と `valid` は落とさない。
   */
  trustedKeyEnvironments?: readonly CheckpointKeyEnvironment[];
  /**
   * exam 束縛が実際に検証済みか (#131)。内部のオプションで、渡すのは仕様別の入口
   * (`specs/legacyTypingProof.ts` の `verifyLegacyTypingProof`) だけ。入口は自分で `verifyExamBinding`
   * (署名→packageHash→root→内容ハッシュ) を走らせ、合格したときのみ true を渡す。呼び出し側の申告を
   * そのまま流す口は無い (ADR-0054 §1。#1034 で `verifyProofFile` ごと index から外した)。
   * `requireRootAnchor` の exam 免除はこのフラグに基づく — `proof.exam` の**存在だけ**では免除しない
   * (架空の exam ブロックを付けるだけで gate を回避できてしまうため。ADR-0020「自己申告を判定に昇格させない」)。
   */
  examBindingVerified?: boolean;
  /** 中断 (#1060)。仕様別の入口が `signal` を渡されたときだけ渡す */
  gate?: AbortGate;
}

/**
 * PoSW (Proof of Sequential Work) statistics
 */
export interface PoswStats {
  /** Number of PoSW events */
  count: number;
  /** Average compute time in milliseconds */
  avgTimeMs: number;
  /** Total compute time in milliseconds */
  totalTimeMs: number;
  /** Iterations per PoSW */
  iterations: number;
}

/**
 * Progress callback for verification
 */
export type VerificationProgressCallback = (current: number, total: number) => void;

export interface VerifyInitialHashRootOptions {
  /** セッション開始トークン (ADR-0017) の署名検証に使う公開鍵 registry */
  signedCheckpointKeyRegistry?: readonly CheckpointPublicKey[];
  /**
   * root のアンカーに数える鍵の環境 (#321)。既定は `DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS`
   * (production と development)。範囲の外の鍵の token は、署名が正しくても root をアンカーしない。
   */
  trustedKeyEnvironments?: readonly CheckpointKeyEnvironment[];
}

/**
 * セッション開始トークンを検証できなかった理由の分類 (#329)。
 * - `token-unknown-key`: token の keyId がこの検証器の registry に無い (registry が古い可能性)
 * - `token-invalid`: 署名不正・形式違反・鍵の有効期間外など、token 自体を信頼できない
 * - `token-fingerprint-mismatch`: token が proof とは別の端末 (fingerprintHash) 向けに発行されている
 */
export type RootAnchorFailureCode = 'token-unknown-key' | 'token-invalid' | 'token-fingerprint-mismatch';

/**
 * root は serverNonce 込みの式で自己整合している (= 内容の改ざんではない) が、その serverNonce を
 * 運ぶ token を検証できなかったこと (#329)。開始時刻の根拠が無いだけなので、整合性ではなく
 * 時刻アンカー層の失敗として扱う。
 */
export interface RootAnchorFailure {
  code: RootAnchorFailureCode;
  /** 表示用の理由 (英語)。`keyId` を含みうる (proof 由来なので表示層で無害化する)。 */
  reason: string;
  /** token の keyId (proof 由来)。 */
  keyId?: string;
}

export interface VerifyInitialHashRootResult {
  valid: boolean;
  reason?: string;
  computedInitialHash?: string;
  expectedInitialHash?: string;
  /**
   * root がサーバアンカーされているか (ADR-0017)。casual/class で**検証済みの** `sessionStartToken` が
   * serverNonce 込みで root を成立させたとき true。exam / 旧 proof / オフライン劣化、および token を
   * 検証できなかった場合 (`anchorFailure`) は false。
   * (exam は独自の T0 束縛を持つため、warning 判定では `proof.exam` を別途考慮すること。)
   */
  rootAnchored: boolean;
  /**
   * `valid: true` のときだけ付く (#329)。root は token の serverNonce で自己整合しているが、token を
   * 検証できなかった。`valid: false` (root 不一致 = 改ざん) のときは付かない。
   */
  anchorFailure?: RootAnchorFailure;
  /**
   * token の署名は registry の鍵で検証できたが、その鍵の環境を信頼しなかった (#321。既定では staging)。
   * `rootAnchored: false` になるが、改ざんでも検証の失敗でもないので `anchorFailure` は付けず、
   * `valid` も落とさない (token の無い proof と同じ扱い)。
   */
  untrustedTokenKey?: UntrustedEnvironmentKey;
}

/**
 * token を検証できなかった理由の書き出し (#329)。root は自己整合しているので「改ざんではない」ことを
 * 先頭に置く。verify-cli は理由を 200 文字で切り詰めて出す (`safe()`) ので、要点を前に寄せて短く保つ。
 */
const UNTRUSTED_TOKEN_PREFIX = 'Start time unanchored (not content tampering): ';

/**
 * token の検証失敗を `RootAnchorFailure` に落とす (#329)。
 * registry が古い可能性を示唆するのは未知の keyId のときだけ (署名不正は鍵を知っていて合わないので)。
 */
function describeTokenFailure(tokenResult: SessionStartTokenVerificationResult, keyId: string): RootAnchorFailure {
  if (tokenResult.unknownKey) {
    return {
      code: 'token-unknown-key',
      keyId,
      reason:
        `${UNTRUSTED_TOKEN_PREFIX}session start token key ${keyId} is not in this verifier's registry ` +
        '(registry may be outdated: update verify-cli / verify)',
    };
  }
  return {
    code: 'token-invalid',
    keyId,
    reason: `${UNTRUSTED_TOKEN_PREFIX}session start token could not be verified (${tokenResult.reason ?? 'unknown'})`,
  };
}

/**
 * Verify that the hash chain starts from the exported fingerprint and nonce.
 *
 * root 式は proof の種別で分岐する:
 * - exam (ADR-0006): SHA-256(fingerprintHash ‖ nonce ‖ packageHash ‖ startToken [‖ problemContentHash])
 * - anchored casual/class (ADR-0017, `sessionStartToken` あり): SHA-256(fingerprintHash ‖ nonce ‖ serverNonce)
 *   かつトークンの ECDSA を registry で検証 (registry-only = C1)
 * - 従来 casual/class: SHA-256(fingerprintHash ‖ nonce)
 */
export async function verifyInitialHashRoot(
  proof: Pick<ExportedProof, 'typingProofData' | 'proof' | 'fingerprint' | 'exam' | 'sessionStartToken'>,
  options: VerifyInitialHashRootOptions = {}
): Promise<VerifyInitialHashRootResult> {
  const fingerprintHash = proof.fingerprint?.hash;
  const fingerprintComponents = proof.fingerprint?.components;
  const proofData = proof.typingProofData;

  if (!fingerprintHash || !fingerprintComponents) {
    return { valid: false, reason: 'Fingerprint data is missing', rootAnchored: false };
  }

  if (proofData.deviceId !== fingerprintHash) {
    return { valid: false, reason: 'Proof deviceId does not match fingerprint hash', rootAnchored: false };
  }

  const fingerprintHashCandidates = new Set<string>([
    await computeHash(JSON.stringify(fingerprintComponents, null, 0)),
    await computeHash(deterministicStringify(fingerprintComponents)),
  ]);

  if (!fingerprintHashCandidates.has(fingerprintHash)) {
    return { valid: false, reason: 'Fingerprint components do not match fingerprint hash', rootAnchored: false };
  }

  const nonce = proofData.initialHashNonce;
  if (!nonce || !/^[0-9a-f]{64}$/i.test(nonce)) {
    return { valid: false, reason: 'Initial hash nonce is missing or invalid', rootAnchored: false };
  }

  const expectedInitialHash = proofData.initialEventChainHash;
  if (!expectedInitialHash) {
    return { valid: false, reason: 'Initial event chain hash is missing', rootAnchored: false };
  }

  // root 式を分岐して期待値を計算する。
  let computedInitialHash: string;
  let rootAnchored = false;
  let anchorFailure: RootAnchorFailure | undefined;
  let untrustedTokenKey: UntrustedEnvironmentKey | undefined;
  let rootMismatchReason: string;

  if (proof.exam) {
    // 試験モード: root に packageHash と startToken を束ねる (ADR-0006 §3)。
    // package 自体の署名・復号・内容ハッシュ照合は verifyExamBinding が担う。ここでは
    // proof 自己完結で「root が宣言された packageHash + startToken (v2 は + problemContentHash)
    // から計算されている」ことだけ確認する。v2 = N問バンドル (ADR-0012 B-2)、それ以外は v1。
    computedInitialHash = await computeExamChainRoot(
      fingerprintHash,
      nonce,
      proof.exam.packageHash,
      proof.exam.startToken,
      proof.exam.rootBinding === EXAM_ROOT_BINDING_V2 ? proof.exam.problemContentHash : undefined
    );
    rootMismatchReason =
      'Initial event chain hash does not match exam binding (fingerprint, nonce, packageHash, startToken)';
  } else if (proof.sessionStartToken) {
    // ADR-0017: セッション開始トークンの serverNonce で root をサーバアンカーする。
    // トークンの ECDSA を registry で検証 (未登録 keyId は信頼しない = 自己署名トークンでアンカーを名乗らせない)。
    const token = proof.sessionStartToken;
    const registry = options.signedCheckpointKeyRegistry ?? CHECKPOINT_PUBLIC_KEYS;
    const tokenResult = await verifySessionStartToken(token, registry);
    // #329: token を検証できなくても、それだけで改ざんとはしない。root が token の serverNonce 込みの式で
    // 自己整合していれば内容は無傷で、欠けているのは開始時刻の根拠だけ (未知 keyId の署名 cp と同じ扱い)。
    // root が合わなければ下の照合で従来どおり valid:false (改ざん) になる。token を剥がして逃げる道は無い:
    // token の無い proof は serverNonce を含まない別の式 (fp ‖ nonce) で照合される。
    if (!tokenResult.valid) {
      anchorFailure = describeTokenFailure(tokenResult, token.keyId);
    } else if (token.payload.fingerprintHash !== fingerprintHash) {
      // トークンの fingerprintHash が proof の fingerprint と一致すること (端末束縛)。
      anchorFailure = {
        code: 'token-fingerprint-mismatch',
        keyId: token.keyId,
        reason: `${UNTRUSTED_TOKEN_PREFIX}session start token fingerprintHash does not match proof fingerprint (issued for another device)`,
      };
    }
    // #321: 署名が正しい token でも、信頼しない環境 (既定では staging) の鍵なら root のアンカーに数えない。
    // 失敗 (anchorFailure) ではなく「アンカーの証拠が無い」側に倒す。署名が壊れた token は上で失敗のまま。
    const trustedKeyEnvironments = options.trustedKeyEnvironments ?? DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS;
    if (
      anchorFailure === undefined &&
      !isCheckpointKeyEnvironmentTrusted(tokenResult.environment, trustedKeyEnvironments)
    ) {
      // 署名が通った token の keyId は registry のエントリと一致している。環境の無いエントリは信頼しない (fail-closed)
      const keyId = token.keyId;
      untrustedTokenKey =
        tokenResult.environment === undefined ? { keyId } : { keyId, environment: tokenResult.environment };
    }
    computedInitialHash = await computeAnchoredChainRoot(fingerprintHash, nonce, token.payload.serverNonce);
    rootAnchored = anchorFailure === undefined && untrustedTokenKey === undefined;
    rootMismatchReason =
      'Initial event chain hash does not match server-anchored root (fingerprint, nonce, serverNonce)';
  } else {
    // 従来 casual/class: server アンカーなし。
    computedInitialHash = await computeHash(fingerprintHash + nonce);
    rootMismatchReason = 'Initial event chain hash does not match fingerprint and nonce';
  }

  if (computedInitialHash !== expectedInitialHash) {
    return {
      valid: false,
      reason: rootMismatchReason,
      computedInitialHash,
      expectedInitialHash,
      rootAnchored: false,
    };
  }

  const rootUsedByEvents = proof.proof.events[0]?.previousHash ?? proof.proof.finalHash;
  if (rootUsedByEvents !== expectedInitialHash) {
    return {
      valid: false,
      reason: 'First event does not start from the declared initial chain hash',
      computedInitialHash: rootUsedByEvents ?? undefined,
      expectedInitialHash,
      rootAnchored: false,
    };
  }

  if (anchorFailure) {
    return { valid: true, computedInitialHash, expectedInitialHash, rootAnchored, anchorFailure };
  }
  if (untrustedTokenKey) {
    return { valid: true, computedInitialHash, expectedInitialHash, rootAnchored, untrustedTokenKey };
  }
  return { valid: true, computedInitialHash, expectedInitialHash, rootAnchored };
}

function firstMismatchIndex(left: string, right: string): number {
  const length = Math.min(left.length, right.length);
  for (let i = 0; i < length; i++) {
    if (left[i] !== right[i]) return i;
  }
  return length;
}

/**
 * Replay content-affecting events and compare them with the exported final content.
 */
export function verifyContentReplay(events: StoredEvent[], finalContent: string): ContentReplayVerificationResult {
  return runToEnd(contentReplaySteps(events, finalContent));
}

/** `verifyContentReplay` の本体。1 件ごとに仕事量を `yield` する (中断できる検証が `runSteps` で進める。#1060) */
export function* contentReplaySteps(
  events: StoredEvent[],
  finalContent: string
): Generator<number, ContentReplayVerificationResult> {
  let content = '';

  for (let i = 0; i < events.length; i++) {
    yield 1;
    const event = events[i];
    if (!event) continue;

    if (event.type === 'templateInjection') {
      if (!isTemplateInjectionData(event.data)) {
        return { valid: false, reason: `Invalid template injection data at event ${i}`, errorAt: i };
      }
      content = event.data.content;
      continue;
    }

    if (event.type === 'contentSnapshot') {
      if (typeof event.data !== 'string') {
        return { valid: false, reason: `Invalid content snapshot data at event ${i}`, errorAt: i };
      }
      content = event.data;
      continue;
    }

    if (event.type !== 'contentChange') {
      continue;
    }

    if (event.inputType === 'insertFromInternalPaste' && event.rangeOffset == null) {
      continue;
    }

    if (typeof event.data !== 'string') {
      return { valid: false, reason: `Invalid content change data at event ${i}`, errorAt: i };
    }

    const offset = offsetFromRange(content, event);
    const rangeLength = event.rangeLength ?? 0;
    if (offset === null || rangeLength < 0 || offset < 0 || offset + rangeLength > content.length) {
      return { valid: false, reason: `Content change range is out of bounds at event ${i}`, errorAt: i };
    }

    content = content.slice(0, offset) + event.data + content.slice(offset + rangeLength);
  }

  if (content !== finalContent) {
    return {
      valid: false,
      reason: 'Replayed content does not match exported final content',
      reconstructedContent: content,
      mismatchIndex: firstMismatchIndex(content, finalContent),
    };
  }

  return { valid: true, reconstructedContent: content };
}

/**
 * Compare the verified terminal chain hash with all exported final hash fields.
 */
export function verifyFinalChainHash(
  proof: Pick<ExportedProof, 'typingProofData' | 'proof'>,
  computedFinalHash?: string
): { valid: boolean; reason?: string; computedFinalHash?: string; expectedFinalHash?: string | null } {
  const events = proof.proof.events;
  const finalHash =
    computedFinalHash ?? (events.length === 0 ? (proof.typingProofData.initialEventChainHash ?? undefined) : undefined);

  if (!finalHash) {
    return { valid: false, reason: 'Computed final chain hash is missing' };
  }

  if (proof.proof.finalHash !== finalHash) {
    return {
      valid: false,
      reason: 'Signature final hash does not match verified chain hash',
      computedFinalHash: finalHash,
      expectedFinalHash: proof.proof.finalHash,
    };
  }

  if (proof.typingProofData.finalEventChainHash !== finalHash) {
    return {
      valid: false,
      reason: 'Typing proof final chain hash does not match verified chain hash',
      computedFinalHash: finalHash,
      expectedFinalHash: proof.typingProofData.finalEventChainHash,
    };
  }

  return { valid: true, computedFinalHash: finalHash, expectedFinalHash: finalHash };
}

/** イベント配列の構造検証結果 (#221) */
export interface EventArrayStructureResult {
  valid: boolean;
  reason?: string;
  /** 最初に構造違反が見つかった要素の index。配列そのものが不正なときは undefined */
  errorAt?: number;
}

/**
 * `proof.proof.events` の各要素が構造的に `EventHashData` であることを検証する (#221)。
 *
 * 走査側 (`verifyChain` / `recomputeProofMetadata` / `verifyContentReplay`) は防御的に
 * `if (!event) continue;` で falsy 要素を飛ばす一方、`totalEvents` は `events.length` で
 * 数える。この非対称のせいで、正規 proof の末尾に `null` を積んで `metadata.totalEvents`
 * と `typingProofHash` を再計算するだけで、チェーン整合 (sequence / previousHash /
 * finalHash / 署名 cp) を保ったまま totalEvents を水増しできた。さらに末尾が `null` だと
 * `totalTypingTime` の再計算が 0 に落ちて `claimed < recomputed` 検査も無力化する。
 *
 * そこで「数える対象」と「走査される対象」が必ず一致するよう、再カウント (docs/system-spec.md
 * §7 の Layer 1) の**手前**で構造を検査して弾く。検査は最低限のフィールド
 * (sequence / timestamp / type / previousHash / inputType / posw) に留め、proof フォーマット自体は
 * 変えない — 正規に export された proof は 1.0.0 の頃から
 * これらを常に持つため、既存 proof の検証性は変わらない。
 */
export function verifyEventArrayStructure(events: unknown): EventArrayStructureResult {
  return checkEventArrayStructure(events, true);
}

/**
 * PoSW を持たない仕様 (typing-proof@2。system-spec §4.12) のイベント配列の構造検査。`posw` を見ないこと以外は
 * `verifyEventArrayStructure` と同じ。`posw` を持つイベントは、ここではなく event の hash の計算が拒否する。
 */
export function verifyEventArrayStructureWithoutPosw(events: unknown): EventArrayStructureResult {
  return checkEventArrayStructure(events, false);
}

function checkEventArrayStructure(events: unknown, requirePosw: boolean): EventArrayStructureResult {
  if (!Array.isArray(events)) {
    return { valid: false, reason: 'Proof events is not an array' };
  }

  for (let i = 0; i < events.length; i++) {
    const event: unknown = events[i];

    if (typeof event !== 'object' || event === null || Array.isArray(event)) {
      return { valid: false, reason: `Invalid event structure at event ${i}: expected an object`, errorAt: i };
    }

    const candidate = event as Record<string, unknown>;

    if (typeof candidate.sequence !== 'number' || !Number.isFinite(candidate.sequence)) {
      return {
        valid: false,
        reason: `Invalid event structure at event ${i}: sequence must be a finite number`,
        errorAt: i,
      };
    }

    if (typeof candidate.timestamp !== 'number' || !Number.isFinite(candidate.timestamp)) {
      return {
        valid: false,
        reason: `Invalid event structure at event ${i}: timestamp must be a finite number`,
        errorAt: i,
      };
    }

    if (typeof candidate.type !== 'string') {
      return { valid: false, reason: `Invalid event structure at event ${i}: type must be a string`, errorAt: i };
    }

    if (typeof candidate.previousHash !== 'string' && candidate.previousHash !== null) {
      return {
        valid: false,
        reason: `Invalid event structure at event ${i}: previousHash must be a string or null`,
        errorAt: i,
      };
    }

    // 再カウントは `inputType?.startsWith('delete')` で数えるので、文字列でも null でもない値は
    // 結論を返さず throw させる (#678)。欠落 (旧イベント) と null は正規の proof に現れるので通す
    const inputType = candidate.inputType;
    if (inputType !== undefined && inputType !== null && typeof inputType !== 'string') {
      return {
        valid: false,
        reason: `Invalid event structure at event ${i}: inputType must be a string or null`,
        errorAt: i,
      };
    }

    const posw = candidate.posw;
    if (requirePosw && (typeof posw !== 'object' || posw === null || Array.isArray(posw))) {
      return { valid: false, reason: `Invalid event structure at event ${i}: posw must be an object`, errorAt: i };
    }

    if (hasOwnProtoKey(candidate)) {
      return {
        valid: false,
        reason: `Invalid event structure at event ${i}: own property "__proto__" is not allowed`,
        errorAt: i,
      };
    }
  }

  return { valid: true };
}

/**
 * `value` 配下 (入れ子のオブジェクト・配列の中を含む) に own property の `__proto__` があるか (#417)。
 *
 * `deterministicStringify` (utils/hashUtils.ts) は `sorted['__proto__'] = …` で prototype を
 * 差し替えてしまい、own property として残らない。そのため `JSON.parse` で作った `__proto__` キーは
 * ハッシュに影響せず、足しても `valid: true` のままになる (malleability)。`constructor` /
 * `prototype` は落ちずにハッシュへ入るので対象にしない。
 * 深い入れ子でスタックを使い切らないよう、明示的なスタックで走査する。
 */
function hasOwnProtoKey(value: unknown): boolean {
  const seen = new WeakSet<object>();
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current !== 'object' || current === null || seen.has(current)) continue;
    seen.add(current);
    if (Object.hasOwn(current, '__proto__')) return true;
    for (const child of Object.values(current)) stack.push(child);
  }
  return false;
}

/**
 * 構造検証で弾いたときに返す再計算メタデータ。再計算そのものを行わないのでゼロ埋めする
 * (呼び出し側は `valid: false` の `reason` を見る)。呼び出しごとに新しい object を返す。
 */
const uncountedMetadata = (): ProofMetadata => ({
  totalEvents: 0,
  pasteEvents: 0,
  internalPasteEvents: 0,
  dropEvents: 0,
  insertEvents: 0,
  deleteEvents: 0,
  bulkInsertEvents: 0,
  totalTypingTime: 0,
  averageTypingSpeed: 0,
});

function* recomputeProofMetadata(events: StoredEvent[]): Generator<number, ProofMetadataVerificationResult> {
  let pasteEvents = 0;
  let internalPasteEvents = 0;
  let dropEvents = 0;
  let insertEvents = 0;
  let deleteEvents = 0;

  for (const event of events) {
    if (!event) continue;

    if (event.inputType === 'insertFromPaste') pasteEvents++;
    if (event.inputType === 'insertFromInternalPaste') internalPasteEvents++;
    if (event.inputType === 'insertFromDrop') dropEvents++;
    if (event.type === 'contentChange' && event.data) insertEvents++;
    if (event.inputType?.startsWith('delete')) deleteEvents++;
  }

  // isPureTyping (advisory) の判定は structuralEdit の単一定義に委譲する (#235)。export 側の
  // 自己申告 (`TypingProof.generateTypingProofHash`) も同じ関数を使うため、proof に焼かれる
  // 申告値と採点側の結論が食い違わない。`suspiciousBulkInsertEventIndexes` (= 申告メタデータ
  // 照合に使う bulkInsertEvents の再計算値) の定義は従来どおりで、後方互換は保たれる。
  const pureTyping = yield* pureTypingSteps(events);
  const { suspiciousBulkInsertEventIndexes, divergentContentSnapshotEventIndexes } = pureTyping;

  const totalTypingTime = events[events.length - 1]?.timestamp ?? 0;
  const averageTypingSpeed = totalTypingTime > 0 ? Math.round((insertEvents / (totalTypingTime / 60000)) * 10) / 10 : 0;

  const recomputedMetadata = {
    totalEvents: events.length,
    pasteEvents,
    internalPasteEvents,
    dropEvents,
    insertEvents,
    deleteEvents,
    bulkInsertEvents: suspiciousBulkInsertEventIndexes.length,
    totalTypingTime,
    averageTypingSpeed,
  };

  return {
    valid: true,
    isPureTyping: pureTyping.isPureTyping,
    recomputedMetadata,
    suspiciousBulkInsertEventIndexes,
    divergentContentSnapshotEventIndexes,
  };
}

/**
 * Recompute proof metadata from events and compare self-reported counts.
 *
 * 再カウントの前に `verifyEventArrayStructure` で events の構造を検査する (#221)。
 * verify (web) の verificationWorker と verify-cli (`verifyProofFile` 経由) は
 * どちらも必ず本関数を通るため、構造検証はここ 1 箇所で両経路に効く。
 */
export function verifyProofMetadata(proofData: ProofData, events: StoredEvent[]): ProofMetadataVerificationResult {
  return runToEnd(proofMetadataSteps(proofData, events));
}

/**
 * `verifyProofMetadata` の本体。1 件ごとに仕事量を `yield` する (中断できる検証が `runSteps` で進める。#1060)。
 * `checkStructure` は、再カウントの前に通す events の構造検査 (PoSW を持たない仕様だけが差し替える)。
 */
export function* proofMetadataSteps(
  proofData: ProofData,
  events: StoredEvent[],
  checkStructure: (events: unknown) => EventArrayStructureResult = verifyEventArrayStructure
): Generator<number, ProofMetadataVerificationResult> {
  const structure = checkStructure(events);
  if (!structure.valid) {
    return {
      valid: false,
      reason: structure.reason,
      isPureTyping: false,
      recomputedMetadata: uncountedMetadata(),
      suspiciousBulkInsertEventIndexes: [],
      divergentContentSnapshotEventIndexes: [],
    };
  }

  const result = yield* recomputeProofMetadata(events);
  const claimed = proofData.metadata;
  const recomputed = result.recomputedMetadata;
  const countKeys = [
    'totalEvents',
    'pasteEvents',
    'internalPasteEvents',
    'dropEvents',
    'insertEvents',
    'deleteEvents',
  ] as const;

  for (const key of countKeys) {
    if (claimed[key] !== recomputed[key]) {
      return {
        ...result,
        valid: false,
        reason: `Proof metadata mismatch for ${key}: expected ${recomputed[key]}, got ${claimed[key]}`,
      };
    }
  }

  if ((claimed.bulkInsertEvents ?? 0) !== (recomputed.bulkInsertEvents ?? 0)) {
    return {
      ...result,
      valid: false,
      reason: `Proof metadata mismatch for bulkInsertEvents: expected ${recomputed.bulkInsertEvents ?? 0}, got ${claimed.bulkInsertEvents ?? 0}`,
    };
  }

  if (claimed.totalTypingTime < recomputed.totalTypingTime) {
    return {
      ...result,
      valid: false,
      reason: 'Proof metadata totalTypingTime is shorter than the event timeline',
    };
  }

  return result;
}

/**
 * Verify that exported checkpoints match the fully verified event list.
 * Checkpoints are not a substitute for full verification because they are
 * exported with the proof and are not independently signed.
 */
export async function verifyCheckpoints(
  events: StoredEvent[],
  checkpoints?: ExportedProof['checkpoints'],
  gate?: AbortGate
): Promise<{ valid: boolean; reason?: string; errorAt?: number }> {
  if (!checkpoints || checkpoints.length === 0) {
    return { valid: true };
  }

  let lastIndex = -1;
  for (const checkpoint of checkpoints) {
    if (gate) await gate.step();
    if (!Number.isInteger(checkpoint.eventIndex) || checkpoint.eventIndex <= lastIndex) {
      return {
        valid: false,
        reason: `Checkpoint index is invalid or unsorted at event ${checkpoint.eventIndex}`,
        errorAt: checkpoint.eventIndex,
      };
    }

    const event = events[checkpoint.eventIndex];
    if (!event) {
      return {
        valid: false,
        reason: `Checkpoint points to missing event ${checkpoint.eventIndex}`,
        errorAt: checkpoint.eventIndex,
      };
    }

    if (checkpoint.hash !== event.hash) {
      return {
        valid: false,
        reason: `Checkpoint hash mismatch at event ${checkpoint.eventIndex}`,
        errorAt: checkpoint.eventIndex,
      };
    }

    if (checkpoint.timestamp !== event.timestamp) {
      return {
        valid: false,
        reason: `Checkpoint timestamp mismatch at event ${checkpoint.eventIndex}`,
        errorAt: checkpoint.eventIndex,
      };
    }

    const expectedContentHash = event.data
      ? await computeHash(typeof event.data === 'string' ? event.data : JSON.stringify(event.data))
      : '';

    if (checkpoint.contentHash !== expectedContentHash) {
      return {
        valid: false,
        reason: `Checkpoint content hash mismatch at event ${checkpoint.eventIndex}`,
        errorAt: checkpoint.eventIndex,
      };
    }

    lastIndex = checkpoint.eventIndex;
  }

  return { valid: true };
}

/**
 * Verify PoSW (Proof of Sequential Work)
 *
 * 反復は同期 SHA-256 (`iterateSha256HexSync`) で計算する (#267)。記録側の
 * `await computeHash` 反復と出力は同一で、1 反復ごとの Promise オーバーヘッドだけを省く。
 * シグネチャは async のまま据え置き、`verifyChain` は event ごとに await を挟むので
 * 進捗コールバックは従来どおり動く。
 */
export async function verifyPoSW(previousHash: string, eventDataString: string, posw: PoSWData): Promise<boolean> {
  if (posw.iterations !== POSW_ITERATIONS) {
    return false;
  }

  return iterateSha256HexSync(previousHash + eventDataString + posw.nonce, posw.iterations) === posw.intermediateHash;
}

/**
 * Verify typing proof hash (metadata)
 *
 * 最終コンテンツのハッシュと `typingProofHash` の照合だけを行う内部関数 (`verifyProofFile` 専用)。
 * isPureTyping はここでは判定しない (判定の定義は `verifyProofMetadata` → `evaluatePureTyping` の 1 つだけ)。
 */
async function verifyTypingProofHash(
  typingProofHash: string,
  proofData: ProofData,
  finalContent: string
): Promise<{ valid: boolean }> {
  const computedContentHash = await computeHash(finalContent);

  if (computedContentHash !== proofData.finalContentHash) {
    return { valid: false };
  }

  const proofString = JSON.stringify(proofData);
  const computedProofHash = await computeHash(proofString);

  if (computedProofHash !== typingProofHash) {
    return { valid: false };
  }

  return { valid: true };
}

/**
 * イベントのうち **ハッシュ (PoSW 入力と `event.hash`) の計算に入るフィールド** (posw を除く) を取り出す。
 *
 * これが「署名対象の事実」の単一定義 (#328)。チェーン検証 (`verifyChain`) と、分析層が入力を
 * 署名対象だけに絞る射影 (`projectProofToHashedEvents`) の両方がここを通る。`description` /
 * `insertLength` / `selectedText` などの派生フィールドはハッシュに入らず、proof.json を
 * 書き換えても検証が通ってしまうので、判断の根拠にしてはならない。
 *
 * 検証結果がビット単位で変わらないよう、値の加工 (`?? null` 等) は一切しない。
 * フィールドを足す・変えるなら記録側 (`TypingProof.recordEvent`) と同時に。
 */
export function pickHashedEventFields(event: EventHashData): Omit<EventHashData, 'posw'> {
  return {
    sequence: event.sequence,
    timestamp: event.timestamp,
    type: event.type,
    inputType: event.inputType,
    data: event.data,
    rangeOffset: event.rangeOffset,
    rangeLength: event.rangeLength,
    range: event.range,
    previousHash: event.previousHash,
  };
}

/**
 * Verify hash chain with PoSW
 *
 * `options.skipPosw: true` で PoSW 反復再計算をスキップする。
 * iterations 値の整合性チェックと hash 連鎖検証は引き続き行う。
 * `options.gate` は中断 (#1060)。中断した後は `onProgress` を呼ばずに `signal.reason` で reject する。
 */
export async function verifyChain(
  events: StoredEvent[],
  onProgress?: VerificationProgressCallback,
  options: { skipPosw?: boolean; gate?: AbortGate } = {}
): Promise<VerificationResult> {
  let hash = events[0]?.previousHash ?? null;
  let lastTimestamp = -Infinity;
  const total = events.length;
  const cost = options.skipPosw ? 1 : poswCost(POSW_ITERATIONS);

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    if (!event) continue;

    // Sequence check
    if (event.sequence !== i) {
      return {
        valid: false,
        errorAt: i,
        failure: 'sequence-mismatch',
        message: `Sequence mismatch at event ${i}: expected ${i}, got ${event.sequence}`,
        event,
      };
    }

    // Timestamp check
    if (event.timestamp < lastTimestamp) {
      return {
        valid: false,
        errorAt: i,
        failure: 'timestamp-regression',
        message: `Timestamp violation at event ${i}`,
        event,
      };
    }
    lastTimestamp = event.timestamp;

    // Previous hash check
    if (event.previousHash !== hash) {
      return {
        valid: false,
        errorAt: i,
        failure: 'previous-hash-mismatch',
        message: `Previous hash mismatch at event ${i}`,
        event,
      };
    }

    // Build event data for PoSW verification
    const eventDataWithoutPoSW = pickHashedEventFields(event);

    // PoSW verification
    if (event.posw.iterations !== POSW_ITERATIONS) {
      return {
        valid: false,
        errorAt: i,
        failure: 'posw-iterations-mismatch',
        message: `PoSW iterations mismatch at event ${i}: expected ${POSW_ITERATIONS}, got ${event.posw.iterations}`,
        event,
      };
    }

    if (!options.skipPosw) {
      const eventDataStringForPoSW = deterministicStringify(eventDataWithoutPoSW);
      const poswValid = await verifyPoSW(hash ?? '', eventDataStringForPoSW, event.posw);

      if (!poswValid) {
        return {
          valid: false,
          errorAt: i,
          failure: 'posw-mismatch',
          message: `PoSW verification failed at event ${i}`,
          event,
        };
      }
    }

    // Hash verification
    const eventData: EventHashData = {
      ...eventDataWithoutPoSW,
      posw: event.posw,
    };

    const eventString = deterministicStringify(eventData);
    const combinedData = hash + eventString;
    const computedHash = await computeHash(combinedData);

    if (computedHash !== event.hash) {
      return {
        valid: false,
        errorAt: i,
        failure: 'hash-mismatch',
        message: `Hash mismatch at event ${i}`,
        event,
        expectedHash: event.hash,
        computedHash,
      };
    }

    hash = event.hash;

    // ハッシュの計算を待つ間に中断されていれば、進捗を知らせない
    options.gate?.throwIfAborted();
    if (onProgress) {
      onProgress(i + 1, total);
    }
    if (options.gate) await options.gate.step(cost);
  }

  return {
    valid: true,
    message: options.skipPosw ? 'All hashes verified successfully (PoSW skipped)' : 'All hashes verified successfully',
    computedHash: hash ?? undefined,
  };
}

/**
 * Verify a complete proof file
 *
 * legacy 1.2.0 の検証器 (`specs/legacyTypingProof.ts` の `verifyLegacyTypingProof`) の中身で、shared の内部
 * (index から公開しない = #1034)。版の識別は仕様別の入口の registry (`identifyProofSpec`) が完全一致で行い、
 * 1.2.0 と識別した proof だけがここへ来るので、ここでは `proof.version` を見ない。
 *
 * `options.mode`:
 * - 'fast'  → PoSW 再計算をスキップ。chain/content/metadata/signed checkpoint は実施
 * - 'audit' → 現状は 'full' と同等 (将来: 決定的 PoSW サンプリングを追加)
 * - 'full'  → デフォルト。全 PoSW を再計算
 *
 * 注: 'fast' と 'full' の違いは `skipPosw` (`verifyChain` の `intermediateHash` 再計算) だけで、
 *     他の検査はモードに依らず同じ。ハッシュ・署名の対象 (イベントは `pickHashedEventFields` と
 *     `posw`、proof は `typingProofData` と root の入力、cp の照合値と署名 payload) を書き換えた
 *     proof はどちらのモードでも落ちる。対象外のフィールド (`description` などの派生フィールド・
 *     `proof.signature`・自己申告の `mode` など) は書き換えても落ちない。
 *     fast が保証しないのは PoSW の計算そのもの: 偽の PoSW のまま `event.hash` 以降と
 *     `typingProofHash` を作り直した proof は fast を通り、full だけが拒否する
 *     (docs/system-spec.md §8.1 / §8.2)。
 */
export async function verifyProofFile(
  proof: ProofFile,
  onProgress?: VerificationProgressCallback,
  options: VerifyProofFileOptions = {}
): Promise<FullVerificationResult> {
  const mode = options.mode ?? 'full';
  const skipPosw = mode === 'fast';
  const gate = options.gate;
  const events = proof.proof.events;

  // 1. Verify metadata
  let metadataValid = false;
  let rootValid = false;
  let rootAnchored = false;
  let rootAnchorFailure: RootAnchorFailure | undefined;
  let rootAnchorUntrustedKey: UntrustedEnvironmentKey | undefined;
  let isPureTyping = false;
  let metadataError: string | undefined;
  let eventMetadataResult: ProofMetadataVerificationResult | undefined;
  // metadataValid の内訳 (#809)。照合しなかったときは undefined のまま
  let typingProofHashValid: boolean | undefined;

  if (proof.typingProofHash && proof.typingProofData && proof.content !== undefined && proof.content !== null) {
    const metaResult = await verifyTypingProofHash(proof.typingProofHash, proof.typingProofData, proof.content);
    // ADR-0017: root の token 検証に署名鍵 registry を渡す (registry-only = C1)。
    const rootResult = await verifyInitialHashRoot(proof, {
      signedCheckpointKeyRegistry: options.signedCheckpointKeyRegistry,
      trustedKeyEnvironments: options.trustedKeyEnvironments,
    });
    eventMetadataResult = await runSteps(proofMetadataSteps(proof.typingProofData, events), gate);
    rootValid = rootResult.valid;
    rootAnchored = rootResult.rootAnchored;
    rootAnchorFailure = rootResult.anchorFailure;
    rootAnchorUntrustedKey = rootResult.untrustedTokenKey;
    typingProofHashValid = metaResult.valid;
    metadataValid = metaResult.valid && rootValid && eventMetadataResult.valid;
    metadataError = !metaResult.valid
      ? 'Typing proof hash does not match metadata (the proof may have been tampered with, or proof.json may have been reformatted or re-serialized, e.g. key order changed: pass proof.json exactly as exported)'
      : !rootResult.valid
        ? rootResult.reason
        : eventMetadataResult.reason;
    isPureTyping = eventMetadataResult.isPureTyping;
  } else {
    metadataError = 'Typing proof metadata is missing';
  }

  // 2. Verify hash chain (PoSW skipped in fast mode)
  const chainResult = await verifyChain(events, onProgress, { skipPosw, gate });
  const finalHashResult = chainResult.valid
    ? verifyFinalChainHash(proof, chainResult.computedHash)
    : { valid: false, reason: chainResult.message };
  const checkpointResult = await verifyCheckpoints(events, proof.checkpoints, gate);
  const contentResult =
    proof.content !== undefined && proof.content !== null
      ? await runSteps(contentReplaySteps(events, proof.content), gate)
      : { valid: false, reason: 'Final content is missing' };
  const chainValid = chainResult.valid && finalHashResult.valid && checkpointResult.valid && contentResult.valid;

  // 3. Verify signed checkpoints (mode independent; only affects "anchored" axis)
  //    密度は計量だけで、ここでは valid を落とさない (判定は受理ポリシー = 下の 5.)。
  //    post-hoc の照合の基点に token の issuedAt を使うのは、root が検証済みのときだけ (#320。未検証の token の
  //    issuedAt は書き換えられる)。
  const signedCheckpointResult = await verifyProofSignedCheckpoints(proof, {
    registry: options.signedCheckpointKeyRegistry,
    trustedKeyEnvironments: options.trustedKeyEnvironments,
    sessionAnchorIssuedAt: rootAnchored ? (proof.sessionStartToken?.payload.issuedAt ?? null) : null,
    gate,
  });

  // 4. ADR-0017: セッション開始トークンと署名 cp の sessionId 突合 (アンカーとチェーンの結びつき)。
  //    token の serverNonce は既に root に焼かれ root 一致で束縛済みだが、sessionId も一致を要求して
  //    「別セッションのトークンを流用」を弾く。署名 cp が無いときはスキップ (突合相手がない)。
  let tokenSessionMismatch: string | undefined;
  if (proof.sessionStartToken && rootValid) {
    const signedCp = (proof.checkpoints ?? []).find((cp) => cp.signature);
    const cpSessionId = signedCp?.signature?.payload.sessionId;
    if (cpSessionId && cpSessionId !== proof.sessionStartToken.payload.sessionId) {
      tokenSessionMismatch = 'Session start token sessionId does not match signed checkpoint sessionId';
    }
  }

  // signed checkpoint が存在しつつ無効なら全体も無効。存在しない (anchored=false) のは
  // 「補助情報が無い」だけで、tamper resistance は他レイヤで担保される。
  const signedCheckpointBlocks = signedCheckpointResult.anchored && !signedCheckpointResult.valid;

  // ポリシーを何も足さないときの結論 (#296)。
  const integrityValid =
    metadataValid && chainValid && !rootAnchorFailure && !signedCheckpointBlocks && !tokenSessionMismatch;

  // 5. 受理ポリシー (#296 / ADR-0043。root アンカー ADR-0017・密度 ADR-0016 を含む opt-in の要件)。
  //    整合性が落ちた proof では評価しない (改ざん proof の値で要件を語らない)。
  //    exam の root アンカー免除は「束縛が実際に検証済み」のときだけ (#131)。exam ブロックの存在だけで
  //    免除すると、架空の exam ブロック (root は exam 式で自己整合する) を付けるだけで要件を回避できる。
  const applied = normalizeAcceptancePolicy(options);
  const violations = integrityValid
    ? evaluateAcceptancePolicy(
        {
          rootAnchored,
          examExempt: !!proof.exam && options.examBindingVerified === true,
          isExam: !!proof.exam,
          signedCheckpoints: signedCheckpointResult,
        },
        applied
      )
    : [];

  // 整合性の理由を先に出す。整合性が通っていれば最初の違反の文言 (成功の文言を Error 行に出さない。#329)。
  const verificationError = !metadataValid
    ? metadataError
    : !chainResult.valid
      ? chainResult.message
      : !finalHashResult.valid
        ? finalHashResult.reason
        : !checkpointResult.valid
          ? checkpointResult.reason
          : !contentResult.valid
            ? contentResult.reason
            : rootAnchorFailure
              ? rootAnchorFailure.reason
              : tokenSessionMismatch
                ? tokenSessionMismatch
                : signedCheckpointBlocks
                  ? signedCheckpointResult.reason
                  : (violations[0]?.message ?? chainResult.message);

  return {
    valid: integrityValid && violations.length === 0,
    integrityValid,
    policy: { applied, evaluated: integrityValid, violations },
    metadataValid,
    typingProofHashValid,
    eventMetadataValid: eventMetadataResult?.valid,
    rootValid,
    rootAnchored,
    rootAnchorFailure,
    ...(rootAnchorUntrustedKey ? { rootAnchorUntrustedKey } : {}),
    chainValid,
    chainFailure: chainResult.failure,
    finalHashValid: finalHashResult.valid,
    contentValid: contentResult.valid,
    checkpointValid: checkpointResult.valid,
    isPureTyping,
    errorAt: chainResult.errorAt ?? checkpointResult.errorAt ?? signedCheckpointResult.errorAt,
    errorMessage: verificationError,
    poswSkipped: skipPosw,
    signedCheckpoints: signedCheckpointResult,
    sessionTokenMismatch: !!tokenSessionMismatch,
  };
}

/**
 * Calculate PoSW statistics from events
 * @param events - Array of stored events
 * @returns PoSW statistics or undefined if no PoSW data
 */
export function calculatePoswStats(events: StoredEvent[]): PoswStats | undefined {
  if (!events || events.length === 0) return undefined;

  let count = 0;
  let totalTimeMs = 0;
  let iterations = 0;

  for (const event of events) {
    if (event.posw) {
      count++;
      totalTimeMs += event.posw.computeTimeMs || 0;
      // Use the first event's iterations (should be consistent)
      if (iterations === 0) {
        iterations = event.posw.iterations || 0;
      }
    }
  }

  if (count === 0) return undefined;

  return {
    count,
    avgTimeMs: totalTimeMs / count,
    totalTimeMs,
    iterations,
  };
}
