/**
 * `session-token@2`・`signed-checkpoint@2`・`seb-attestation@1` の payload と envelope (#1140、system-spec §4.12)。
 *
 * 項目の形の検査・envelope の作成と検証は、仕様の版によらない手順 (`typingProofV1/payloads.ts`) を使い、ここは識別子と
 * キー集合を決める。別の版の payload は `specVersion` で落ちる。
 *
 * workers の発行と registry での照合は `issuance.ts` (#1142 / #1052)。違反は `SpecV1Error` (版によらない
 * 検査の部品と共通の例外。`code` で分岐する) を投げる。
 */

import {
  ECDSA_P256_SIGNATURE_HEX_V1,
  ID_PATTERN_V1,
  MAX_IDENTIFIER_LENGTH_V1,
  MAX_TIMESTAMP_LENGTH_V1,
  SESSION_TOKEN_KIND,
  SHA256_HEX_V1,
  SIGNATURE_ALGORITHM_V1,
  SIGNED_CHECKPOINT_KIND,
} from '../typingProofV1/constants.js';
import { SpecV1Error } from '../typingProofV1/errors.js';
import { taggedHashV1 } from '../typingProofV1/formulas.js';
import {
  requireBoundedString,
  requireExactKeys,
  requirePattern,
  requirePlainObject,
  requireTimestamp,
} from '../typingProofV1/inputChecks.js';
import {
  createEnvelope,
  requirePayloadIdentity,
  requireSessionTokenFields,
  requireSignedCheckpointFields,
  verifyEnvelope,
  type EnvelopeSignerV1,
  type EnvelopeVerificationV1,
  type SessionTokenContent,
  type SignedCheckpointContent,
  type SignedEnvelopeV1,
} from '../typingProofV1/payloads.js';
import {
  MAX_SEB_TEXT_LENGTH_V1,
  SEB_ATTESTATION_KIND,
  SEB_ATTESTATION_PAYLOAD_KEYS_V1,
  SEB_ATTESTATION_SPEC_VERSION_V1,
  SEB_ENVIRONMENT_PATTERN_V1,
  SESSION_TOKEN_PAYLOAD_KEYS_V2,
  SIGNED_CHECKPOINT_PAYLOAD_KEYS_V2,
  SIGNED_ENVELOPE_KEYS_V2,
  SPEC_V2_TAGS,
  SPEC_VERSION_V2,
  TYPING_PROOF_SPEC_V2,
} from './constants.js';

interface IdentityV2 {
  specVersion: typeof SPEC_VERSION_V2;
  proofSpec: typeof TYPING_PROOF_SPEC_V2;
}

export type SessionTokenPayloadV2 = SessionTokenContent & { kind: typeof SESSION_TOKEN_KIND } & IdentityV2;
export type SignedCheckpointPayloadV2 = SignedCheckpointContent & { kind: typeof SIGNED_CHECKPOINT_KIND } & IdentityV2;

/** SEB の中で受験したことの記録 (ADR-0069 決定 5)。`sebAttestation` の `data` に envelope ごと入る */
export interface SebAttestationPayloadV1 {
  kind: typeof SEB_ATTESTATION_KIND;
  specVersion: typeof SEB_ATTESTATION_SPEC_VERSION_V1;
  proofSpec: typeof TYPING_PROOF_SPEC_V2;
  sessionId: string;
  /** nonce を求めた時点のチェーンの先頭の hash (イベントの hash か root)。この proof のものかは検証器が見る (#1141) */
  chainHash: string;
  /** nonce を入れた、表示中の URL */
  url: string;
  nonce: string;
  /** SEB の JS API の `configKey` (`SHA-256(url + Config Key)`) */
  configKeyHash: string;
  /** SEB の JS API の `browserExamKey`。無ければ null */
  browserExamKeyHash: string | null;
  serverTimestamp: string;
  /** 署名した鍵の環境。ここでは文字種だけを見る。registry の鍵の環境と一致するかは検証器が見る (#1141) */
  environment: string;
}

/** session-token@2 の payload を検査する (識別子・キー集合の完全一致・各項目の形) */
export function validateSessionTokenPayloadV2(raw: unknown): SessionTokenPayloadV2 {
  const payload = requirePlainObject(raw, 'payload');
  const identity = { kind: SESSION_TOKEN_KIND, specVersion: SPEC_VERSION_V2, proofSpec: TYPING_PROOF_SPEC_V2 };
  requirePayloadIdentity(payload, identity, SESSION_TOKEN_PAYLOAD_KEYS_V2);
  requireSessionTokenFields(payload);
  return payload as unknown as SessionTokenPayloadV2;
}

/** signed-checkpoint@2 の payload を検査する (識別子・キー集合の完全一致・各項目の形) */
export function validateSignedCheckpointPayloadV2(raw: unknown): SignedCheckpointPayloadV2 {
  const payload = requirePlainObject(raw, 'payload');
  const identity = { kind: SIGNED_CHECKPOINT_KIND, specVersion: SPEC_VERSION_V2, proofSpec: TYPING_PROOF_SPEC_V2 };
  requirePayloadIdentity(payload, identity, SIGNED_CHECKPOINT_PAYLOAD_KEYS_V2);
  requireSignedCheckpointFields(payload);
  return payload as unknown as SignedCheckpointPayloadV2;
}

/** SEB の中で読んだ値 (`url`・`nonce`・2 つのハッシュ) の形を検査する。発行する前の要求 (`issuance.ts`) にも使う */
export function requireSebReading(payload: Record<string, unknown>): void {
  requireBoundedString(payload.url, MAX_SEB_TEXT_LENGTH_V1, 'payload.url');
  requireBoundedString(payload.nonce, MAX_SEB_TEXT_LENGTH_V1, 'payload.nonce');
  requirePattern(payload.configKeyHash, SHA256_HEX_V1, 'payload.configKeyHash');
  if (payload.browserExamKeyHash !== null) {
    requirePattern(payload.browserExamKeyHash, SHA256_HEX_V1, 'payload.browserExamKeyHash');
  }
}

/** seb-attestation@1 の payload を検査する (識別子・キー集合の完全一致・各項目の形) */
export function validateSebAttestationPayloadV1(raw: unknown): SebAttestationPayloadV1 {
  const payload = requirePlainObject(raw, 'payload');
  const identity = {
    kind: SEB_ATTESTATION_KIND,
    specVersion: SEB_ATTESTATION_SPEC_VERSION_V1,
    proofSpec: TYPING_PROOF_SPEC_V2,
  };
  requirePayloadIdentity(payload, identity, SEB_ATTESTATION_PAYLOAD_KEYS_V1);
  requirePattern(payload.sessionId, ID_PATTERN_V1, 'payload.sessionId');
  requirePattern(payload.chainHash, SHA256_HEX_V1, 'payload.chainHash');
  requireSebReading(payload);
  requireTimestamp(payload.serverTimestamp, MAX_TIMESTAMP_LENGTH_V1, 'payload.serverTimestamp');
  requirePattern(payload.environment, SEB_ENVIRONMENT_PATTERN_V1, 'payload.environment');
  return payload as unknown as SebAttestationPayloadV1;
}

/**
 * 署名 cp の連鎖 hash `H("typedcode:signed-checkpoint@2:link", payload)`。次の cp の
 * `previousSignedCheckpointHash` に入る。
 */
export function computeCheckpointLinkHashV2(payload: SignedCheckpointPayloadV2): string {
  return taggedHashV1(SPEC_V2_TAGS.checkpointLink, validateSignedCheckpointPayloadV2(payload));
}

export function createSessionTokenV2(
  payload: SessionTokenPayloadV2,
  signer: EnvelopeSignerV1
): Promise<SignedEnvelopeV1<SessionTokenPayloadV2>> {
  return createEnvelope(payload, validateSessionTokenPayloadV2, signer);
}

export function createSignedCheckpointV2(
  payload: SignedCheckpointPayloadV2,
  signer: EnvelopeSignerV1
): Promise<SignedEnvelopeV1<SignedCheckpointPayloadV2>> {
  return createEnvelope(payload, validateSignedCheckpointPayloadV2, signer);
}

export function createSebAttestationV1(
  payload: SebAttestationPayloadV1,
  signer: EnvelopeSignerV1
): Promise<SignedEnvelopeV1<SebAttestationPayloadV1>> {
  return createEnvelope(payload, validateSebAttestationPayloadV1, signer);
}

/** session-token@2 の envelope を検査し、署名を公開鍵で検証する */
export function verifySessionTokenV2(
  envelope: unknown,
  publicKey: CryptoKey
): Promise<EnvelopeVerificationV1<SessionTokenPayloadV2>> {
  return verifyEnvelope(envelope, validateSessionTokenPayloadV2, publicKey);
}

/** signed-checkpoint@2 の envelope を検査し、署名を公開鍵で検証する */
export function verifySignedCheckpointV2(
  envelope: unknown,
  publicKey: CryptoKey
): Promise<EnvelopeVerificationV1<SignedCheckpointPayloadV2>> {
  return verifyEnvelope(envelope, validateSignedCheckpointPayloadV2, publicKey);
}

/** seb-attestation@1 の envelope を検査し、署名を公開鍵で検証する */
export function verifySebAttestationV1(
  envelope: unknown,
  publicKey: CryptoKey
): Promise<EnvelopeVerificationV1<SebAttestationPayloadV1>> {
  return verifyEnvelope(envelope, validateSebAttestationPayloadV1, publicKey);
}

/**
 * チェーンに入れる envelope の形を検査する (4 つのキーの完全一致・署名の hex・payload)。署名が正しいかは見ない
 * (鍵は検証器が引く)。署名の検証 (`verifyEnvelope`) は余分なキーを見ないので、チェーンに入れる前にここで落とす。
 */
export function validateSignedEnvelopeV2<P>(
  raw: unknown,
  validatePayload: (raw: unknown) => P,
  path: string
): SignedEnvelopeV1<P> {
  const envelope = requirePlainObject(raw, path);
  requireExactKeys(envelope, SIGNED_ENVELOPE_KEYS_V2, path);
  requirePattern(envelope.signature, ECDSA_P256_SIGNATURE_HEX_V1, `${path}.signature`);
  requireBoundedString(envelope.keyId, MAX_IDENTIFIER_LENGTH_V1, `${path}.keyId`);
  if (envelope.algorithm !== SIGNATURE_ALGORITHM_V1) throw new SpecV1Error('field-invalid', `${path}.algorithm`);
  validatePayload(envelope.payload);
  return envelope as unknown as SignedEnvelopeV1<P>;
}

/**
 * 受け取った署名 cp の hash `H("typedcode:signed-checkpoint@2:envelope", {payload, signature, keyId, algorithm})`。
 * `checkpointReceived` の `envelopeHash` に入る (ADR-0069 決定 9)。連鎖 hash と違って署名まで含める: payload だけなら
 * 発行の時刻を推し量って先に計算できるが、署名は workers の秘密鍵が無いと作れない。
 */
export function computeCheckpointEnvelopeHashV2(envelope: SignedEnvelopeV1<SignedCheckpointPayloadV2>): string {
  return taggedHashV1(
    SPEC_V2_TAGS.checkpointEnvelope,
    validateSignedEnvelopeV2(envelope, validateSignedCheckpointPayloadV2, 'envelope')
  );
}
