/**
 * workers が `session-token@1` と `signed-checkpoint@1` を発行・照合するための薄い関数 (#915)。
 *
 * 式・検査・署名は `payloads.ts` (#913) をそのまま呼び、ここでは足さない。workers は版の定数 (反復数・kind・
 * specVersion) を持たず、legacy と同じ入力 (`SessionStartInput` / `SignedCheckpointInput`) をここへ渡す。
 * legacy の発行 (`createSessionStartToken` / `createSignedCheckpointEnvelope`) とは、#938 (#916 D6) で legacy の
 * 発行を撤去するまで併存する。
 *
 * `@2` の発行は `typingProofV2/issuance.ts` (#1142)。発行できる仕様の一覧・token の種類の判別と、版によらない手順
 * (`sessionTokenContent`・`signedCheckpointContent`・`verifySessionTokenWithRegistry`) はここに置いて共有する。
 */

import { findCheckpointPublicKey, type CheckpointPublicKey } from '../../checkpointKeys/index.js';
import { checkRegistryKeyValidityAt, registryKeyTrustStatus } from '../../checkpointKeys/keyValidity.js';
import type { SessionStartInput, SessionStartServerContext, SessionStartSigner } from '../../sessionStartToken.js';
import type { SignedCheckpointInput, SignedCheckpointServerContext } from '../../signedCheckpoints.js';
import type { SessionStartTokenVerificationResult } from '../../types/sessionStartToken.js';
import type { SpecId } from '../types.js';
import { SPEC_VERSION_V2, TYPING_PROOF_SPEC_V2 } from '../typingProofV2/constants.js';
import { isPlainObjectV1 } from './canonical.js';
import {
  POSW_ITERATIONS_V1,
  SESSION_TOKEN_KIND,
  SIGNED_CHECKPOINT_KIND,
  SPEC_VERSION_V1,
  TYPING_PROOF_SPEC_V1,
} from './constants.js';
import {
  createSessionTokenV1,
  createSignedCheckpointV1,
  verifySessionTokenV1,
  type EnvelopeSignerV1,
  type EnvelopeVerificationV1,
  type PayloadIdentity,
  type SessionTokenPayloadV1,
  type SignedCheckpointPayloadV1,
  type SignedEnvelopeV1,
} from './payloads.js';
import { importVerifyKeyV1 } from './signatures.js';

/** legacy の proof (1.2.0) の仕様識別子。workers の `proofSpec` の省略時の値 (#938 で legacy の発行を撤去するまで) */
export const LEGACY_TYPING_PROOF_SPEC_ID = 'legacy-typing-proof@1.2.0' satisfies SpecId;

/**
 * workers が token と署名 cp を発行できる仕様。`/api/session/start` と `/api/checkpoint/sign` の
 * `proofSpec` の値域。legacy は #938 (#916 D6) で発行を撤去するまで残す。
 *
 * 検証器の登録 (`SpecId` / `REGISTERED_SPEC_IDS`) とは別の一覧: `typing-proof@2` は発行だけが先にあり (#1142)、
 * 検証器は #1141 で登録する。
 */
export const ISSUABLE_SPEC_IDS = [
  LEGACY_TYPING_PROOF_SPEC_ID,
  TYPING_PROOF_SPEC_V1,
  TYPING_PROOF_SPEC_V2,
] as const satisfies readonly (SpecId | typeof TYPING_PROOF_SPEC_V2)[];
export type IssuableSpecId = (typeof ISSUABLE_SPEC_IDS)[number];

export function isIssuableSpecId(value: unknown): value is IssuableSpecId {
  return (ISSUABLE_SPEC_IDS as readonly unknown[]).includes(value);
}

/**
 * token の種類 (どの仕様の proof に組む token か) を payload の識別子で判別する。署名は見ない
 * (検証は種類ごとの検証器が持つ)。`kind: 'session-token'` なら `specVersion` と `proofSpec` の組で `typing-proof@1` か
 * `typing-proof@2` に分け、`kind` が違って `version: 1` なら legacy。どれにも当たらなければ null (`specVersion` と
 * `proofSpec` が食い違う token を、どちらかの版に寄せない)。
 */
export function sessionTokenSpecOf(token: unknown): SpecId | IssuableSpecId | null {
  if (!isPlainObjectV1(token) || !isPlainObjectV1(token.payload)) return null;
  const { kind, specVersion, proofSpec, version } = token.payload;
  if (kind === SESSION_TOKEN_KIND) {
    if (specVersion === SPEC_VERSION_V1 && proofSpec === TYPING_PROOF_SPEC_V1) return TYPING_PROOF_SPEC_V1;
    if (specVersion === SPEC_VERSION_V2 && proofSpec === TYPING_PROOF_SPEC_V2) return TYPING_PROOF_SPEC_V2;
    return null;
  }
  return version === 1 ? LEGACY_TYPING_PROOF_SPEC_ID : null;
}

/** token の payload のうち、識別子と `poswIterations` 以外の項目を、legacy と同じ入力から組む (session-token@1 と @2 で共通) */
export function sessionTokenContent(
  input: SessionStartInput,
  serverContext: SessionStartServerContext
): Omit<SessionTokenPayloadV1, keyof PayloadIdentity | 'poswIterations'> {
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

/** 署名 cp の payload のうち、識別子と `poswIterations` 以外の項目を、legacy と同じ入力から組む (signed-checkpoint@1 と @2 で共通) */
export function signedCheckpointContent(
  input: SignedCheckpointInput,
  serverContext: SignedCheckpointServerContext
): Omit<SignedCheckpointPayloadV1, keyof PayloadIdentity | 'poswIterations'> {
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
 * legacy の `createSessionStartToken` と同じ入力から session-token@1 を発行する。kind・specVersion・proofSpec・
 * poswIterations は仕様の定数で入れる。
 */
export function issueSessionTokenV1(
  input: SessionStartInput,
  serverContext: SessionStartServerContext,
  signer: SessionStartSigner
): Promise<SignedEnvelopeV1<SessionTokenPayloadV1>> {
  return createSessionTokenV1(
    {
      kind: SESSION_TOKEN_KIND,
      specVersion: SPEC_VERSION_V1,
      proofSpec: TYPING_PROOF_SPEC_V1,
      ...sessionTokenContent(input, serverContext),
      poswIterations: POSW_ITERATIONS_V1,
    },
    signer
  );
}

/**
 * legacy の `createSignedCheckpointEnvelope` と同じ入力から signed-checkpoint@1 に署名する。
 * 入力が仕様の検査に合わなければ `SpecV1Error` を投げる。
 */
export function signCheckpointV1(
  input: SignedCheckpointInput,
  serverContext: SignedCheckpointServerContext,
  signer: EnvelopeSignerV1
): Promise<SignedEnvelopeV1<SignedCheckpointPayloadV1>> {
  return createSignedCheckpointV1(
    {
      kind: SIGNED_CHECKPOINT_KIND,
      specVersion: SPEC_VERSION_V1,
      proofSpec: TYPING_PROOF_SPEC_V1,
      ...signedCheckpointContent(input, serverContext),
      poswIterations: POSW_ITERATIONS_V1,
    },
    signer
  );
}

/** session-token@1 を registry で検証する (手順は `verifySessionTokenWithRegistry`) */
export function verifySessionTokenV1WithRegistry(
  token: unknown,
  registry: readonly CheckpointPublicKey[]
): Promise<SessionStartTokenVerificationResult> {
  return verifySessionTokenWithRegistry(token, registry, verifySessionTokenV1);
}

/**
 * token を registry で検証する (検証 `verify` が仕様の版を決める。session-token@1 と @2 で共有)。戻りの形は legacy の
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
