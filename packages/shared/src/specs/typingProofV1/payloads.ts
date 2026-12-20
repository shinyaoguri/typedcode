/**
 * `session-token@1` と `signed-checkpoint@1` の payload・envelope・cp の連鎖 hash (#913、system-spec §4.11)。
 *
 * payload は legacy (`version: 1`) の項目から `version` を除き、`kind`・`specVersion`・`proofSpec` を足したもの。
 * `poswIterations` は仕様の定数 1,000 と一致しなければ拒否する。キー集合は完全一致を要求するので、
 * 別種類の payload (cp を token として、legacy の token を新仕様として) を読み替えられない。
 *
 * workers の発行・照合は #915。ここは式と検査だけで、鍵は引数で受ける (registry の解決は #914)。
 */

import { canonicalizeV1 } from './canonical.js';
import {
  ID_PATTERN_V1,
  MAX_IDENTIFIER_LENGTH_V1,
  MAX_TIMESTAMP_LENGTH_V1,
  POSW_ITERATIONS_V1,
  SESSION_TOKEN_KIND,
  SESSION_TOKEN_PAYLOAD_KEYS_V1,
  SHA256_HEX_V1,
  SIGNATURE_ALGORITHM_V1,
  SIGNED_CHECKPOINT_KIND,
  SIGNED_CHECKPOINT_PAYLOAD_KEYS_V1,
  SPEC_V1_TAGS,
  SPEC_VERSION_V1,
  TYPING_PROOF_SPEC_V1,
} from './constants.js';
import { SpecV1Error, type SpecV1ErrorCode } from './errors.js';
import { taggedHashV1 } from './formulas.js';
import {
  requireBoundedString,
  requireCount,
  requireExactKeys,
  requirePattern,
  requirePlainObject,
  requireTimestamp,
} from './inputChecks.js';
import { signCanonicalV1, verifyCanonicalSignatureV1 } from './signatures.js';

export interface SessionTokenPayloadV1 {
  kind: typeof SESSION_TOKEN_KIND;
  specVersion: typeof SPEC_VERSION_V1;
  proofSpec: typeof TYPING_PROOF_SPEC_V1;
  sessionId: string;
  serverNonce: string;
  fingerprintHash: string;
  issuedAt: string;
  turnstileVerified: boolean;
  hostname: string | null;
  action: string | null;
  poswIterations: typeof POSW_ITERATIONS_V1;
}

export interface SignedCheckpointPayloadV1 {
  kind: typeof SIGNED_CHECKPOINT_KIND;
  specVersion: typeof SPEC_VERSION_V1;
  proofSpec: typeof TYPING_PROOF_SPEC_V1;
  sessionId: string;
  tabId: string;
  checkpointIndex: number;
  eventIndex: number;
  initialEventChainHash: string;
  chainHash: string;
  contentHash: string;
  previousSignedCheckpointHash: string | null;
  totalEventsSincePrevious: number;
  poswIterations: typeof POSW_ITERATIONS_V1;
  clientTimestamp: string;
  serverTimestamp: string;
  firstSeenAt: string;
}

/** envelope (legacy と同じ形)。署名は `UTF-8(C(payload))` に対する ECDSA-P256 */
export interface SignedEnvelopeV1<P> {
  payload: P;
  signature: string;
  keyId: string;
  algorithm: typeof SIGNATURE_ALGORITHM_V1;
}

export interface EnvelopeSignerV1 {
  keyId: string;
  privateKey: CryptoKey;
}

export type EnvelopeVerificationCodeV1 =
  | SpecV1ErrorCode
  | 'envelope-malformed'
  | 'algorithm-mismatch'
  | 'signature-invalid';

export type EnvelopeVerificationV1<P> =
  | { valid: true; payload: P }
  | { valid: false; code: EnvelopeVerificationCodeV1 };

/** 署名付きの payload が名乗る識別子 (種類・版・組む proof の仕様) */
export interface PayloadIdentity {
  kind: string;
  specVersion: number;
  proofSpec: string;
}

/** kind・specVersion・proofSpec の順に照合し、その後でキー集合を見る (仕様の版によらない手順。typing-proof@2 と共有) */
export function requirePayloadIdentity(
  payload: Record<string, unknown>,
  identity: PayloadIdentity,
  keys: readonly string[]
): void {
  if (payload.kind !== identity.kind) throw new SpecV1Error('kind-mismatch', 'payload.kind');
  if (payload.specVersion !== identity.specVersion) {
    throw new SpecV1Error('spec-version-mismatch', 'payload.specVersion');
  }
  if (payload.proofSpec !== identity.proofSpec) throw new SpecV1Error('proof-spec-mismatch', 'payload.proofSpec');
  requireExactKeys(payload, keys, 'payload');
}

/** typing-proof@1 の識別子とキー集合を照合し、その後で poswIterations を見る */
function requireIdentity(payload: Record<string, unknown>, kind: string, keys: readonly string[]): void {
  requirePayloadIdentity(payload, { kind, specVersion: SPEC_VERSION_V1, proofSpec: TYPING_PROOF_SPEC_V1 }, keys);
  if (payload.poswIterations !== POSW_ITERATIONS_V1) {
    throw new SpecV1Error('posw-iterations-mismatch', 'payload.poswIterations');
  }
}

function requireNullableString(value: unknown, path: string): void {
  if (value !== null && typeof value !== 'string') throw new SpecV1Error('field-invalid', path);
}

/** token の payload のうち、識別子以外の項目の形を検査する (session-token@1 と @2 で共通) */
export function requireSessionTokenFields(payload: Record<string, unknown>): void {
  requirePattern(payload.sessionId, ID_PATTERN_V1, 'payload.sessionId');
  requirePattern(payload.serverNonce, SHA256_HEX_V1, 'payload.serverNonce');
  requirePattern(payload.fingerprintHash, SHA256_HEX_V1, 'payload.fingerprintHash');
  requireTimestamp(payload.issuedAt, MAX_TIMESTAMP_LENGTH_V1, 'payload.issuedAt');
  if (typeof payload.turnstileVerified !== 'boolean')
    throw new SpecV1Error('field-invalid', 'payload.turnstileVerified');
  requireNullableString(payload.hostname, 'payload.hostname');
  requireNullableString(payload.action, 'payload.action');
  // 型を超える値 (lone surrogate など) もここで落とす
  canonicalizeV1(payload);
}

/** session-token@1 の payload を検査する (キー集合の完全一致・識別子・各項目の形) */
export function validateSessionTokenPayloadV1(raw: unknown): SessionTokenPayloadV1 {
  const payload = requirePlainObject(raw, 'payload');
  requireIdentity(payload, SESSION_TOKEN_KIND, SESSION_TOKEN_PAYLOAD_KEYS_V1);
  requireSessionTokenFields(payload);
  return payload as unknown as SessionTokenPayloadV1;
}

/** 署名 cp の payload のうち、識別子以外の項目の形を検査する (signed-checkpoint@1 と @2 で共通) */
export function requireSignedCheckpointFields(payload: Record<string, unknown>): void {
  requirePattern(payload.sessionId, ID_PATTERN_V1, 'payload.sessionId');
  requirePattern(payload.tabId, ID_PATTERN_V1, 'payload.tabId');
  for (const key of ['checkpointIndex', 'eventIndex', 'totalEventsSincePrevious']) {
    requireCount(payload[key], `payload.${key}`);
  }
  for (const key of ['initialEventChainHash', 'chainHash', 'contentHash']) {
    requirePattern(payload[key], SHA256_HEX_V1, `payload.${key}`);
  }
  if (payload.previousSignedCheckpointHash !== null) {
    requirePattern(payload.previousSignedCheckpointHash, SHA256_HEX_V1, 'payload.previousSignedCheckpointHash');
  }
  for (const key of ['clientTimestamp', 'serverTimestamp', 'firstSeenAt']) {
    requireTimestamp(payload[key], MAX_TIMESTAMP_LENGTH_V1, `payload.${key}`);
  }
}

/** signed-checkpoint@1 の payload を検査する (キー集合の完全一致・識別子・各項目の形) */
export function validateSignedCheckpointPayloadV1(raw: unknown): SignedCheckpointPayloadV1 {
  const payload = requirePlainObject(raw, 'payload');
  requireIdentity(payload, SIGNED_CHECKPOINT_KIND, SIGNED_CHECKPOINT_PAYLOAD_KEYS_V1);
  requireSignedCheckpointFields(payload);
  return payload as unknown as SignedCheckpointPayloadV1;
}

/**
 * 署名 cp の連鎖 hash `H("typedcode:signed-checkpoint@1:link", payload)`。次の cp の
 * `previousSignedCheckpointHash` に入る (legacy の `hashSignedCheckpointPayload` の後継)。
 */
export function computeCheckpointLinkHashV1(payload: SignedCheckpointPayloadV1): string {
  return taggedHashV1(SPEC_V1_TAGS.checkpointLink, validateSignedCheckpointPayloadV1(payload));
}

/** payload を検査してから署名し、envelope にする (検査 `validate` が仕様の版を決める。typing-proof@2 と共有) */
export async function createEnvelope<P>(
  payload: P,
  validate: (raw: unknown) => P,
  signer: EnvelopeSignerV1
): Promise<SignedEnvelopeV1<P>> {
  const valid = validate(payload);
  return {
    payload: valid,
    signature: await signCanonicalV1(valid, signer.privateKey),
    keyId: signer.keyId,
    algorithm: SIGNATURE_ALGORITHM_V1,
  };
}

export function createSessionTokenV1(
  payload: SessionTokenPayloadV1,
  signer: EnvelopeSignerV1
): Promise<SignedEnvelopeV1<SessionTokenPayloadV1>> {
  return createEnvelope(payload, validateSessionTokenPayloadV1, signer);
}

export function createSignedCheckpointV1(
  payload: SignedCheckpointPayloadV1,
  signer: EnvelopeSignerV1
): Promise<SignedEnvelopeV1<SignedCheckpointPayloadV1>> {
  return createEnvelope(payload, validateSignedCheckpointPayloadV1, signer);
}

/** envelope と payload を検査し、署名を公開鍵で検証する (検査 `validate` が仕様の版を決める。typing-proof@2 と共有) */
export async function verifyEnvelope<P>(
  raw: unknown,
  validate: (raw: unknown) => P,
  publicKey: CryptoKey
): Promise<EnvelopeVerificationV1<P>> {
  let envelope: Record<string, unknown>;
  try {
    envelope = requirePlainObject(raw, 'envelope');
    requireBoundedString(envelope.keyId, MAX_IDENTIFIER_LENGTH_V1, 'envelope.keyId');
  } catch {
    return { valid: false, code: 'envelope-malformed' };
  }
  if (envelope.algorithm !== SIGNATURE_ALGORITHM_V1) return { valid: false, code: 'algorithm-mismatch' };
  let payload: P;
  try {
    payload = validate(envelope.payload);
  } catch (error) {
    if (error instanceof SpecV1Error) return { valid: false, code: error.code };
    throw error;
  }
  const signature = envelope.signature;
  if (typeof signature !== 'string' || !(await verifyCanonicalSignatureV1(payload, signature, publicKey))) {
    return { valid: false, code: 'signature-invalid' };
  }
  return { valid: true, payload };
}

/** session-token@1 の envelope を検査し、署名を公開鍵で検証する */
export function verifySessionTokenV1(
  envelope: unknown,
  publicKey: CryptoKey
): Promise<EnvelopeVerificationV1<SessionTokenPayloadV1>> {
  return verifyEnvelope(envelope, validateSessionTokenPayloadV1, publicKey);
}

/** signed-checkpoint@1 の envelope を検査し、署名を公開鍵で検証する */
export function verifySignedCheckpointV1(
  envelope: unknown,
  publicKey: CryptoKey
): Promise<EnvelopeVerificationV1<SignedCheckpointPayloadV1>> {
  return verifyEnvelope(envelope, validateSignedCheckpointPayloadV1, publicKey);
}
