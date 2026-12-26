/**
 * token と署名 cp の payload・envelope の、仕様の版によらない検査と署名 (#913、system-spec §4.12)。
 *
 * 識別子 (種類・版・組む proof の仕様) とキー集合は、版ごとの側 (`typingProofV2/payloads.ts`) が決める。キー集合は完全一致を
 * 要求するので、別の種類の payload (cp を token として、legacy の token を新仕様として) を読み替えられない。
 * 鍵は引数で受ける (registry の解決は検証器と `issuance.ts`)。
 */

import { canonicalizeV1 } from './canonical.js';
import {
  ID_PATTERN_V1,
  MAX_IDENTIFIER_LENGTH_V1,
  MAX_TIMESTAMP_LENGTH_V1,
  SHA256_HEX_V1,
  SIGNATURE_ALGORITHM_V1,
} from './constants.js';
import { SpecV1Error, type SpecV1ErrorCode } from './errors.js';
import {
  requireBoundedString,
  requireCount,
  requireExactKeys,
  requirePattern,
  requirePlainObject,
  requireTimestamp,
} from './inputChecks.js';
import { signCanonicalV1, verifyCanonicalSignatureV1 } from './signatures.js';

/** token の payload のうち、識別子 (`PayloadIdentity`) 以外の項目 */
export interface SessionTokenContent {
  sessionId: string;
  serverNonce: string;
  fingerprintHash: string;
  issuedAt: string;
  turnstileVerified: boolean;
  hostname: string | null;
  action: string | null;
}

/** 署名 cp の payload のうち、識別子 (`PayloadIdentity`) 以外の項目 */
export interface SignedCheckpointContent {
  sessionId: string;
  tabId: string;
  checkpointIndex: number;
  eventIndex: number;
  initialEventChainHash: string;
  chainHash: string;
  contentHash: string;
  previousSignedCheckpointHash: string | null;
  totalEventsSincePrevious: number;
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

/** kind・specVersion・proofSpec の順に照合し、その後でキー集合を見る (仕様の版によらない手順) */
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

function requireNullableString(value: unknown, path: string): void {
  if (value !== null && typeof value !== 'string') throw new SpecV1Error('field-invalid', path);
}

/** token の payload のうち、識別子以外の項目の形を検査する (仕様の版によらない) */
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

/** 署名 cp の payload のうち、識別子以外の項目の形を検査する (仕様の版によらない) */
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

/** payload を検査してから署名し、envelope にする (検査 `validate` が仕様の版を決める) */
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

/** envelope と payload を検査し、署名を公開鍵で検証する (検査 `validate` が仕様の版を決める) */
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
