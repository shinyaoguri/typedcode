/**
 * workers が `session-token@2`・`signed-checkpoint@2`・`seb-attestation@1` を発行・照合するための薄い関数
 * (#1142 / #1052、ADR-0069 決定 1・5・8)。SEB の記録を求めるときの nonce は `sebNonce.ts`。
 *
 * payload の中身は `typingProofV1/issuance.ts` の版によらない関数で、legacy と同じ入力から組む。式・検査・署名は
 * `payloads.ts` (#1140) を呼ぶ。発行できる仕様の一覧と token の種類の判別 (`ISSUABLE_SPEC_IDS` / `sessionTokenSpecOf`) も
 * 向こうにある。
 */

import type { CheckpointPublicKey } from '../../checkpointKeys/index.js';
import type { SessionStartInput, SessionStartServerContext } from '../../sessionStartToken.js';
import type { SignedCheckpointInput, SignedCheckpointServerContext } from '../../signedCheckpoints.js';
import type { SessionStartTokenVerificationResult } from '../../types/sessionStartToken.js';
import { canonicalizeV1 } from '../typingProofV1/canonical.js';
import { SESSION_TOKEN_KIND, SIGNED_CHECKPOINT_KIND } from '../typingProofV1/constants.js';
import { SpecV1Error } from '../typingProofV1/errors.js';
import { requirePlainObject } from '../typingProofV1/inputChecks.js';
import {
  sessionTokenContent,
  signedCheckpointContent,
  verifySessionTokenWithRegistry,
} from '../typingProofV1/issuance.js';
import type { EnvelopeSignerV1, SignedEnvelopeV1 } from '../typingProofV1/payloads.js';
import {
  SEB_ATTESTATION_KIND,
  SEB_ATTESTATION_SPEC_VERSION_V1,
  SPEC_VERSION_V2,
  TYPING_PROOF_SPEC_V2,
} from './constants.js';
import {
  createSebAttestationV1,
  createSessionTokenV2,
  createSignedCheckpointV2,
  requireSebReading,
  verifySessionTokenV2,
  type SebAttestationPayloadV1,
  type SessionTokenPayloadV2,
  type SignedCheckpointPayloadV2,
} from './payloads.js';

/** legacy の `createSessionStartToken` と同じ入力から session-token@2 を発行する */
export function issueSessionTokenV2(
  input: SessionStartInput,
  serverContext: SessionStartServerContext,
  signer: EnvelopeSignerV1
): Promise<SignedEnvelopeV1<SessionTokenPayloadV2>> {
  return createSessionTokenV2(
    {
      kind: SESSION_TOKEN_KIND,
      specVersion: SPEC_VERSION_V2,
      proofSpec: TYPING_PROOF_SPEC_V2,
      ...sessionTokenContent(input, serverContext),
    },
    signer
  );
}

/**
 * legacy の `createSignedCheckpointEnvelope` と同じ入力から signed-checkpoint@2 に署名する。
 * 入力が仕様の検査に合わなければ `SpecV1Error` を投げる。
 */
export function signCheckpointV2(
  input: SignedCheckpointInput,
  serverContext: SignedCheckpointServerContext,
  signer: EnvelopeSignerV1
): Promise<SignedEnvelopeV1<SignedCheckpointPayloadV2>> {
  return createSignedCheckpointV2(
    {
      kind: SIGNED_CHECKPOINT_KIND,
      specVersion: SPEC_VERSION_V2,
      proofSpec: TYPING_PROOF_SPEC_V2,
      ...signedCheckpointContent(input, serverContext),
    },
    signer
  );
}

/** `/api/seb/attest` の要求のうち、SEB の中で読んだ値 */
export type SebReading = Pick<SebAttestationPayloadV1, 'url' | 'nonce' | 'configKeyHash' | 'browserExamKeyHash'>;

/**
 * SEB の記録の要求の形を検査する (記録の payload と同じ検査)。合わなければ、どの項目かだけを返す (値は返さない)。
 * 知らない項目は見ない (session token は別に検証する)。
 */
export function validateSebReading(raw: unknown): { ok: true; reading: SebReading } | { ok: false; reason: string } {
  try {
    const body = requirePlainObject(raw, 'body');
    requireSebReading(body);
    const { url, nonce, configKeyHash, browserExamKeyHash } = body as unknown as SebReading;
    const reading = { url, nonce, configKeyHash, browserExamKeyHash };
    // 署名できない文字列 (lone surrogate) もここで落とす
    canonicalizeV1(reading);
    return { ok: true, reading };
  } catch (error) {
    if (!(error instanceof SpecV1Error)) throw error;
    return { ok: false, reason: `Invalid SEB reading (${error.code}${error.path ? ` at ${error.path}` : ''})` };
  }
}

/** 記録に入れる値のうち、呼び出し側が確かめたもの (`sessionId` と `chainHash` は nonce の中の値) */
export type SebAttestationInput = Pick<SebAttestationPayloadV1, 'sessionId' | 'chainHash'> & SebReading;

/**
 * seb-attestation@1 に署名する (#1052)。`environment` は署名鍵の registry のエントリ (`signingEntry`) から取る。
 * 検証器は記録の `environment` を鍵の環境と比べるので、エントリに環境が無ければ発行せず `SpecV1Error` を投げる
 * (入力が仕様の検査に合わないときも同じ)。
 *
 * ここは署名するだけで、nonce・URL の origin・nonce が URL に入っていることは、呼び出し側 (workers) が先に確かめる。
 */
export async function issueSebAttestationV1(
  input: SebAttestationInput,
  serverContext: Pick<SebAttestationPayloadV1, 'serverTimestamp'>,
  signer: EnvelopeSignerV1,
  signingEntry: Pick<CheckpointPublicKey, 'keyId'> & { environment?: string }
): Promise<SignedEnvelopeV1<SebAttestationPayloadV1>> {
  if (signingEntry.keyId !== signer.keyId || signingEntry.environment === undefined) {
    throw new SpecV1Error('field-invalid', 'payload.environment');
  }
  return createSebAttestationV1(
    {
      kind: SEB_ATTESTATION_KIND,
      specVersion: SEB_ATTESTATION_SPEC_VERSION_V1,
      proofSpec: TYPING_PROOF_SPEC_V2,
      sessionId: input.sessionId,
      chainHash: input.chainHash,
      url: input.url,
      nonce: input.nonce,
      configKeyHash: input.configKeyHash,
      browserExamKeyHash: input.browserExamKeyHash,
      serverTimestamp: serverContext.serverTimestamp,
      environment: signingEntry.environment,
    },
    signer
  );
}

/** session-token@2 を registry で検証する (手順は `verifySessionTokenWithRegistry`) */
export function verifySessionTokenV2WithRegistry(
  token: unknown,
  registry: readonly CheckpointPublicKey[]
): Promise<SessionStartTokenVerificationResult> {
  return verifySessionTokenWithRegistry(token, registry, verifySessionTokenV2);
}
