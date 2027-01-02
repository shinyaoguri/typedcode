/**
 * SEB の中で受験したことの記録 (#1052、ADR-0064 決定 3・ADR-0069 決定 5、system-spec §4.12)。
 *
 * - `POST /api/seb/nonce`: チェーンの先頭の hash と token の sessionId を縛った、短命の nonce を発行する
 * - `POST /api/seb/attest`: nonce を入れた URL で SEB が返した値を受け取り、`seb-attestation@1` に署名する
 *
 * どちらも session token (`session-token@2` だけ) が要り、状態を持たない (KV にも Durable Object にも触れない)。
 * **期待する Config Key は知らないので、照合しない** (照合は採点側。shared の `sebEvidence.ts`)。確かめるのは「この Worker が
 * 直前に出した nonce の入った、許可された editor の URL について、このハッシュが届いた」ことまでで、ハッシュが SEB から
 * 来たことは分からない。
 *
 * ログに sessionId・URL・nonce を出さない (docs/runbook.md)。
 */

import {
  CHECKPOINT_PUBLIC_KEYS,
  SEB_NONCE_QUERY,
  TYPING_PROOF_SPEC_V2,
  arrayBufferToHex,
  findCheckpointPublicKey,
  issueSebAttestationV1,
  issueSebNonce,
  validateSebReading,
  verifySebNonce,
} from '@typedcode/shared/checkpoint';
import type { CheckpointPublicKey } from '@typedcode/shared/checkpoint';
import { bodyErrorMessage, readJsonBodyLimited } from './body.js';
import {
  checkRequestRate,
  jsonResponse,
  rejectionResponse,
  resolveSigningKey,
  type CheckpointEnv,
  type CorsResponder,
  type SigningKeyEnv,
} from './checkpoint.js';
import { resolveCorsOrigin, type CorsEnv } from './cors.js';
import { verifyRequestToken } from './sessionTokenAuth.js';
import { reject, type Rejection, type StageResult } from './signingDecisions.js';

/** KV と Durable Object を使わないことを型に出す */
type SebEnv = SigningKeyEnv & Pick<CheckpointEnv, 'CHECKPOINT_SIGN_RATE_LIMITER'> & CorsEnv;

/** 検証を通った要求の送り手と、署名に使う鍵 */
interface Admission {
  sessionId: string;
  signer: { keyId: string; privateKey: CryptoKey };
  signingEntry: CheckpointPublicKey;
}

async function readBody(request: Request): Promise<StageResult<unknown>> {
  const read = await readJsonBodyLimited(request);
  return read.ok
    ? { ok: true, value: read.value }
    : reject(400, { error: bodyErrorMessage(read.kind), code: 'SCHEMA_INVALID' });
}

/** token → 署名鍵 → 要求の頻度の順に見る (checkpoint/sign と同じ順序・同じ関数) */
async function admit(
  body: unknown,
  env: SebEnv,
  registry: readonly CheckpointPublicKey[]
): Promise<StageResult<Admission>> {
  // SEB の記録を持てるのは typing-proof@2 だけ。発行できる仕様を足したら、その token は 400 SPEC_MISMATCH になる
  const token = await verifyRequestToken(
    { body, requestedSpec: TYPING_PROOF_SPEC_V2 },
    env.CHECKPOINT_SIGNING_KEY_ID,
    registry
  );
  if (!token.ok) return token;
  const { sessionId } = token.value;
  const signer = await resolveSigningKey(env, registry);
  if (!signer.ok) return signer;
  const rate = await checkRequestRate(env.CHECKPOINT_SIGN_RATE_LIMITER, sessionId);
  if (!rate.ok) return rate;
  const { keyId, key } = signer.value;
  // resolveSigningKey が registry にあることを確かめている
  const signingEntry = findCheckpointPublicKey(keyId, registry)!;
  return { ok: true, value: { sessionId, signer: { keyId, privateKey: key }, signingEntry } };
}

/** 署名の計算の失敗。原因はログにだけ出す */
function rejectSigningError(err: unknown): { ok: false; rejection: Rejection } {
  console.error('[seb] signing failed:', err);
  return reject(500, { error: 'Failed to sign', code: 'SIGNING_ERROR' });
}

async function issueNonce(
  request: Request,
  env: SebEnv,
  registry: readonly CheckpointPublicKey[]
): Promise<StageResult<{ nonce: string }>> {
  const read = await readBody(request);
  if (!read.ok) return read;
  const chainHash = (read.value as { chainHash?: unknown } | null)?.chainHash;
  if (typeof chainHash !== 'string' || !/^[0-9a-f]{64}$/.test(chainHash)) {
    return reject(400, { error: 'chainHash must be 64 lowercase hex characters', code: 'SCHEMA_INVALID' });
  }
  const admission = await admit(read.value, env, registry);
  if (!admission.ok) return admission;
  const { sessionId, signer } = admission.value;
  try {
    const nonce = await issueSebNonce(
      { sessionId, chainHash },
      { issuedAt: new Date().toISOString(), random: arrayBufferToHex(crypto.getRandomValues(new Uint8Array(16))) },
      signer
    );
    return { ok: true, value: { nonce } };
  } catch (err) {
    return rejectSigningError(err);
  }
}

/** 署名してよい URL か: 許可された editor の origin で、資格情報を含まず、クエリに同じ nonce が 1 つだけある */
function checkUrl(raw: string, nonce: string, env: CorsEnv): StageResult<void> {
  const url = URL.canParse(raw) ? new URL(raw) : null;
  // `blob:https://…` の origin は中の URL のものになるので、スキームも見る
  const isWebPage = url !== null && (url.protocol === 'https:' || url.protocol === 'http:');
  if (!isWebPage || url.username !== '' || url.password !== '' || resolveCorsOrigin(url.origin, env) === null) {
    return reject(400, { error: 'url is not a page of an allowed editor origin', code: 'URL_NOT_ALLOWED' });
  }
  const nonces = url.searchParams.getAll(SEB_NONCE_QUERY);
  if (nonces.length !== 1 || nonces[0] !== nonce) {
    return reject(400, { error: 'url must carry the same nonce exactly once', code: 'URL_NONCE_MISMATCH' });
  }
  return { ok: true, value: undefined };
}

async function attest(
  request: Request,
  env: SebEnv,
  registry: readonly CheckpointPublicKey[]
): Promise<StageResult<{ attestation: Awaited<ReturnType<typeof issueSebAttestationV1>> }>> {
  const read = await readBody(request);
  if (!read.ok) return read;
  const validation = validateSebReading(read.value);
  if (!validation.ok) return reject(400, { error: validation.reason, code: 'SCHEMA_INVALID' });
  const { reading } = validation;

  const admission = await admit(read.value, env, registry);
  if (!admission.ok) return admission;
  const { sessionId, signer, signingEntry } = admission.value;

  const now = Date.now();
  const nonce = await verifySebNonce(reading.nonce, signingEntry, now);
  if (!nonce.valid) {
    switch (nonce.reason) {
      case 'malformed':
      case 'signature-invalid':
        return reject(400, { error: 'nonce is invalid', code: 'NONCE_INVALID' });
      // 取り直せば通りうるもの (期限の外・発行の後に署名鍵が替わった)
      case 'key-changed':
      case 'issued-in-future':
      case 'expired':
        return reject(400, { error: 'nonce is no longer valid; obtain a new one', code: 'NONCE_EXPIRED' });
    }
  }
  if (nonce.payload.sessionId !== sessionId) {
    return reject(400, { error: 'nonce was issued for another session', code: 'NONCE_SESSION_MISMATCH' });
  }
  const url = checkUrl(reading.url, reading.nonce, env);
  if (!url.ok) return url;

  try {
    const attestation = await issueSebAttestationV1(
      { sessionId, chainHash: nonce.payload.chainHash, ...reading },
      { serverTimestamp: new Date(now).toISOString() },
      signer,
      signingEntry
    );
    return { ok: true, value: { attestation } };
  } catch (err) {
    return rejectSigningError(err);
  }
}

function respond(result: StageResult<object>, responder: CorsResponder): Response {
  return result.ok ? jsonResponse(result.value, 200, responder.cors()) : rejectionResponse(result.rejection, responder);
}

/** `POST /api/seb/nonce`: `{sessionStartToken, chainHash}` → `{nonce}` */
export async function handleSebNonce(
  request: Request,
  env: SebEnv,
  responder: CorsResponder,
  /** テスト用: 公開鍵 registry の差し替え (既定は本番 registry)。 */
  registry: readonly CheckpointPublicKey[] = CHECKPOINT_PUBLIC_KEYS
): Promise<Response> {
  return respond(await issueNonce(request, env, registry), responder);
}

/** `POST /api/seb/attest`: `{sessionStartToken, nonce, url, configKeyHash, browserExamKeyHash}` → `{attestation}` */
export async function handleSebAttest(
  request: Request,
  env: SebEnv,
  responder: CorsResponder,
  registry: readonly CheckpointPublicKey[] = CHECKPOINT_PUBLIC_KEYS
): Promise<Response> {
  return respond(await attest(request, env, registry), responder);
}
