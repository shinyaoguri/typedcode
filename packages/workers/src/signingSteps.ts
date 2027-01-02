/**
 * /api/checkpoint/sign の手順のうち、記録の保存先 (KV / Durable Object) によらない部分と、KV の記録の読み取り。
 *
 * KV の経路 (checkpoint.ts) と Durable Object の経路 (sessionSigning.ts) の両方が使う。どちらで署名しても、
 * 同じ record の形・時刻の決め方・応答になるように、ここに 1 つだけ置く (ADR-1416)。
 */

import {
  LEGACY_TYPING_PROOF_SPEC_ID,
  SESSION_TOKEN_MAX_AGE_MS,
  TYPING_PROOF_SPEC_V2,
  isIssuableSpecId,
  signCheckpointV2,
} from '@typedcode/shared/checkpoint';
import type {
  IssuableSpecId,
  SignedCheckpointInput,
  SignedCheckpointServerContext,
  SignedCheckpointSigner,
} from '@typedcode/shared/checkpoint';
import {
  reject,
  type Rejection,
  type IssuedCheckpointEnvelope,
  type SessionRecord,
  type StageResult,
} from './signingDecisions.js';

/** 解決済みの署名鍵 (`getSigningKey` の戻り) */
export interface ResolvedSigner {
  keyId: string;
  key: CryptoKey;
}

/**
 * KV キーの単一定義 (#297)。record と台帳は**接頭辞で名前空間を分ける**: かつて台帳を
 * `session:{sessionId}:tabs` に置いていたため、tabId=`tabs` の record と同じキーになり
 * 台帳が壊れた。ID の文字種は shared の validator が `[A-Za-z0-9._-]` に限るので、区切り
 * `:` による `a:b`/`c` ↔ `a`/`b:c` の衝突も起きない。
 *
 * record キーは据え置き (変えると進行中セッションが新しい firstSeenAt で署名され、#151
 * ガードで署名が止まる)。旧台帳キーは読まれなくなり TTL で自然消滅する。
 */
export function sessionRecordKey(sessionId: string, tabId: string): string {
  return `session:${sessionId}:${tabId}`;
}

export function tabRegistryKey(sessionId: string): string {
  return `tabs:${sessionId}`;
}

/**
 * session record とタブ台帳の TTL (秒、30 日)。record の期限は署名のたびに延びるので、最後の署名から 30 日までは
 * 課題を再開しても同じ firstSeenAt で署名を続けられる (#1010)。token の最大有効期間に揃える: これより短いと、
 * token が生きているのに record だけが消えて、以後の署名が付かない。過ぎたら `SESSION_RECORD_MISSING` で断る。
 */
export const SESSION_TTL_SECONDS = SESSION_TOKEN_MAX_AGE_MS / 1000;

/**
 * 1 セッションあたり許容する最大タブ数 (ADR-0027)。
 * sessionStartToken 前提化で sessionId は Turnstile 1 回に束縛されるが、tabId は
 * クライアント任意文字列のまま (class の N 問タブは token 発行時点で数が確定しない)。
 * tabId 連打による KV キー増幅を「1 Turnstile → 最大 N キー」に抑える蓋。
 * class バンドルの現実的な問題数 (≤30 程度) に大きく余裕を持たせた値。
 */
export const MAX_TABS_PER_SESSION = 64;

/**
 * 保存された session record の実行時形検査 (#297)。
 * KV の `get<T>('json')` も Durable Object の `kv.get<T>()` も、cast するだけで形を保証しない。ハンドラが読むフィールドだけを見る。
 */
export function isSessionRecord(v: unknown): v is SessionRecord {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  if (typeof r.firstSeenAt !== 'string') return false;
  if (!Number.isInteger(r.lastCheckpointIndex) || !Number.isInteger(r.signedCount)) return false;
  // proofSpec は無ければ legacy (#915 より前の record)。あるなら、発行できる仕様か、発行をやめた legacy (#938) の識別子で
  // あること。legacy の record は 30 日残りうるので、壊れた record (503) とは扱わず、仕様の違い (409) として断る
  if (r.proofSpec !== undefined && r.proofSpec !== LEGACY_TYPING_PROOF_SPEC_ID && !isIssuableSpecId(r.proofSpec)) {
    return false;
  }
  // lastEnvelope は冪等判定で `.payload` を読むので、あるなら payload を持つオブジェクトであること
  if (r.lastEnvelope !== undefined) {
    const envelope = r.lastEnvelope as Record<string, unknown> | null;
    if (!envelope || typeof envelope !== 'object' || !envelope.payload || typeof envelope.payload !== 'object') {
      return false;
    }
  }
  return true;
}

/** 記録を読めない・保存先に届かないときの応答。記録が「無い」ときと混同しない (#151)。editor は待って再送する */
export function rejectStateUnavailable(): { ok: false; rejection: Rejection } {
  return reject(503, {
    error: 'Failed to read session state; retry the signing request',
    code: 'SESSION_STATE_UNAVAILABLE',
  });
}

/** タブ数の上限を超えたときの応答 */
export function rejectTabLimit(): { ok: false; rejection: Rejection } {
  return reject(429, {
    error: `Session tab count exceeds limit (${MAX_TABS_PER_SESSION})`,
    code: 'TAB_LIMIT_EXCEEDED',
  });
}

/** KV から session record を読む (best-effort: eventual consistent)。無ければ null */
export async function readRecord(kv: KVNamespace, sessionKey: string): Promise<StageResult<SessionRecord | null>> {
  // KV read の失敗は「existing = null」と混同してはいけない (#153/#151): null 扱いにすると
  // 既存セッションに新しい firstSeenAt で署名してしまい、verifier の firstSeenAt 完全一致
  // 要求により proof 全体が検証不能になる。必ず 503 でクライアントにリトライさせる。
  try {
    const stored = await kv.get<unknown>(sessionKey, 'json');
    if (stored !== null && !isSessionRecord(stored)) {
      // 不正形の record も「読めなかった」扱い。null に倒すと別の firstSeenAt で署名してしまう。
      // ログに残るので KV のキー (sessionId と tabId を含む) は載せない (docs/runbook.md)
      throw new Error('malformed session record');
    }
    return { ok: true, value: stored };
  } catch (err) {
    console.error('[checkpoint] KV read failed:', err);
    return rejectStateUnavailable();
  }
}

/**
 * 署名する serverTimestamp を前回値より厳密に大きくする (#226)。
 * `max(now, last + 1ms)`。前回値が無い / ISO として読めないときは now のまま
 * (読めない値で署名を止めない。record の形検査は lastServerTimestamp を見ない)。
 * クランプが発動したら Workers Logs に残す。sessionId は出さない (差分だけ)。
 */
export function clampServerTimestamp(nowIso: string, lastServerTimestamp: string | undefined): string {
  if (lastServerTimestamp === undefined) return nowIso;
  const last = Date.parse(lastServerTimestamp);
  const now = Date.parse(nowIso);
  if (Number.isNaN(last) || Number.isNaN(now) || now > last) return nowIso;
  const clamped = new Date(last + 1).toISOString();
  console.warn(`[checkpoint] serverTimestamp clamped to previous + 1ms (wall clock behind by ${last - now}ms)`);
  return clamped;
}

/** cp に token の種類と同じ仕様で署名する (#915。`default` を置かない理由は `verifyTokenBySpec` と同じ) */
function signCheckpointBySpec(
  spec: IssuableSpecId,
  input: SignedCheckpointInput,
  serverContext: SignedCheckpointServerContext,
  signer: SignedCheckpointSigner
): Promise<IssuedCheckpointEnvelope> {
  switch (spec) {
    case TYPING_PROOF_SPEC_V2:
      return signCheckpointV2(input, serverContext, signer);
  }
}

/** cp への署名 (種類は token の種類。#915) */
async function issueEnvelope(
  tokenSpec: IssuableSpecId,
  input: SignedCheckpointInput,
  serverContext: SignedCheckpointServerContext,
  signer: ResolvedSigner
): Promise<StageResult<IssuedCheckpointEnvelope>> {
  try {
    const checkpointSigner = { keyId: signer.keyId, privateKey: signer.key };
    return { ok: true, value: await signCheckpointBySpec(tokenSpec, input, serverContext, checkpointSigner) };
  } catch (err) {
    // 内部例外メッセージはクライアントに返さず固定文言にする。詳細はサーバログのみ。
    console.error('[checkpoint] signing failed:', err);
    return reject(500, { error: 'Failed to sign checkpoint', code: 'SIGNING_ERROR' });
  }
}

/** 記録の続きとして署名した結果。`record` は、次の署名のために保存する値 */
export interface SignedCheckpoint {
  envelope: IssuedCheckpointEnvelope;
  record: SessionRecord;
}

/**
 * 時刻を決めて署名し、保存する record を作る (保存は呼び出し側)。
 *
 * serverTimestamp の単調クランプ (#226): verifier は連続する cp の serverTimestamp の
 * 厳密増加を要求する。コロ / マシン間のクロックスキューで壁時計が前回署名より戻っても
 * 正直な proof を落とさないよう、前回値 +1ms を下限にする。既に読んだ record を使うので
 * 保存先の読み書きは増えない。冪等再送 (前回 envelope を返す) はここに来ないので対象外。
 */
export async function signNextCheckpoint(
  tokenSpec: IssuableSpecId,
  input: SignedCheckpointInput,
  existing: SessionRecord | null,
  nowIso: string,
  signer: ResolvedSigner
): Promise<StageResult<SignedCheckpoint>> {
  const firstSeenAt = existing?.firstSeenAt ?? nowIso;
  const serverTimestamp = clampServerTimestamp(nowIso, existing?.lastServerTimestamp);
  const issued = await issueEnvelope(tokenSpec, input, { serverTimestamp, firstSeenAt }, signer);
  if (!issued.ok) return issued;
  const envelope = issued.value;
  const record: SessionRecord = {
    proofSpec: tokenSpec,
    firstSeenAt,
    lastCheckpointIndex: input.checkpointIndex,
    lastServerTimestamp: serverTimestamp,
    signedCount: (existing?.signedCount ?? 0) + 1,
    lastEnvelope: envelope,
  };
  return { ok: true, value: { envelope, record } };
}
