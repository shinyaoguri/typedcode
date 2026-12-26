/**
 * workers の token と署名 cp の発行・照合のうち、仕様の版によらない部分 (#915)。
 *
 * 発行できる仕様の一覧・token の種類の判別・legacy と同じ入力 (`SessionStartInput` / `SignedCheckpointInput`) から payload の
 * 中身を組む関数・registry での検証の手順を持つ。`@2` の発行は `typingProofV2/issuance.ts` (#1142)。legacy の発行
 * (`createSessionStartToken` / `createSignedCheckpointEnvelope`) とは、#938 (#916 D6) で legacy の発行を撤去するまで併存する。
 */

import { findCheckpointPublicKey, type CheckpointPublicKey } from '../../checkpointKeys/index.js';
import { checkRegistryKeyValidityAt, registryKeyTrustStatus } from '../../checkpointKeys/keyValidity.js';
import type { SessionStartInput, SessionStartServerContext } from '../../sessionStartToken.js';
import type { SignedCheckpointInput, SignedCheckpointServerContext } from '../../signedCheckpoints.js';
import type { SessionStartTokenVerificationResult } from '../../types/sessionStartToken.js';
import type { SpecId } from '../types.js';
import { SPEC_VERSION_V2, TYPING_PROOF_SPEC_V2 } from '../typingProofV2/constants.js';
import { isPlainObjectV1 } from './canonical.js';
import { SESSION_TOKEN_KIND } from './constants.js';
import type { EnvelopeVerificationV1, SessionTokenContent, SignedCheckpointContent } from './payloads.js';
import { importVerifyKeyV1 } from './signatures.js';

/** legacy の proof (1.2.0) の仕様識別子。workers の `proofSpec` の省略時の値 (#938 で legacy の発行を撤去するまで) */
export const LEGACY_TYPING_PROOF_SPEC_ID = 'legacy-typing-proof@1.2.0' satisfies SpecId;

/**
 * workers が token と署名 cp を発行できる仕様。`/api/session/start` と `/api/checkpoint/sign` の
 * `proofSpec` の値域。legacy は #938 (#916 D6) で発行を撤去するまで残す。
 *
 * 検証器の登録 (`SpecId` / `REGISTERED_SPEC_IDS`) とは別の一覧だが、発行できる仕様はすべて検証器が読める (型とテストで縛る)。
 */
export const ISSUABLE_SPEC_IDS = [
  LEGACY_TYPING_PROOF_SPEC_ID,
  TYPING_PROOF_SPEC_V2,
] as const satisfies readonly SpecId[];
export type IssuableSpecId = (typeof ISSUABLE_SPEC_IDS)[number];

export function isIssuableSpecId(value: unknown): value is IssuableSpecId {
  return (ISSUABLE_SPEC_IDS as readonly unknown[]).includes(value);
}

/**
 * token の種類 (どの仕様の proof に組む token か) を payload の識別子で判別する。署名は見ない
 * (検証は種類ごとの検証器が持つ)。`kind: 'session-token'` なら `specVersion` と `proofSpec` の組が
 * `typing-proof@2` のものか、`kind` が違って `version: 1` なら legacy。どれにも当たらなければ null (`specVersion` と
 * `proofSpec` が食い違う token や、読まなくなった版 (`typing-proof@1`。#1403) の token を、どの仕様にも寄せない)。
 */
export function sessionTokenSpecOf(token: unknown): SpecId | null {
  if (!isPlainObjectV1(token) || !isPlainObjectV1(token.payload)) return null;
  const { kind, specVersion, proofSpec, version } = token.payload;
  if (kind === SESSION_TOKEN_KIND) {
    return specVersion === SPEC_VERSION_V2 && proofSpec === TYPING_PROOF_SPEC_V2 ? TYPING_PROOF_SPEC_V2 : null;
  }
  return version === 1 ? LEGACY_TYPING_PROOF_SPEC_ID : null;
}

/** token の payload のうち、識別子以外の項目を、legacy と同じ入力から組む (仕様の版によらない) */
export function sessionTokenContent(
  input: SessionStartInput,
  serverContext: SessionStartServerContext
): SessionTokenContent {
  return {
    sessionId: input.sessionId,
    serverNonce: serverContext.serverNonce,
    fingerprintHash: input.fingerprintHash,
    issuedAt: serverContext.issuedAt,
    turnstileVerified: serverContext.turnstileVerified,
    hostname: serverContext.hostname,
    action: serverContext.action,
  };
}

/** 署名 cp の payload のうち、識別子以外の項目を、legacy と同じ入力から組む (仕様の版によらない) */
export function signedCheckpointContent(
  input: SignedCheckpointInput,
  serverContext: SignedCheckpointServerContext
): SignedCheckpointContent {
  return {
    sessionId: input.sessionId,
    tabId: input.tabId,
    checkpointIndex: input.checkpointIndex,
    eventIndex: input.eventIndex,
    initialEventChainHash: input.initialEventChainHash,
    chainHash: input.chainHash,
    contentHash: input.contentHash,
    previousSignedCheckpointHash: input.previousSignedCheckpointHash,
    totalEventsSincePrevious: input.totalEventsSincePrevious,
    clientTimestamp: input.clientTimestamp,
    serverTimestamp: serverContext.serverTimestamp,
    firstSeenAt: serverContext.firstSeenAt,
  };
}

/**
 * token を registry で検証する (検証 `verify` が仕様の版を決める)。戻りの形は legacy の
 * `verifySessionStartToken` と同じで、workers の sign 経路が種類をまたいで同じ判定 (環境・sessionId・期限) を
 * 掛けられるようにする。
 *
 * 順は検証器の `checkSessionAnchor` と同じ: keyId を registry で引く (無ければ `unknownKey`) →
 * 署名と payload の形 (`verify`。legacy の `version: 1` や別の版の token はここで落ちる) →
 * 鍵の有効期間 (`issuedAt` で判定)。age (30 日) は見ない (sign 経路だけが見る。#227)。
 * registry は省略させない (省略すると shared 内部の registry を引き、呼び出し側の注入が効かない)。
 */
export async function verifySessionTokenWithRegistry(
  token: unknown,
  registry: readonly CheckpointPublicKey[],
  verify: (token: unknown, publicKey: CryptoKey) => Promise<EnvelopeVerificationV1<{ issuedAt: string }>>
): Promise<SessionStartTokenVerificationResult> {
  const keyId = isPlainObjectV1(token) ? token.keyId : undefined;
  if (typeof keyId !== 'string') return { valid: false, reason: 'Malformed session token' };

  const entry = findCheckpointPublicKey(keyId, registry);
  if (!entry) {
    return { valid: false, reason: `Unknown keyId: ${keyId}`, keyId, unknownKey: true, keyStatus: 'unknown' };
  }
  const located = { keyId: entry.keyId, environment: entry.environment };

  let publicKey: CryptoKey;
  try {
    publicKey = await importVerifyKeyV1(entry.publicKeyJwk);
  } catch {
    return { valid: false, reason: 'Failed to import registry public key', ...located };
  }
  const verified = await verify(token, publicKey);
  if (!verified.valid) return { valid: false, reason: `Session token rejected: ${verified.code}`, ...located };

  const verdict = checkRegistryKeyValidityAt(entry, Date.parse(verified.payload.issuedAt));
  const keyStatus = registryKeyTrustStatus(verdict);
  if (!verdict.ok) {
    return {
      valid: false,
      reason: `key ${entry.keyId} is not valid at issuedAt: ${verdict.code}`,
      keyStatus,
      ...located,
    };
  }
  return { valid: true, keyStatus, ...located };
}
