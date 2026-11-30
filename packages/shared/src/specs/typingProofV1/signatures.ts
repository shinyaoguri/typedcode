/**
 * `typing-proof@1` 系の署名: ECDSA-P256 / SHA-256 over `UTF-8(C(value))` (#913、system-spec §4.11)。
 *
 * token・署名 cp・問題パッケージの core で共通。legacy の `createSignedCheckpointEnvelope` /
 * `verifyCheckpointSignature` と同じ WebCrypto の呼び出しで、署名は IEEE P1363 (r‖s、64 byte) の小文字 hex。
 * 違いは署名の入力が正準化 C (入力を検査する) であることと、鍵を registry ではなく引数で受けること
 * (信頼する鍵の解決は検証器の役目。#914)。
 */

import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { canonicalizeV1 } from './canonical.js';
import { ECDSA_P256_SIGNATURE_HEX_V1 } from './constants.js';

const ECDSA_SHA256 = { name: 'ECDSA', hash: 'SHA-256' } as const;

/** 署名の入力 `UTF-8(C(value))` */
export function signingInputV1(value: unknown): Uint8Array {
  return new TextEncoder().encode(canonicalizeV1(value));
}

export async function signCanonicalV1(value: unknown, privateKey: CryptoKey): Promise<string> {
  const signature = await crypto.subtle.sign(ECDSA_SHA256, privateKey, signingInputV1(value) as BufferSource);
  return bytesToHex(new Uint8Array(signature));
}

/** 署名が `UTF-8(C(value))` に対して公開鍵で検証できるか。署名の hex が形に合わなければ false */
export async function verifyCanonicalSignatureV1(
  value: unknown,
  signatureHex: string,
  publicKey: CryptoKey
): Promise<boolean> {
  if (!ECDSA_P256_SIGNATURE_HEX_V1.test(signatureHex)) return false;
  return crypto.subtle.verify(
    ECDSA_SHA256,
    publicKey,
    hexToBytes(signatureHex) as BufferSource,
    signingInputV1(value) as BufferSource
  );
}

/** 公開鍵 (JWK) を検証用の CryptoKey にする */
export async function importVerifyKeyV1(publicKeyJwk: JsonWebKey): Promise<CryptoKey> {
  return crypto.subtle.importKey('jwk', publicKeyJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
}
