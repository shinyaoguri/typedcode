/**
 * workers が `session-token@2` と `signed-checkpoint@2` を発行・照合するための薄い関数 (#1142、ADR-0069 決定 1・8)。
 *
 * `@1` の発行 (`typingProofV1/issuance.ts`) と同じ入力・同じ手順で、違うのは識別子と、`poswIterations` が無いことだけ。
 * 手順は向こうの版によらない関数を使い、式・検査・署名は `payloads.ts` (#1140) を呼ぶ。発行できる仕様の一覧と token の
 * 種類の判別 (`ISSUABLE_SPEC_IDS` / `sessionTokenSpecOf`) も向こうにある。
 */

import type { CheckpointPublicKey } from '../../checkpointKeys/index.js';
import type { SessionStartInput, SessionStartServerContext } from '../../sessionStartToken.js';
import type { SignedCheckpointInput, SignedCheckpointServerContext } from '../../signedCheckpoints.js';
import type { SessionStartTokenVerificationResult } from '../../types/sessionStartToken.js';
import { SESSION_TOKEN_KIND, SIGNED_CHECKPOINT_KIND } from '../typingProofV1/constants.js';
import {
  sessionTokenContent,
  signedCheckpointContent,
  verifySessionTokenWithRegistry,
} from '../typingProofV1/issuance.js';
import type { EnvelopeSignerV1, SignedEnvelopeV1 } from '../typingProofV1/payloads.js';
import { SPEC_VERSION_V2, TYPING_PROOF_SPEC_V2 } from './constants.js';
import {
  createSessionTokenV2,
  createSignedCheckpointV2,
  verifySessionTokenV2,
  type SessionTokenPayloadV2,
  type SignedCheckpointPayloadV2,
} from './payloads.js';

/** `issueSessionTokenV1` と同じ入力から session-token@2 を発行する */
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
 * `signCheckpointV1` と同じ入力から signed-checkpoint@2 に署名する。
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

/** session-token@2 を registry で検証する (手順は `verifySessionTokenWithRegistry`) */
export function verifySessionTokenV2WithRegistry(
  token: unknown,
  registry: readonly CheckpointPublicKey[]
): Promise<SessionStartTokenVerificationResult> {
  return verifySessionTokenWithRegistry(token, registry, verifySessionTokenV2);
}
