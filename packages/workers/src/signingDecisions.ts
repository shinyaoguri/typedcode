/**
 * /api/checkpoint/sign の判定のうち、保存先にも時計にも触れない部分。
 *
 * どれも引数だけで結果が決まる純関数で、現在時刻も引数で受け取る。呼ぶ順序は、KV の経路 (checkpoint.ts) と
 * Durable Object の経路 (sessionSigning.ts) が決める。断るときは応答とログの中身を `Rejection` で返し、応答を作って
 * ログに出すのは呼び出し側。
 */

import {
  LEGACY_TYPING_PROOF_SPEC_ID,
  SESSION_TOKEN_MAX_AGE_MS,
  isIdempotentSigningRetry,
} from '@typedcode/shared/checkpoint';
import type {
  CheckpointPublicKey,
  IssuableSpecId,
  SessionStartTokenVerificationResult,
  SignedCheckpointInput,
  SignedCheckpointPayloadV2,
  SignedEnvelopeV1,
} from '@typedcode/shared/checkpoint';

/** 署名 cp の envelope。種類は検証した token の種類で決まる (#915) */
export type IssuedCheckpointEnvelope = SignedEnvelopeV1<SignedCheckpointPayloadV2>;

export interface SessionRecord {
  /**
   * この record の cp をどの仕様で署名したか (#915)。項目の無い record (#915 より前に書かれたもの) は legacy。
   * legacy の発行はやめた (#938) が、それより前に書かれた record は期限 (30 日) まで残る。
   * 同じ sessionId / tabId で別の種類の token が来たら 409 `SPEC_MISMATCH` にし、cp の連鎖と冪等の返却が
   * 種類をまたがないようにする。
   */
  proofSpec?: IssuableSpecId | typeof LEGACY_TYPING_PROOF_SPEC_ID;
  firstSeenAt: string;
  lastCheckpointIndex: number;
  lastServerTimestamp: string;
  signedCount: number;
  /**
   * 直近に発行した envelope。冪等性のために保持する。
   *
   * 応答喪失 (network instability) からクライアントが同じ checkpointIndex で
   * 同内容の再要求を送ってきた場合、再署名せずこの envelope を返却する。
   * これがないと、サーバは KV 上で `lastCheckpointIndex` の単調性違反を理由に
   * 409 を返してしまい、その checkpoint は永久に失われる。
   *
   * legacy の record では中身も legacy の envelope だが、`judgeContinuation` が先に断るので返さない。
   */
  lastEnvelope?: IssuedCheckpointEnvelope;
}

export interface ErrorBody {
  error: string;
  /** `SESSION_RECORD_MISSING` のときだけ: サーバーの今の時刻 (ISO)。最後の署名からの経過をクライアントが測る (#1010) */
  serverTimestamp?: string;
  code:
    | 'SCHEMA_INVALID'
    | 'TOKEN_REQUIRED'
    | 'TOKEN_INVALID'
    | 'TOKEN_SESSION_MISMATCH'
    | 'TOKEN_EXPIRED'
    | 'SPEC_MISMATCH'
    | 'NON_MONOTONIC'
    | 'CHECKPOINT_CONFLICT'
    | 'SESSION_LIMIT_EXCEEDED'
    | 'TAB_LIMIT_EXCEEDED'
    | 'RATE_LIMITED'
    | 'SIGNING_KEY_NOT_CONFIGURED'
    | 'SIGNING_KEY_UNKNOWN'
    | 'SIGNING_KEY_MISMATCH'
    | 'SIGNING_KEY_INVALID'
    | 'SIGNING_ERROR'
    | 'SESSION_PERSIST_FAILED'
    | 'SESSION_RECORD_MISSING'
    | 'SESSION_STATE_UNAVAILABLE'
    // ここから SEB の記録 (sebAttestation.ts。#1052) だけが返すもの
    | 'NONCE_INVALID'
    | 'NONCE_EXPIRED'
    | 'NONCE_SESSION_MISMATCH'
    | 'URL_NOT_ALLOWED'
    | 'URL_NONCE_MISMATCH';
}

/** 署名を断る応答の中身 */
export interface Rejection {
  status: number;
  body: ErrorBody;
  /** 応答には載せず、サーバのログ (`console.warn`) にだけ出す文言 */
  warning?: string;
}

/** 段階の結果。`ok: false` なら、後の段階へ進まずにその応答を返す */
export type StageResult<T> = { ok: true; value: T } | { ok: false; rejection: Rejection };

export function reject(status: number, body: ErrorBody, warning?: string): { ok: false; rejection: Rejection } {
  return { ok: false, rejection: { status, body, ...(warning === undefined ? {} : { warning }) } };
}

/**
 * 1 (sessionId, tabId) あたり許容する最大 checkpoint 数 (DoS 防御の最後の砦)。
 * 名前は SESSION_ だが、KV record がタブ別 (`session:{sessionId}:{tabId}`) なのでタブ単位。
 */
export const SESSION_MAX_CHECKPOINTS = 50_000;

/**
 * token の鍵と署名鍵が同じ環境か (#321)。どちらかの環境が無い (型を通らない registry) ときは一致としない。
 */
function isSameKeyEnvironment(tokenEnvironment: unknown, signingEnvironment: unknown): boolean {
  return typeof tokenEnvironment === 'string' && tokenEnvironment === signingEnvironment;
}

/** 署名の検証を通った token と、その token で署名してよいかを決めるのに要る値 */
export interface TokenUseContext {
  tokenPayload: Record<string, unknown>;
  tokenSpec: IssuableSpecId;
  tokenEnvironment: SessionStartTokenVerificationResult['environment'];
  /** 署名鍵の registry のエントリ (未設定・未登録なら undefined) */
  signingEntry: CheckpointPublicKey | undefined;
  /** 要求の sessionId */
  sessionId: string;
  /** 要求の proofSpec (省略なら undefined) */
  requestedSpec: IssuableSpecId | undefined;
  nowMs: number;
}

/** 署名の検証を通った token を、この要求の署名に使ってよいか (鍵の環境 → sessionId → 期限 → 仕様の順) */
export function judgeTokenUse(context: TokenUseContext): { ok: true } | { ok: false; rejection: Rejection } {
  const { tokenPayload, tokenSpec, tokenEnvironment, signingEntry, sessionId, requestedSpec, nowMs } = context;
  // #321: 自分の署名鍵と同じ環境の鍵で発行された token だけを受け入れる。registry には production と staging の
  // 鍵が並ぶので、環境を見ないと本番の Worker が staging の Worker の発行した token で署名してしまう。
  // 署名鍵が registry に無い (未設定・未登録) ときはここでは判定しない: その後の getSigningKey が 500 で止め、
  // 署名は出ない。環境の無い registry のエントリは一致とみなさない (fail-closed)。
  if (signingEntry && !isSameKeyEnvironment(tokenEnvironment, signingEntry.environment)) {
    // クライアントには固定文言 (内部の環境名・keyId はサーバログのみ。検証失敗の TOKEN_INVALID と同じ方針)。
    return reject(
      401,
      { error: 'Session start token is invalid', code: 'TOKEN_INVALID' },
      `[checkpoint] session token rejected: token key environment ${String(tokenEnvironment)} does not match signing key environment ${String(signingEntry.environment)}`
    );
  }
  if (tokenPayload.sessionId !== sessionId) {
    return reject(401, {
      error: 'Session start token does not match the request sessionId',
      code: 'TOKEN_SESSION_MISMATCH',
    });
  }
  // #227: token の最大有効期間。無期限だと KV の TTL (30 日) ごとに signedCount とタブ台帳がリセットされ、
  // 漏洩した token が恒久的な bearer として残る。検査は**この sign 経路だけ**に置く
  // (検証器も verifySessionStartToken を呼ぶので、共有側に age を入れると過去の proof の採点が壊れる)。
  // 未来の issuedAt は弾かない: 作れるのは署名鍵を持つ者だけで、その者は sign API を経由しなくてよい。
  // 判定は KV read より前なので、期限切れの token には KV コストを払わない。
  // issuedAt が Date.parse で読める文字列であることは、どの種類の検証器も確かめ済み
  const tokenIssuedAtMs = Date.parse(tokenPayload.issuedAt as string);
  if (nowMs - tokenIssuedAtMs > SESSION_TOKEN_MAX_AGE_MS) {
    return reject(401, { error: 'Session start token has expired; obtain a new one', code: 'TOKEN_EXPIRED' });
  }
  // #915: 要求した cp の種類が token の種類と違えば拒否する (発行できる仕様が 1 つの間は起きない)。
  // 省略は token の種類に従う。token の検証の後・KV read より前。
  if (requestedSpec !== undefined && requestedSpec !== tokenSpec) {
    return reject(400, { error: 'proofSpec does not match the session start token', code: 'SPEC_MISMATCH' });
  }
  return { ok: true };
}

/** 読み取った record (無ければ null) の続きとして署名してよいか (仕様の一致と、record の欠落) */
export function judgeContinuation(
  existing: SessionRecord | null,
  checkpointIndex: number,
  tokenSpec: IssuableSpecId,
  nowIso: string
): { ok: true } | { ok: false; rejection: Rejection } {
  // #915: 既存の record と token の種類が違えば署名しない。同じ sessionId で複数の種類の token を取ったとき、
  // cp の連鎖 (previousSignedCheckpointHash) と冪等の返却 (lastEnvelope) が種類をまたがないようにする。
  // 項目の無い record は legacy (#915 より前に書かれたもの)。
  if (existing && (existing.proofSpec ?? LEGACY_TYPING_PROOF_SPEC_ID) !== tokenSpec) {
    return reject(409, { error: 'This session was signed under a different proof spec', code: 'SPEC_MISMATCH' });
  }

  // #1010: 2 つ目以降の cp なのに record が無い。初回の保存に失敗したときは署名を返さない (`saveRecord` の 503) ので、
  // ここに来るのは record の期限切れか、別コロへの伝播の遅れ (#151) だけ。署名すると別の firstSeenAt になって proof に
  // 載せられず、record まで書くと、次の cp が同じ index で衝突し (期限切れ)、正しい record を上書きする (伝播の遅れ)。
  // 署名も保存もせずに断る。どちらなのかは、最後の署名からの経過でクライアントが見分ける。
  if (!existing && checkpointIndex > 0) {
    return reject(
      409,
      {
        error: 'No signing record for this tab; it has expired or has not propagated yet',
        code: 'SESSION_RECORD_MISSING',
        serverTimestamp: nowIso,
      },
      '[checkpoint] session record missing for a non-first checkpoint (expired or not yet propagated)'
    );
  }
  return { ok: true };
}

/** 既存の record に対する判定の結果 */
export type RecordVerdict =
  | { kind: 'sign' }
  /** 応答喪失からの再送。新たに署名せず、前回の envelope をそのまま返す (ADR-0003) */
  | { kind: 'replay'; envelope: IssuedCheckpointEnvelope }
  | { kind: 'reject'; rejection: Rejection };

/** 既存の record に対して、再送・衝突・単調性・件数の上限をこの順に見る。record が無い (初回) なら署名へ進む */
export function judgeAgainstRecord(input: SignedCheckpointInput, existing: SessionRecord | null): RecordVerdict {
  if (!existing) return { kind: 'sign' };
  // 冪等性チェック: クライアントが「応答喪失からのリトライ」で同じ checkpointIndex
  // を再送してきた場合、内容一致なら新たに署名せず前回の envelope をそのまま返す。
  // これがないと NON_MONOTONIC 扱いでクライアントが詰む。
  if (input.checkpointIndex === existing.lastCheckpointIndex && existing.lastEnvelope) {
    if (isIdempotentSigningRetry(input, existing.lastEnvelope.payload)) {
      return { kind: 'replay', envelope: existing.lastEnvelope };
    }
    // 同じ index で別内容 — 本物の衝突 (sessionId 重複生成 or 改竄)
    return rejectVerdict(409, {
      error: `checkpointIndex ${input.checkpointIndex} already signed with different content`,
      code: 'CHECKPOINT_CONFLICT',
    });
  }
  if (input.checkpointIndex <= existing.lastCheckpointIndex) {
    return rejectVerdict(409, {
      error: `checkpointIndex must be strictly greater than ${existing.lastCheckpointIndex}`,
      code: 'NON_MONOTONIC',
    });
  }
  if (existing.signedCount >= SESSION_MAX_CHECKPOINTS) {
    return rejectVerdict(429, {
      error: `Session signedCount exceeds limit (${SESSION_MAX_CHECKPOINTS})`,
      code: 'SESSION_LIMIT_EXCEEDED',
    });
  }
  return { kind: 'sign' };
}

function rejectVerdict(status: number, body: ErrorBody): RecordVerdict {
  return { kind: 'reject', rejection: { status, body } };
}
