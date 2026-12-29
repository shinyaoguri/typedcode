/**
 * SEB の記録 (`seb-attestation@1`) を求めるときに URL へ入れる nonce (#1052、ADR-0064 決定 3、system-spec §4.12)。
 *
 * workers が checkpoint と同じ署名鍵で署名した短命の値で、`base64url(C(payload)) + "." + base64url(署名)` の文字列にする。
 * URL のクエリに入れても再符号化されない文字 (`A-Za-z0-9-_.`) だけを使う (SEB のハッシュは URL の文字列から決まるので、
 * 途中で書き換わると合わなくなる)。proof の形式の一部ではなく、発行した workers だけが読む。記録には文字列のまま写す。
 *
 * - **`chainHash` と `sessionId` を nonce に署名して入れる**: 記録を求めるときに、別の値へ差し替えられない
 * - **ほかの署名と混ざらない**: 署名の対象の `kind` が `seb-nonce` で、キー集合の完全一致で検査する
 * - **状態を持たない**: 期限の中で同じ nonce を 2 回使うことは防げない (同じ `sessionId` と `chainHash` に縛られる)
 */

import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import type { CheckpointPublicKey } from '../../checkpointKeys/index.js';
import { base64ToBytes, bytesToBase64 } from '../../utils/base64.js';
import { canonicalizeV1 } from '../typingProofV1/canonical.js';
import {
  ID_PATTERN_V1,
  MAX_TIMESTAMP_LENGTH_V1,
  SHA256_HEX_V1,
  SIGNATURE_ALGORITHM_V1,
} from '../typingProofV1/constants.js';
import { requirePattern, requirePlainObject, requireTimestamp } from '../typingProofV1/inputChecks.js';
import {
  createEnvelope,
  requirePayloadIdentity,
  verifyEnvelope,
  type EnvelopeSignerV1,
} from '../typingProofV1/payloads.js';
import { importVerifyKeyV1 } from '../typingProofV1/signatures.js';
import { TYPING_PROOF_SPEC_V2 } from './constants.js';

/** nonce を入れる URL のクエリの名前 */
export const SEB_NONCE_QUERY = 'sebNonce';
/** nonce の有効期間 (ms)。使うのは発行の直後だけなので短くする */
export const SEB_NONCE_TTL_MS = 2 * 60_000;
/** 未来の `issuedAt` を許す幅 (ms)。発行と検査が別の端末で動くときの、時計の小さなずれだけを吸収する */
export const SEB_NONCE_FUTURE_TOLERANCE_MS = 5_000;
/**
 * nonce の文字数の上限。`sessionId` と `keyId` がそれぞれの上限 (200 文字) でも収まる。URL 全体が記録の上限
 * (`MAX_SEB_TEXT_LENGTH_V1` = 2,048 文字) に収まるように、nonce を除いた URL に 1,000 文字ほど残す
 */
export const MAX_SEB_NONCE_LENGTH = 1024;

const SEB_NONCE_KIND = 'seb-nonce';
const SEB_NONCE_SPEC_VERSION = 1;
const SEB_NONCE_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const RANDOM_HEX = /^[0-9a-f]{32}$/;
/** payload のキー (完全一致を要求する) */
const SEB_NONCE_PAYLOAD_KEYS = [
  'kind',
  'specVersion',
  'proofSpec',
  'sessionId',
  'chainHash',
  'issuedAt',
  'random',
  'keyId',
] as const;

/** nonce の署名の対象 */
export interface SebNoncePayload {
  kind: typeof SEB_NONCE_KIND;
  specVersion: typeof SEB_NONCE_SPEC_VERSION;
  proofSpec: typeof TYPING_PROOF_SPEC_V2;
  /** 検証した session token の `sessionId` */
  sessionId: string;
  /** nonce を求めた時点のチェーンの先頭の hash。記録の `chainHash` に写す */
  chainHash: string;
  issuedAt: string;
  /** 16 byte の乱数の小文字 hex */
  random: string;
  /** 署名した鍵。いまの署名鍵と違えば受け付けない */
  keyId: string;
}

/**
 * nonce を受け付けない理由。`expired`・`issued-in-future`・`key-changed` は、nonce を取り直せば通りうる
 * (`malformed` と `signature-invalid` は、この workers が出した値ではない)
 */
export type SebNonceRejection = 'malformed' | 'key-changed' | 'signature-invalid' | 'issued-in-future' | 'expired';

export type SebNonceVerification =
  { valid: true; payload: SebNoncePayload } | { valid: false; reason: SebNonceRejection };

function validateSebNoncePayload(raw: unknown): SebNoncePayload {
  const payload = requirePlainObject(raw, 'payload');
  const identity = { kind: SEB_NONCE_KIND, specVersion: SEB_NONCE_SPEC_VERSION, proofSpec: TYPING_PROOF_SPEC_V2 };
  requirePayloadIdentity(payload, identity, SEB_NONCE_PAYLOAD_KEYS);
  requirePattern(payload.sessionId, ID_PATTERN_V1, 'payload.sessionId');
  requirePattern(payload.chainHash, SHA256_HEX_V1, 'payload.chainHash');
  requireTimestamp(payload.issuedAt, MAX_TIMESTAMP_LENGTH_V1, 'payload.issuedAt');
  requirePattern(payload.random, RANDOM_HEX, 'payload.random');
  requirePattern(payload.keyId, ID_PATTERN_V1, 'payload.keyId');
  return payload as unknown as SebNoncePayload;
}

function toBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  return base64ToBytes(text.replaceAll('-', '+').replaceAll('_', '/'));
}

function encode(payload: SebNoncePayload, signatureHex: string): string {
  const signed = new TextEncoder().encode(canonicalizeV1(payload));
  return `${toBase64Url(signed)}.${toBase64Url(hexToBytes(signatureHex))}`;
}

/** 文字列から payload と署名を取り出す。同じ中身の別の書き方 (キーの順・Base64 の端数) は受け付けない */
function decode(nonce: string): { payload: SebNoncePayload; signature: string } | null {
  if (nonce.length > MAX_SEB_NONCE_LENGTH || !SEB_NONCE_PATTERN.test(nonce)) return null;
  const [body = '', signaturePart = ''] = nonce.split('.');
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fromBase64Url(body));
    const payload = validateSebNoncePayload(JSON.parse(text));
    const signature = bytesToHex(fromBase64Url(signaturePart));
    return encode(payload, signature) === nonce ? { payload, signature } : null;
  } catch {
    return null;
  }
}

/** nonce を発行する。`random` は 16 byte の乱数の小文字 hex。入力が形に合わなければ `SpecV1Error` を投げる */
export async function issueSebNonce(
  input: Pick<SebNoncePayload, 'sessionId' | 'chainHash'>,
  serverContext: Pick<SebNoncePayload, 'issuedAt' | 'random'>,
  signer: EnvelopeSignerV1
): Promise<string> {
  const { payload, signature } = await createEnvelope<SebNoncePayload>(
    {
      kind: SEB_NONCE_KIND,
      specVersion: SEB_NONCE_SPEC_VERSION,
      proofSpec: TYPING_PROOF_SPEC_V2,
      sessionId: input.sessionId,
      chainHash: input.chainHash,
      issuedAt: serverContext.issuedAt,
      random: serverContext.random,
      keyId: signer.keyId,
    },
    validateSebNoncePayload,
    signer
  );
  return encode(payload, signature);
}

/**
 * nonce を検査する: 形 → いまの署名鍵のものか → 署名 → 期限。`signingEntry` は、いまの署名鍵の registry のエントリ
 * (署名鍵として有効かは、呼び出し側が鍵の解決で確かめる)。
 */
export async function verifySebNonce(
  nonce: string,
  signingEntry: Pick<CheckpointPublicKey, 'keyId' | 'publicKeyJwk'>,
  nowMs: number
): Promise<SebNonceVerification> {
  const decoded = decode(nonce);
  if (!decoded) return { valid: false, reason: 'malformed' };
  const { payload, signature } = decoded;
  if (payload.keyId !== signingEntry.keyId) return { valid: false, reason: 'key-changed' };
  const envelope = { payload, signature, keyId: payload.keyId, algorithm: SIGNATURE_ALGORITHM_V1 };
  const publicKey = await importVerifyKeyV1(signingEntry.publicKeyJwk);
  if (!(await verifyEnvelope(envelope, validateSebNoncePayload, publicKey)).valid) {
    return { valid: false, reason: 'signature-invalid' };
  }
  const age = nowMs - Date.parse(payload.issuedAt);
  if (age < -SEB_NONCE_FUTURE_TOLERANCE_MS) return { valid: false, reason: 'issued-in-future' };
  if (age > SEB_NONCE_TTL_MS) return { valid: false, reason: 'expired' };
  return { valid: true, payload };
}
