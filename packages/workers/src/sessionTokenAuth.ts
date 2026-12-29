/**
 * 署名の要求に同送された session token の検証。署名済みチェックポイント (checkpoint.ts) と SEB の記録
 * (sebAttestation.ts) が、保存先にも署名鍵にも触れる前にここを通す (ADR-0027)。
 */

import {
  LEGACY_TYPING_PROOF_SPEC_ID,
  TYPING_PROOF_SPEC_V2,
  findCheckpointPublicKey,
  isIssuableSpecId,
  sessionTokenSpecOf,
  verifySessionStartToken,
  verifySessionTokenV2WithRegistry,
} from '@typedcode/shared/checkpoint';
import type {
  CheckpointPublicKey,
  IssuableSpecId,
  SessionStartToken,
  SessionStartTokenVerificationResult,
} from '@typedcode/shared/checkpoint';
import { judgeTokenUse, reject, type StageResult } from './signingDecisions.js';

/** body から取り出した token (形だけを見たもの。種類と署名は未検証) */
interface ExtractedSessionToken {
  payload: Record<string, unknown>;
  signature: string;
  keyId: string;
}

/**
 * リクエスト body から sessionStartToken を取り出す (形だけの緩い検査)。
 * 署名・registry・payload の実検証は、token の種類ごとの shared の検証器が行う (`verifyTokenBySpec`)。
 */
function extractSessionStartToken(parsed: unknown): ExtractedSessionToken | null {
  if (!parsed || typeof parsed !== 'object') return null;
  const raw = (parsed as Record<string, unknown>).sessionStartToken;
  if (!raw || typeof raw !== 'object') return null;
  const token = raw as Record<string, unknown>;
  if (!token.payload || typeof token.payload !== 'object') return null;
  if (typeof token.signature !== 'string' || typeof token.keyId !== 'string') return null;
  return raw as unknown as ExtractedSessionToken;
}

/**
 * token をその種類の検証器で検証する (#915)。どれも registry-only で、戻りの形は同じ (`environment` を含む)。
 * 種類 (`sessionTokenSpecOf`) は payload の名乗りで、名乗りと中身の食い違いは検証器が落とす。
 * `default` を置かない: 発行できる仕様を足して分岐を忘れると、別の仕様に寄らずに型検査が落ちる。
 */
function verifyTokenBySpec(
  token: ExtractedSessionToken,
  spec: IssuableSpecId,
  registry: readonly CheckpointPublicKey[]
): Promise<SessionStartTokenVerificationResult> {
  switch (spec) {
    case LEGACY_TYPING_PROOF_SPEC_ID:
      return verifySessionStartToken(token as unknown as SessionStartToken, registry);
    case TYPING_PROOF_SPEC_V2:
      return verifySessionTokenV2WithRegistry(token, registry);
  }
}

/** token の検証に要る、要求の側の値 */
export interface TokenRequest {
  body: unknown;
  /** 要求が名乗る sessionId。名乗らない要求 (SEB の記録) は省く */
  sessionId?: string;
  /** 要求が求める仕様。省けば token の種類に従う */
  requestedSpec: IssuableSpecId | undefined;
}

/** 検証を通った token */
export interface VerifiedToken {
  /** token の種類 (= 発行する署名の種類) */
  spec: IssuableSpecId;
  sessionId: string;
}

/** token の種類・署名・鍵を確かめ、この要求の署名に使ってよいかを見る */
export async function verifyRequestToken(
  { body, sessionId, requestedSpec }: TokenRequest,
  signingKeyId: string | undefined,
  registry: readonly CheckpointPublicKey[]
): Promise<StageResult<VerifiedToken>> {
  // ADR-0027 (#136): 署名は sessionStartToken 前提。sessionId はクライアント任意文字列
  // なので、新規 sessionId 連打で per-session 上限を回避する KV write 増幅 DoS に開いていた。
  // token は ECDSA でステートレス検証でき、sessionId を「Turnstile 1 回」に束縛する
  // (KV read より前に検証し、無認証リクエストには KV コストを一切払わない)。
  const token = extractSessionStartToken(body);
  if (!token) {
    return reject(401, { error: 'sessionStartToken is required (ADR-0027)', code: 'TOKEN_REQUIRED' });
  }
  // #915: cp の種類は token の種類で決まる (クライアントに選ばせない)。どの種類でもない token は署名を見ずに
  // TOKEN_INVALID (下の検証失敗と同じ扱い)。
  const claimedSpec = sessionTokenSpecOf(token);
  const tokenSpec = isIssuableSpecId(claimedSpec) ? claimedSpec : null;
  let result: SessionStartTokenVerificationResult;
  try {
    result = tokenSpec
      ? await verifyTokenBySpec(token, tokenSpec, registry)
      : { valid: false, reason: `Unrecognized session token kind: ${String(claimedSpec)}` };
  } catch (err) {
    console.error('[checkpoint] session token verification threw:', err);
    result = { valid: false, reason: 'Malformed session token' };
  }
  if (!result.valid || tokenSpec === null) {
    // 検証失敗の内部理由 (registry の keyId 等) は返さず固定文言。詳細はサーバログのみ。
    console.warn('[checkpoint] session token rejected:', result.reason);
    return reject(401, { error: 'Session start token is invalid', code: 'TOKEN_INVALID' });
  }
  // 検証を通った token の sessionId が文字列であることは、どの種類の検証器も確かめ済み
  const tokenSessionId = token.payload.sessionId as string;
  const use = judgeTokenUse({
    tokenPayload: token.payload,
    tokenSpec,
    tokenEnvironment: result.environment,
    signingEntry: signingKeyId ? findCheckpointPublicKey(signingKeyId, registry) : undefined,
    sessionId: sessionId ?? tokenSessionId,
    requestedSpec,
    nowMs: Date.now(),
  });
  return use.ok ? { ok: true, value: { spec: tokenSpec, sessionId: tokenSessionId } } : use;
}
