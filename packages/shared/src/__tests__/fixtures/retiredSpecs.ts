/**
 * 読み書きをやめた版 (`typing-proof@1` の組。#1403) の証拠を、テストの中で作る。
 *
 * production のコードには @1 の作り手が無いので、「正しく署名された @1 の証拠でも断る」ことは、ここで署名した封筒で確かめる。
 * 本物の @1 の記録は `spec-vectors/typing-proof-1/` と `frozen-proofs/typing-proof-1/` にある (作り直さない)。
 */

import { signCanonicalV1, type EnvelopeSignerV1, type SignedEnvelopeV1 } from '../../specs/typingProofV1/index.js';

/** payload をそのまま正準化して署名した封筒。payload の形は検査しない */
export async function createRetiredEnvelope<P extends { kind: string; specVersion: 1 }>(
  payload: P,
  signer: EnvelopeSignerV1
): Promise<SignedEnvelopeV1<P>> {
  return {
    payload,
    signature: await signCanonicalV1(payload, signer.privateKey),
    keyId: signer.keyId,
    algorithm: 'ECDSA-P256',
  };
}
