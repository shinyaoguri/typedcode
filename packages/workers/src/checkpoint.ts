/**
 * /api/checkpoint/sign + /api/checkpoint/public-keys ハンドラ。
 *
 * 設計:
 * - サーバは最小限の KV 状態 (session:{sessionId}:{tabId}) のみ保持する (タブ毎)。
 *   加えて per-session のタブ台帳 (tabs:{sessionId}) を持つ (ADR-0027 のタブ上限)。
 * - 厳密な単調性は verifier 側の連鎖チェックで保証。サーバ側は best-effort で
 *   非単調 / セッション上限超過を弾く。serverTimestamp だけは verifier が厳密増加を
 *   要求するため、署名前に前回値 +1ms でクランプする (#226。同一 KV record の範囲で)。
 * - firstSeenAt は KV 初回書込時に確定し、それ以降は固定。verifier はすべての
 *   envelope で firstSeenAt が一致することを要求するので、sessionId 乗っ取りに
 *   対する追加の防御線となる。
 */

import {
  CHECKPOINT_PUBLIC_KEYS,
  LEGACY_TYPING_PROOF_SPEC_ID,
  SESSION_TOKEN_MAX_AGE_MS,
  TYPING_PROOF_SPEC_V1,
  TYPING_PROOF_SPEC_V2,
  checkRegistryKeyValidityAt,
  createSignedCheckpointEnvelope,
  findCheckpointPublicKey,
  isIdempotentSigningRetry,
  isIssuableSpecId,
  sessionTokenSpecOf,
  signCheckpointV1,
  signCheckpointV2,
  validateSignedCheckpointInput,
  verifySessionStartToken,
  verifySessionTokenV1WithRegistry,
  verifySessionTokenV2WithRegistry,
} from '@typedcode/shared/checkpoint';
import type {
  CheckpointPublicKey,
  IssuableSpecId,
  SessionStartToken,
  SessionStartTokenVerificationResult,
  SignedCheckpointEnvelope,
  SignedCheckpointInput,
  SignedCheckpointPayloadV1,
  SignedCheckpointPayloadV2,
  SignedCheckpointServerContext,
  SignedCheckpointSigner,
  SignedEnvelopeV1,
} from '@typedcode/shared/checkpoint';
import { MAX_JSON_BODY_BYTES, readJsonBodyLimited } from './body.js';
import { readRequestedProofSpec } from './proofSpec.js';

export interface CheckpointEnv {
  CHECKPOINT_SESSIONS: KVNamespace;
  /** ECDSA-P256 秘密鍵 JWK を JSON 文字列で注入 */
  CHECKPOINT_SIGNING_KEY_JWK?: string;
  /** 秘密鍵に対応する keyId (CHECKPOINT_PUBLIC_KEYS に存在する必要あり) */
  CHECKPOINT_SIGNING_KEY_ID?: string;
}

/** 署名 cp の envelope。種類は検証した token の種類で決まる (#915) */
type IssuedCheckpointEnvelope =
  | SignedCheckpointEnvelope
  | SignedEnvelopeV1<SignedCheckpointPayloadV1>
  | SignedEnvelopeV1<SignedCheckpointPayloadV2>;

interface SessionRecord {
  /**
   * この record の cp をどの仕様で署名したか (#915)。項目の無い record (#915 より前に書かれたもの) は legacy。
   * 同じ sessionId / tabId で別の種類の token が来たら 409 `SPEC_MISMATCH` にし、cp の連鎖と冪等の返却が
   * 種類をまたがないようにする。
   */
  proofSpec?: IssuableSpecId;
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
   */
  lastEnvelope?: IssuedCheckpointEnvelope;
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

/**
 * KV に保存された session record の実行時形検査 (#297)。
 * `get<T>('json')` は cast するだけで形を保証しない。ハンドラが読むフィールドだけを見る。
 */
function isSessionRecord(v: unknown): v is SessionRecord {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  if (typeof r.firstSeenAt !== 'string') return false;
  if (!Number.isInteger(r.lastCheckpointIndex) || !Number.isInteger(r.signedCount)) return false;
  // proofSpec は無ければ legacy (#915 より前の record)。あるなら発行できる仕様の識別子であること
  if (r.proofSpec !== undefined && !isIssuableSpecId(r.proofSpec)) return false;
  // lastEnvelope は冪等判定で `.payload` を読むので、あるなら payload を持つオブジェクトであること
  if (r.lastEnvelope !== undefined) {
    const envelope = r.lastEnvelope as Record<string, unknown> | null;
    if (!envelope || typeof envelope !== 'object' || !envelope.payload || typeof envelope.payload !== 'object') {
      return false;
    }
  }
  return true;
}

/** KV に保存されたタブ台帳の実行時形検査 (#297)。 */
function isTabRegistry(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((t) => typeof t === 'string');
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
function sessionRecordKey(sessionId: string, tabId: string): string {
  return `session:${sessionId}:${tabId}`;
}

function tabRegistryKey(sessionId: string): string {
  return `tabs:${sessionId}`;
}

/**
 * session record とタブ台帳の TTL (秒、30 日)。record の期限は署名のたびに延びるので、最後の署名から 30 日までは
 * 課題を再開しても同じ firstSeenAt で署名を続けられる (#1010)。token の最大有効期間に揃える: これより短いと、
 * token が生きているのに record だけが消えて、以後の署名が付かない。過ぎたら `SESSION_RECORD_MISSING` で断る。
 */
const SESSION_TTL_SECONDS = SESSION_TOKEN_MAX_AGE_MS / 1000;

/**
 * 1 (sessionId, tabId) あたり許容する最大 checkpoint 数 (DoS 防御の最後の砦)。
 * 名前は SESSION_ だが、KV record がタブ別 (`session:{sessionId}:{tabId}`) なのでタブ単位。
 */
const SESSION_MAX_CHECKPOINTS = 50_000;

/**
 * 1 セッションあたり許容する最大タブ数 (ADR-0027)。
 * sessionStartToken 前提化で sessionId は Turnstile 1 回に束縛されるが、tabId は
 * クライアント任意文字列のまま (class の N 問タブは token 発行時点で数が確定しない)。
 * tabId 連打による KV キー増幅を「1 Turnstile → 最大 N キー」に抑える蓋。
 * class バンドルの現実的な問題数 (≤30 程度) に大きく余裕を持たせた値。
 */
const MAX_TABS_PER_SESSION = 64;

interface CorsResponder {
  cors(extraHeaders?: Record<string, string>): HeadersInit;
}

interface ErrorBody {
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
    | 'SIGNING_KEY_NOT_CONFIGURED'
    | 'SIGNING_KEY_UNKNOWN'
    | 'SIGNING_KEY_MISMATCH'
    | 'SIGNING_KEY_INVALID'
    | 'SIGNING_ERROR'
    | 'SESSION_PERSIST_FAILED'
    | 'SESSION_RECORD_MISSING'
    | 'SESSION_STATE_UNAVAILABLE';
}

function jsonResponse(body: unknown, status: number, cors: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...cors,
    },
  });
}

let cachedPrivateKey: { keyId: string; jwkText: string; key: CryptoKey } | null = null;

function signingKeyError(code: ErrorBody['code'], message: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { code }, extra);
}

/** JWK の公開鍵部分 (kty / crv / x / y) が一致するか。秘密成分 (d) は比較にも出力にも使わない。 */
function samePublicKeyParts(a: JsonWebKey, b: JsonWebKey): boolean {
  return a.kty === b.kty && a.crv === b.crv && a.x === b.x && a.y === b.y;
}

/**
 * checkpoint 署名鍵 (ECDSA-P256 private) をロードする。
 * ADR-0017 の session/start トークン署名もこの鍵を流用する (運用一系統)。
 *
 * 署名の前に毎回、次を保証する (#285):
 * - **registry に居る keyId であること** (キャッシュより前に判定する)
 * - **registry エントリが今この時点で有効であること** (`status: revoked` / 有効期間外 / 日時不正は拒否)。
 *   キャッシュヒット時も毎回判定する (isolate の寿命中に registry の有効期間が切れうる)
 * - **env の秘密 JWK が registry の公開鍵と対であること** (JWK だけを別鍵に差し替えた運用ミスを
 *   署名前に検知する。検証側は registry の公開鍵で検証するので、不一致のまま署名すると全 proof が壊れる)
 *
 * キャッシュは `keyId` と JWK 文字列の**両方**が一致するときだけ再利用する。ローテは必ず keyId の
 * 変更を伴う (同一 keyId の JWK 差し替えはガードで 500)。
 * 鍵の環境 (#321) はここでは見ない。token の鍵と署名鍵の環境の一致は `handleSignCheckpoint` が token の検証の
 * 直後 (KV read より前) に確かめる。Worker の `ENVIRONMENT` と署名鍵の環境の一致は確かめていない。
 *
 * エラーの `code` は `SIGNING_KEY_NOT_CONFIGURED` / `SIGNING_KEY_UNKNOWN` / `SIGNING_KEY_INVALID` /
 * `SIGNING_KEY_MISMATCH`。JWK の parse / import 失敗は code なしで throw する (呼び出し側で SIGNING_ERROR)。
 * keyId・理由は例外に載せるがログ専用で、JWK の値は例外にもログにも出さない。
 */
export async function getSigningKey(
  env: CheckpointEnv,
  registry: readonly CheckpointPublicKey[] = CHECKPOINT_PUBLIC_KEYS,
  nowMs: number = Date.now()
): Promise<{ keyId: string; key: CryptoKey }> {
  const keyId = env.CHECKPOINT_SIGNING_KEY_ID;
  const jwkText = env.CHECKPOINT_SIGNING_KEY_JWK;
  if (!jwkText || !keyId) {
    throw signingKeyError('SIGNING_KEY_NOT_CONFIGURED', 'Signing key not configured');
  }

  // registry を必ず明示して引く (省略すると shared 内部の registry を見てしまい、注入が効かない)。
  const entry = findCheckpointPublicKey(keyId, registry);
  if (!entry) {
    throw signingKeyError('SIGNING_KEY_UNKNOWN', `Signing keyId not in registry: ${keyId}`);
  }

  const verdict = checkRegistryKeyValidityAt(entry, nowMs);
  if (!verdict.ok) {
    throw signingKeyError('SIGNING_KEY_INVALID', `Signing key ${keyId} is not valid now: ${verdict.code}`, {
      reason: verdict.code,
      ...(verdict.code === 'malformed-date' ? { field: verdict.field } : {}),
    });
  }
  if (verdict.revokedAfterAnchor) {
    // revokedAt が未来の鍵: 署名は許すが、失効が迫っているので運用者に気付かせる。
    console.warn(`[checkpoint] signing key ${keyId} has a scheduled revokedAt; rotate before it takes effect`);
  }

  if (cachedPrivateKey && cachedPrivateKey.keyId === keyId && cachedPrivateKey.jwkText === jwkText) {
    return cachedPrivateKey;
  }

  let jwk: JsonWebKey;
  try {
    jwk = JSON.parse(jwkText) as JsonWebKey;
  } catch {
    // JSON.parse のエラー文には入力 (= 秘密鍵) の断片が含まれうるので、原因の例外は載せない。
    throw new Error('Signing key JWK is not valid JSON');
  }
  if (!samePublicKeyParts(jwk, entry.publicKeyJwk)) {
    throw signingKeyError(
      'SIGNING_KEY_MISMATCH',
      `Signing key JWK does not match the registry public key for keyId ${keyId}`
    );
  }
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  cachedPrivateKey = { keyId, jwkText, key };
  return cachedPrivateKey;
}

/**
 * token の鍵と署名鍵が同じ環境か (#321)。どちらかの環境が無い (型を通らない registry) ときは一致としない。
 */
function isSameKeyEnvironment(tokenEnvironment: unknown, signingEnvironment: unknown): boolean {
  return typeof tokenEnvironment === 'string' && tokenEnvironment === signingEnvironment;
}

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
    case TYPING_PROOF_SPEC_V1:
      return verifySessionTokenV1WithRegistry(token, registry);
    case TYPING_PROOF_SPEC_V2:
      return verifySessionTokenV2WithRegistry(token, registry);
  }
}

/** cp に token の種類と同じ仕様で署名する (#915。`default` を置かない理由は `verifyTokenBySpec` と同じ) */
function signCheckpointBySpec(
  spec: IssuableSpecId,
  input: SignedCheckpointInput,
  serverContext: SignedCheckpointServerContext,
  signer: SignedCheckpointSigner
): Promise<IssuedCheckpointEnvelope> {
  switch (spec) {
    case LEGACY_TYPING_PROOF_SPEC_ID:
      return createSignedCheckpointEnvelope(input, serverContext, signer);
    case TYPING_PROOF_SPEC_V1:
      return signCheckpointV1(input, serverContext, signer);
    case TYPING_PROOF_SPEC_V2:
      return signCheckpointV2(input, serverContext, signer);
  }
}

export async function handleSignCheckpoint(
  request: Request,
  env: CheckpointEnv,
  responder: CorsResponder,
  /** テスト用: token 検証と署名鍵ガードに使う公開鍵 registry の差し替え (既定は本番 registry)。 */
  keyRegistry: readonly CheckpointPublicKey[] = CHECKPOINT_PUBLIC_KEYS
): Promise<Response> {
  // 本文は読み込み中に上限 (MAX_JSON_BODY_BYTES) を強制する。Content-Length の欠落・詐称・chunked でも
  // 実バイトで打ち切り、巨大 body を全部バッファしてから弾くことはしない (#285)。
  const read = await readJsonBodyLimited(request);
  if (!read.ok) {
    const error =
      read.kind === 'too_large'
        ? `Request body exceeds ${MAX_JSON_BODY_BYTES} bytes`
        : read.kind === 'invalid_json'
          ? 'Invalid JSON body'
          : 'Invalid request body';
    return jsonResponse({ error, code: 'SCHEMA_INVALID' } satisfies ErrorBody, 400, responder.cors());
  }
  const parsed = read.value;

  const validation = validateSignedCheckpointInput(parsed);
  if (!validation.ok) {
    return jsonResponse(
      { error: validation.reason, code: 'SCHEMA_INVALID' } satisfies ErrorBody,
      400,
      responder.cors()
    );
  }
  const input = validation.input;
  // #915: 任意の proofSpec。値域の外は SCHEMA_INVALID (token の種類との照合は token の検証の後)
  const requested = readRequestedProofSpec(parsed);
  if (!requested.ok) {
    return jsonResponse({ error: requested.reason, code: 'SCHEMA_INVALID' } satisfies ErrorBody, 400, responder.cors());
  }

  // ADR-0027 (#136): 署名は sessionStartToken 前提。sessionId はクライアント任意文字列
  // なので、新規 sessionId 連打で per-session 上限を回避する KV write 増幅 DoS に開いていた。
  // token は ECDSA でステートレス検証でき、sessionId を「Turnstile 1 回」に束縛する
  // (KV read より前に検証し、無認証リクエストには KV コストを一切払わない)。
  const sessionStartToken = extractSessionStartToken(parsed);
  if (!sessionStartToken) {
    return jsonResponse(
      {
        error: 'sessionStartToken is required to sign checkpoints (ADR-0027)',
        code: 'TOKEN_REQUIRED',
      } satisfies ErrorBody,
      401,
      responder.cors()
    );
  }
  // #915: cp の種類は token の種類で決まる (クライアントに選ばせない)。どの種類でもない token は署名を見ずに
  // TOKEN_INVALID (下の検証失敗と同じ扱い)。
  const claimedSpec = sessionTokenSpecOf(sessionStartToken);
  const tokenSpec = isIssuableSpecId(claimedSpec) ? claimedSpec : null;
  let tokenResult: SessionStartTokenVerificationResult;
  try {
    tokenResult = tokenSpec
      ? await verifyTokenBySpec(sessionStartToken, tokenSpec, keyRegistry)
      : { valid: false, reason: `Unrecognized session token kind: ${String(claimedSpec)}` };
  } catch (err) {
    console.error('[checkpoint] session token verification threw:', err);
    tokenResult = { valid: false, reason: 'Malformed session token' };
  }
  if (!tokenResult.valid || tokenSpec === null) {
    // 検証失敗の内部理由 (registry の keyId 等) は返さず固定文言。詳細はサーバログのみ。
    console.warn('[checkpoint] session token rejected:', tokenResult.reason);
    return jsonResponse(
      { error: 'Session start token is invalid', code: 'TOKEN_INVALID' } satisfies ErrorBody,
      401,
      responder.cors()
    );
  }
  // #321: 自分の署名鍵と同じ環境の鍵で発行された token だけを受け入れる。registry には production と staging の
  // 鍵が並ぶので、環境を見ないと本番の Worker が staging の Worker の発行した token で署名してしまう。
  // 署名鍵が registry に無い (未設定・未登録) ときはここでは判定しない: その後の getSigningKey が 500 で止め、
  // 署名は出ない。環境の無い registry のエントリは一致とみなさない (fail-closed)。
  const signingEntry = env.CHECKPOINT_SIGNING_KEY_ID
    ? findCheckpointPublicKey(env.CHECKPOINT_SIGNING_KEY_ID, keyRegistry)
    : undefined;
  if (signingEntry && !isSameKeyEnvironment(tokenResult.environment, signingEntry.environment)) {
    // クライアントには固定文言 (内部の環境名・keyId はサーバログのみ。上の TOKEN_INVALID と同じ方針)。
    console.warn(
      `[checkpoint] session token rejected: token key environment ${String(tokenResult.environment)} does not match signing key environment ${String(signingEntry.environment)}`
    );
    return jsonResponse(
      { error: 'Session start token is invalid', code: 'TOKEN_INVALID' } satisfies ErrorBody,
      401,
      responder.cors()
    );
  }
  if (sessionStartToken.payload.sessionId !== input.sessionId) {
    return jsonResponse(
      {
        error: 'Session start token does not match the request sessionId',
        code: 'TOKEN_SESSION_MISMATCH',
      } satisfies ErrorBody,
      401,
      responder.cors()
    );
  }
  // #227: token の最大有効期間。無期限だと KV の TTL (30 日) ごとに signedCount とタブ台帳がリセットされ、
  // 漏洩した token が恒久的な bearer として残る。検査は**この sign 経路だけ**に置く
  // (検証器も verifySessionStartToken を呼ぶので、共有側に age を入れると過去の proof の採点が壊れる)。
  // 未来の issuedAt は弾かない: 作れるのは署名鍵を持つ者だけで、その者は sign API を経由しなくてよい。
  // 判定は KV read より前なので、期限切れの token には KV コストを払わない。
  // issuedAt が Date.parse で読める文字列であることは、どの種類の検証器も確かめ済み
  const tokenIssuedAtMs = Date.parse(sessionStartToken.payload.issuedAt as string);
  if (Date.now() - tokenIssuedAtMs > SESSION_TOKEN_MAX_AGE_MS) {
    return jsonResponse(
      {
        error: 'Session start token has expired; obtain a new one',
        code: 'TOKEN_EXPIRED',
      } satisfies ErrorBody,
      401,
      responder.cors()
    );
  }
  // #915: 要求した cp の種類が token の種類と違えば拒否する (legacy の token + `@1` の cp、`@1` の token + `@2` の cp など)。
  // 省略は token の種類に従う。token の検証の後・KV read より前。
  if (requested.spec !== undefined && requested.spec !== tokenSpec) {
    return jsonResponse(
      {
        error: 'proofSpec does not match the session start token',
        code: 'SPEC_MISMATCH',
      } satisfies ErrorBody,
      400,
      responder.cors()
    );
  }

  // 鍵を解決 (registry との整合・有効性を毎回確認。秘密鍵のインポートだけキャッシュ)
  let signer: { keyId: string; key: CryptoKey };
  try {
    signer = await getSigningKey(env, keyRegistry);
  } catch (err) {
    const code = (err as { code?: ErrorBody['code'] }).code ?? 'SIGNING_ERROR';
    // 内部例外メッセージ (keyId / JWK パーサのテキスト等) はクライアントに返さず、
    // 固定文言を返す。詳細はサーバログにのみ出す。
    console.error('[checkpoint] signing key resolution failed:', err);
    return jsonResponse({ error: 'Signing key is not available', code } satisfies ErrorBody, 500, responder.cors());
  }

  // KV からセッション状態を取得 (best-effort: eventual consistent)。
  // **tabId 込みでキーイングする**: checkpointIndex はタブ毎に 0 から振られ、sessionId は
  // ブラウザセッション全体で共有される。sessionId だけでキーイングすると、複数タブ
  // (class モードの N 問タブ等) で 2 枚目以降のタブが checkpointIndex 衝突 → CHECKPOINT_CONFLICT /
  // NON_MONOTONIC となり 1 つも署名されない。verifier は firstSeenAt をタブ間で共有要求しない
  // (proof = 1 タブ) ので、firstSeenAt がタブ毎に確定するのは安全。
  const sessionKey = sessionRecordKey(input.sessionId, input.tabId);
  // KV read の失敗は「existing = null」と混同してはいけない (#153/#151): null 扱いにすると
  // 既存セッションに新しい firstSeenAt で署名してしまい、verifier の firstSeenAt 完全一致
  // 要求により proof 全体が検証不能になる。必ず 503 でクライアントにリトライさせる。
  let existing: SessionRecord | null;
  try {
    const stored = await env.CHECKPOINT_SESSIONS.get<unknown>(sessionKey, 'json');
    if (stored !== null && !isSessionRecord(stored)) {
      // 不正形の record も「読めなかった」扱い。null に倒すと別の firstSeenAt で署名してしまう。
      // ログに残るので KV のキー (sessionId と tabId を含む) は載せない (docs/runbook.md)
      throw new Error('malformed session record');
    }
    existing = stored;
  } catch (err) {
    console.error('[checkpoint] KV read failed:', err);
    return jsonResponse(
      {
        error: 'Failed to read session state; retry the signing request',
        code: 'SESSION_STATE_UNAVAILABLE',
      } satisfies ErrorBody,
      503,
      responder.cors()
    );
  }

  // #915: 既存の record と token の種類が違えば署名しない。同じ sessionId で複数の種類の token を取ったとき、
  // cp の連鎖 (previousSignedCheckpointHash) と冪等の返却 (lastEnvelope) が種類をまたがないようにする。
  // 項目の無い record は legacy (#915 より前に書かれたもの)。
  if (existing && (existing.proofSpec ?? LEGACY_TYPING_PROOF_SPEC_ID) !== tokenSpec) {
    return jsonResponse(
      {
        error: 'This session was signed under a different proof spec',
        code: 'SPEC_MISMATCH',
      } satisfies ErrorBody,
      409,
      responder.cors()
    );
  }

  // #1010: 2 つ目以降の cp なのに record が無い。初回の保存に失敗したときは署名を返さない (下の 503) ので、ここに
  // 来るのは record の期限切れか、別コロへの伝播の遅れ (#151) だけ。署名すると別の firstSeenAt になって proof に
  // 載せられず、record まで書くと、次の cp が同じ index で衝突し (期限切れ)、正しい record を上書きする (伝播の遅れ)。
  // 署名も保存もせずに断る。どちらなのかは、最後の署名からの経過でクライアントが見分ける。
  if (!existing && input.checkpointIndex > 0) {
    console.warn('[checkpoint] session record missing for a non-first checkpoint (expired or not yet propagated)');
    return jsonResponse(
      {
        error: 'No signing record for this tab; it has expired or has not propagated yet',
        code: 'SESSION_RECORD_MISSING',
        serverTimestamp: new Date().toISOString(),
      } satisfies ErrorBody,
      409,
      responder.cors()
    );
  }

  // このセッションで初めて署名する checkpoint か。初回は firstSeenAt が
  // まだ KV に固定されていないため、KV 永続化を「成功条件」として扱う必要がある。
  const isFirstCheckpoint = !existing;

  // ADR-0027: tabId 増幅の蓋。token で sessionId は Turnstile 1 回に束縛されるが、
  // tabId は任意文字列のまま (class の N 問タブは token 発行時点で数が不定なため
  // token に焼けない)。新規タブの初回署名時のみ per-session のタブ台帳を見て上限を
  // 強制し、「1 Turnstile → 無制限の KV キー」を塞ぐ。KV は結果整合なので同時開始
  // タブで多少の over-admission はありうる (厳密化は DO 化 = ADR-0027 の再評価条件)。
  const tabsKey = tabRegistryKey(input.sessionId);
  let knownTabs: string[] | null = null;
  if (isFirstCheckpoint) {
    try {
      const stored = (await env.CHECKPOINT_SESSIONS.get<unknown>(tabsKey, 'json')) ?? [];
      if (!isTabRegistry(stored)) {
        // 不正形の台帳は read 失敗と同じ扱い (下の catch で cap 判定をスキップ)。
        // ログに残るので KV のキー (sessionId を含む) は載せない (docs/runbook.md)
        throw new Error('malformed tab registry');
      }
      knownTabs = stored;
    } catch (err) {
      // タブ台帳は best-effort の防御線: 読めないときは cap 判定をスキップして署名は通す
      // (KV 障害で正規ユーザーを締め出さない。session record 側の read 失敗は上で 503 済み)。
      console.error('[checkpoint] tab registry read failed:', err);
      knownTabs = null;
    }
    if (knownTabs && !knownTabs.includes(input.tabId) && knownTabs.length >= MAX_TABS_PER_SESSION) {
      return jsonResponse(
        {
          error: `Session tab count exceeds limit (${MAX_TABS_PER_SESSION})`,
          code: 'TAB_LIMIT_EXCEEDED',
        } satisfies ErrorBody,
        429,
        responder.cors()
      );
    }
  }

  const nowIso = new Date().toISOString();
  const firstSeenAt = existing?.firstSeenAt ?? nowIso;

  if (existing) {
    // 冪等性チェック: クライアントが「応答喪失からのリトライ」で同じ checkpointIndex
    // を再送してきた場合、内容一致なら新たに署名せず前回の envelope をそのまま返す。
    // これがないと NON_MONOTONIC 扱いでクライアントが詰む。
    if (input.checkpointIndex === existing.lastCheckpointIndex && existing.lastEnvelope) {
      if (isIdempotentSigningRetry(input, existing.lastEnvelope.payload)) {
        return jsonResponse({ envelope: existing.lastEnvelope }, 200, responder.cors());
      }
      // 同じ index で別内容 — 本物の衝突 (sessionId 重複生成 or 改竄)
      return jsonResponse(
        {
          error: `checkpointIndex ${input.checkpointIndex} already signed with different content`,
          code: 'CHECKPOINT_CONFLICT',
        } satisfies ErrorBody,
        409,
        responder.cors()
      );
    }
    if (input.checkpointIndex <= existing.lastCheckpointIndex) {
      return jsonResponse(
        {
          error: `checkpointIndex must be strictly greater than ${existing.lastCheckpointIndex}`,
          code: 'NON_MONOTONIC',
        } satisfies ErrorBody,
        409,
        responder.cors()
      );
    }
    if (existing.signedCount >= SESSION_MAX_CHECKPOINTS) {
      return jsonResponse(
        {
          error: `Session signedCount exceeds limit (${SESSION_MAX_CHECKPOINTS})`,
          code: 'SESSION_LIMIT_EXCEEDED',
        } satisfies ErrorBody,
        429,
        responder.cors()
      );
    }
  }

  // serverTimestamp の単調クランプ (#226): verifier は連続する cp の serverTimestamp の
  // 厳密増加を要求する。コロ / マシン間のクロックスキューで壁時計が前回署名より戻っても
  // 正直な proof を落とさないよう、前回値 +1ms を下限にする。既に読んだ record を使うので
  // KV の読み書きは増えない。冪等再送 (前回 envelope を返す) は上で return 済みなので対象外。
  const serverTimestamp = clampServerTimestamp(nowIso, existing?.lastServerTimestamp);

  // 署名 (種類は token の種類。#915)
  let envelope: IssuedCheckpointEnvelope;
  try {
    const serverContext = { serverTimestamp, firstSeenAt };
    const checkpointSigner = { keyId: signer.keyId, privateKey: signer.key };
    envelope = await signCheckpointBySpec(tokenSpec, input, serverContext, checkpointSigner);
  } catch (err) {
    // 内部例外メッセージはクライアントに返さず固定文言にする。詳細はサーバログのみ。
    console.error('[checkpoint] signing failed:', err);
    return jsonResponse(
      { error: 'Failed to sign checkpoint', code: 'SIGNING_ERROR' } satisfies ErrorBody,
      500,
      responder.cors()
    );
  }

  // KV 更新 (best-effort)
  const nextRecord: SessionRecord = {
    proofSpec: tokenSpec,
    firstSeenAt,
    lastCheckpointIndex: input.checkpointIndex,
    lastServerTimestamp: serverTimestamp,
    signedCount: (existing?.signedCount ?? 0) + 1,
    lastEnvelope: envelope,
  };
  try {
    await env.CHECKPOINT_SESSIONS.put(sessionKey, JSON.stringify(nextRecord), {
      expirationTtl: SESSION_TTL_SECONDS,
    });
  } catch (err) {
    // 原因 (KV の書き込み上限など) をログに残す (#1005)。sessionId / tabId は出さない。
    if (isFirstCheckpoint) {
      console.error('[checkpoint] initial session record write failed:', err);
      // 初回書き込みの失敗は致命的: firstSeenAt がまだ KV 上に固定されていない。
      // ここで envelope を返してしまうと、次回リクエスト時に existing が依然 null と
      // なり、別の firstSeenAt が確定する。verifier はすべての envelope で firstSeenAt
      // の一致を要求するため、これは proof 全体の検証失敗につながる。
      // よって署名済み envelope は破棄し、クライアントにリトライさせる。
      return jsonResponse(
        {
          error: 'Failed to persist initial session state; retry the signing request',
          code: 'SESSION_PERSIST_FAILED',
        } satisfies ErrorBody,
        503,
        responder.cors()
      );
    }
    // 2 回目以降は firstSeenAt が既に KV 上で確定済みなので best-effort で良い
    // (失敗しても次回の書き込みで lastCheckpointIndex / lastEnvelope が追従する)。
    console.error('[checkpoint] session record write failed (best-effort):', err);
  }

  // タブ台帳への登録 (best-effort)。書けなくても署名は成立させる — 台帳は cap 判定の
  // ための防御線であり、欠けても under-count (= cap が甘くなる) 側にしか倒れない。
  if (isFirstCheckpoint && knownTabs && !knownTabs.includes(input.tabId)) {
    try {
      await env.CHECKPOINT_SESSIONS.put(tabsKey, JSON.stringify([...knownTabs, input.tabId]), {
        expirationTtl: SESSION_TTL_SECONDS,
      });
    } catch (err) {
      console.error('[checkpoint] tab registry write failed:', err);
    }
  }

  return jsonResponse({ envelope }, 200, responder.cors());
}

export function handlePublicKeys(responder: CorsResponder): Response {
  // 公開鍵 registry はビルド時に git から固定 (削除しないので長期検証可能)。
  const keys = CHECKPOINT_PUBLIC_KEYS.map(({ description, ...rest }) => rest);
  // キャッシュの TTL は HTTP の Cache-Control に一本化する (body に別の TTL を持たない。#370)。
  return jsonResponse({ keys }, 200, responder.cors({ 'Cache-Control': 'public, max-age=3600' }));
}
