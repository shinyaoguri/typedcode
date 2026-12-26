/**
 * /api/checkpoint/sign + /api/checkpoint/public-keys ハンドラ。
 *
 * 記録 (session record) の保存先は、設定 `CHECKPOINT_STORE` で KV か Durable Object を選ぶ (ADR-1416)。このファイルは
 * `cloudflare:workers` を import しない (Node のテストと `packages/e2e/load` が直接読む)。Durable Object の class は
 * checkpointSession.ts、その中身は sessionSigning.ts。
 *
 * 設計 (KV の経路):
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
  TYPING_PROOF_SPEC_V2,
  checkRegistryKeyValidityAt,
  findCheckpointPublicKey,
  isIssuableSpecId,
  sessionTokenSpecOf,
  validateSignedCheckpointInput,
  verifySessionStartToken,
  verifySessionTokenV2WithRegistry,
} from '@typedcode/shared/checkpoint';
import type {
  CheckpointPublicKey,
  IssuableSpecId,
  SessionStartToken,
  SessionStartTokenVerificationResult,
  SignedCheckpointInput,
} from '@typedcode/shared/checkpoint';
import { MAX_JSON_BODY_BYTES, readJsonBodyLimited } from './body.js';
import { readRequestedProofSpec } from './proofSpec.js';
import {
  judgeAgainstRecord,
  judgeContinuation,
  judgeTokenUse,
  reject,
  type ErrorBody,
  type IssuedCheckpointEnvelope,
  type Rejection,
  type SessionRecord,
  type StageResult,
} from './signingDecisions.js';
import {
  SESSION_TTL_SECONDS,
  MAX_TABS_PER_SESSION,
  readRecord,
  rejectStateUnavailable,
  rejectTabLimit,
  sessionRecordKey,
  signNextCheckpoint,
  tabRegistryKey,
  type ResolvedSigner,
} from './signingSteps.js';
import type { CheckpointSessionNamespace, SessionSignOutcome, SessionSignRequest } from './sessionSigning.js';

export { clampServerTimestamp } from './signingSteps.js';

export interface CheckpointEnv {
  CHECKPOINT_SESSIONS: KVNamespace;
  /** 記録の保存先 (`kv` / `durable-object`。無ければ `kv`)。読み取りは `resolveCheckpointStore` だけが行う (ADR-1416) */
  CHECKPOINT_STORE?: string;
  /** `sessionId` ごとの Durable Object (class `CheckpointSession`)。`CHECKPOINT_STORE = "durable-object"` に要る */
  CHECKPOINT_SESSION_OBJECTS?: CheckpointSessionNamespace;
  /** sessionId ごとの要求頻度の上限 (#1328)。上限値は `wrangler.<環境>.toml`。無い環境 (手元の dev) では頻度を見ない */
  CHECKPOINT_SIGN_RATE_LIMITER?: RateLimit;
  /** ECDSA-P256 秘密鍵 JWK を JSON 文字列で注入 */
  CHECKPOINT_SIGNING_KEY_JWK?: string;
  /** 秘密鍵に対応する keyId (CHECKPOINT_PUBLIC_KEYS に存在する必要あり) */
  CHECKPOINT_SIGNING_KEY_ID?: string;
}

/** KV に保存されたタブ台帳の実行時形検査 (#297)。 */
function isTabRegistry(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((t) => typeof t === 'string');
}

interface CorsResponder {
  cors(extraHeaders?: Record<string, string>): HeadersInit;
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
 * 鍵の環境 (#321) はここでは見ない。token の鍵と署名鍵の環境の一致は `judgeTokenUse` (signingDecisions.ts) が
 * token の検証の直後 (KV read より前) に確かめる。Worker の `ENVIRONMENT` と署名鍵の環境の一致は確かめていない。
 *
 * エラーの `code` は `SIGNING_KEY_NOT_CONFIGURED` / `SIGNING_KEY_UNKNOWN` / `SIGNING_KEY_INVALID` /
 * `SIGNING_KEY_MISMATCH`。JWK の parse / import 失敗は code なしで throw する (呼び出し側で SIGNING_ERROR)。
 * keyId・理由は例外に載せるがログ専用で、JWK の値は例外にもログにも出さない。
 */
export async function getSigningKey(
  env: CheckpointEnv,
  registry: readonly CheckpointPublicKey[] = CHECKPOINT_PUBLIC_KEYS,
  nowMs: number = Date.now()
): Promise<ResolvedSigner> {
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

/** 形の検査を通った sign リクエスト (token は未検証で、body から取り出してもいない) */
interface SignRequest {
  body: unknown;
  input: SignedCheckpointInput;
  requestedSpec: IssuableSpecId | undefined;
}

/** 本文の読み取りと形の検査 */
async function readSignRequest(request: Request): Promise<StageResult<SignRequest>> {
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
    return reject(400, { error, code: 'SCHEMA_INVALID' });
  }
  const body = read.value;

  const validation = validateSignedCheckpointInput(body);
  if (!validation.ok) return reject(400, { error: validation.reason, code: 'SCHEMA_INVALID' });
  // #915: 任意の proofSpec。値域の外は SCHEMA_INVALID (token の種類との照合は token の検証の後)
  const requested = readRequestedProofSpec(body);
  if (!requested.ok) return reject(400, { error: requested.reason, code: 'SCHEMA_INVALID' });
  return { ok: true, value: { body, input: validation.input, requestedSpec: requested.spec } };
}

/** token の種類・署名・鍵を確かめ、この要求の署名に使ってよいかを見る。返すのは token の種類 (= cp の種類) */
async function verifyRequestToken(
  { body, input, requestedSpec }: SignRequest,
  signingKeyId: string | undefined,
  registry: readonly CheckpointPublicKey[]
): Promise<StageResult<IssuableSpecId>> {
  // ADR-0027 (#136): 署名は sessionStartToken 前提。sessionId はクライアント任意文字列
  // なので、新規 sessionId 連打で per-session 上限を回避する KV write 増幅 DoS に開いていた。
  // token は ECDSA でステートレス検証でき、sessionId を「Turnstile 1 回」に束縛する
  // (KV read より前に検証し、無認証リクエストには KV コストを一切払わない)。
  const token = extractSessionStartToken(body);
  if (!token) {
    return reject(401, {
      error: 'sessionStartToken is required to sign checkpoints (ADR-0027)',
      code: 'TOKEN_REQUIRED',
    });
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
  const use = judgeTokenUse({
    tokenPayload: token.payload,
    tokenSpec,
    tokenEnvironment: result.environment,
    signingEntry: signingKeyId ? findCheckpointPublicKey(signingKeyId, registry) : undefined,
    sessionId: input.sessionId,
    requestedSpec,
    nowMs: Date.now(),
  });
  return use.ok ? { ok: true, value: tokenSpec } : use;
}

/** 署名鍵の解決 (registry との整合・有効性を毎回確認。秘密鍵のインポートだけキャッシュ) */
export async function resolveSigningKey(
  env: CheckpointEnv,
  registry: readonly CheckpointPublicKey[]
): Promise<StageResult<ResolvedSigner>> {
  try {
    return { ok: true, value: await getSigningKey(env, registry) };
  } catch (err) {
    const code = (err as { code?: ErrorBody['code'] }).code ?? 'SIGNING_ERROR';
    // 内部例外メッセージ (keyId / JWK パーサのテキスト等) はクライアントに返さず、
    // 固定文言を返す。詳細はサーバログにのみ出す。
    console.error('[checkpoint] signing key resolution failed:', err);
    return reject(500, { error: 'Signing key is not available', code });
  }
}

/**
 * sessionId ごとの要求頻度の上限 (#1328)。`sessionId` は token の検証を通ったものを渡す (教室は出口 IP を共有するので、
 * IP では数えない。#1011)。数は Cloudflare の拠点ごとの概算なので、集中を抑えるだけで、厳密な上限ではない。
 *
 * 制限の故障で正規の署名を止めない: binding が無いときと `limit()` が例外を投げたときは通す。
 */
async function checkRequestRate(limiter: RateLimit | undefined, sessionId: string): Promise<StageResult<void>> {
  if (!limiter) return { ok: true, value: undefined };
  try {
    const { success } = await limiter.limit({ key: sessionId });
    if (success) return { ok: true, value: undefined };
  } catch (err) {
    console.error('[checkpoint] rate limit check failed (signing anyway):', err);
    return { ok: true, value: undefined };
  }
  // ログの行は足さない: 上限を超えて送り続ける相手の要求の数だけ、ログも増える
  return reject(429, { error: 'Too many signing requests for this session; retry later', code: 'RATE_LIMITED' });
}

/**
 * タブの初回署名のときだけ: タブ台帳を読み、タブ数の上限を見る。返すのは台帳 (読めなければ null)。
 *
 * ADR-0027: tabId 増幅の蓋。token で sessionId は Turnstile 1 回に束縛されるが、
 * tabId は任意文字列のまま (class の N 問タブは token 発行時点で数が不定なため
 * token に焼けない)。新規タブの初回署名時のみ per-session のタブ台帳を見て上限を
 * 強制し、「1 Turnstile → 無制限の KV キー」を塞ぐ。KV は結果整合なので同時開始
 * タブで多少の over-admission はありうる (厳密化は DO 化 = ADR-0027 の再評価条件)。
 */
async function admitNewTab(kv: KVNamespace, tabsKey: string, tabId: string): Promise<StageResult<string[] | null>> {
  let knownTabs: string[] | null;
  try {
    const stored = (await kv.get<unknown>(tabsKey, 'json')) ?? [];
    if (!isTabRegistry(stored)) {
      // 不正形の台帳は read 失敗と同じ扱い (下の catch で cap 判定をスキップ)。
      // ログに残るので KV のキー (sessionId を含む) は載せない (docs/runbook.md)
      throw new Error('malformed tab registry');
    }
    knownTabs = stored;
  } catch (err) {
    // タブ台帳は best-effort の防御線: 読めないときは cap 判定をスキップして署名は通す
    // (KV 障害で正規ユーザーを締め出さない。session record 側の read 失敗は `readRecord` で 503 済み)。
    console.error('[checkpoint] tab registry read failed:', err);
    knownTabs = null;
  }
  if (knownTabs && !knownTabs.includes(tabId) && knownTabs.length >= MAX_TABS_PER_SESSION) {
    return rejectTabLimit();
  }
  return { ok: true, value: knownTabs };
}

/** 署名した cp を session record に保存する。初回の失敗だけが致命的で、2 回目以降は best-effort */
async function saveRecord(
  kv: KVNamespace,
  sessionKey: string,
  record: SessionRecord,
  isFirstCheckpoint: boolean
): Promise<StageResult<void>> {
  try {
    await kv.put(sessionKey, JSON.stringify(record), { expirationTtl: SESSION_TTL_SECONDS });
  } catch (err) {
    // 原因 (KV の書き込み上限など) をログに残す (#1005)。sessionId / tabId は出さない。
    if (isFirstCheckpoint) {
      console.error('[checkpoint] initial session record write failed:', err);
      // 初回書き込みの失敗は致命的: firstSeenAt がまだ KV 上に固定されていない。
      // ここで envelope を返してしまうと、次回リクエスト時に existing が依然 null と
      // なり、別の firstSeenAt が確定する。verifier はすべての envelope で firstSeenAt
      // の一致を要求するため、これは proof 全体の検証失敗につながる。
      // よって署名済み envelope は破棄し、クライアントにリトライさせる。
      return reject(503, {
        error: 'Failed to persist initial session state; retry the signing request',
        code: 'SESSION_PERSIST_FAILED',
      });
    }
    // 2 回目以降は firstSeenAt が既に KV 上で確定済みなので best-effort で良い
    // (失敗しても次回の書き込みで lastCheckpointIndex / lastEnvelope が追従する)。
    console.error('[checkpoint] session record write failed (best-effort):', err);
  }
  return { ok: true, value: undefined };
}

/**
 * タブ台帳への登録 (best-effort)。書けなくても署名は成立させる — 台帳は cap 判定の
 * ための防御線であり、欠けても under-count (= cap が甘くなる) 側にしか倒れない。
 * `knownTabs` が null (2 回目以降の署名か、台帳を読めなかった) なら書かない。
 */
async function registerTab(kv: KVNamespace, tabsKey: string, knownTabs: string[] | null, tabId: string): Promise<void> {
  if (!knownTabs || knownTabs.includes(tabId)) return;
  try {
    await kv.put(tabsKey, JSON.stringify([...knownTabs, tabId]), { expirationTtl: SESSION_TTL_SECONDS });
  } catch (err) {
    console.error('[checkpoint] tab registry write failed:', err);
  }
}

/** 断る応答を作り、サーバ側だけに残す文言があればログに出す */
function rejectionResponse({ status, body, warning }: Rejection, responder: CorsResponder): Response {
  if (warning !== undefined) console.warn(warning);
  return jsonResponse(body, status, responder.cors());
}

/** 記録の保存先 (ADR-1416)。`misconfigured` は、設定の値を読めないか、値に要る binding が無い */
export type CheckpointStore = 'kv' | 'durable-object' | 'misconfigured';

/**
 * 設定 `CHECKPOINT_STORE` から、記録の保存先を決める。無ければ KV。
 *
 * 知らない値や binding の欠けを KV に寄せない: Durable Object で始めたセッションの KV の控えは最初の署名の時点のもの
 * なので、設定の誤りで KV へ戻ると、過去の index への枝分かれを断れない。止めれば、editor が再送する間に直せる。
 */
export function resolveCheckpointStore(env: CheckpointEnv): CheckpointStore {
  const store = env.CHECKPOINT_STORE ?? 'kv';
  if (store === 'kv') return 'kv';
  if (store === 'durable-object' && env.CHECKPOINT_SESSION_OBJECTS) return 'durable-object';
  return 'misconfigured';
}

/** 記録を KV に置く経路 (5〜9) */
async function signWithKv(
  kv: KVNamespace,
  { input, tokenSpec }: SessionSignRequest,
  signer: ResolvedSigner
): Promise<StageResult<IssuedCheckpointEnvelope>> {
  // 5. 記録の読み取りと、続きの署名の検査。
  // **tabId 込みでキーイングする**: checkpointIndex はタブ毎に 0 から振られ、sessionId は
  // ブラウザセッション全体で共有される。sessionId だけでキーイングすると、複数タブ
  // (class モードの N 問タブ等) で 2 枚目以降のタブが checkpointIndex 衝突 → CHECKPOINT_CONFLICT /
  // NON_MONOTONIC となり 1 つも署名されない。verifier は firstSeenAt をタブ間で共有要求しない
  // (proof = 1 タブ) ので、firstSeenAt がタブ毎に確定するのは安全。
  const sessionKey = sessionRecordKey(input.sessionId, input.tabId);
  const stored = await readRecord(kv, sessionKey);
  if (!stored.ok) return stored;
  const existing = stored.value;
  const continuation = judgeContinuation(existing, input.checkpointIndex, tokenSpec, new Date().toISOString());
  if (!continuation.ok) return continuation;

  // 6. 初回だけのタブ数の上限。
  // 初回は firstSeenAt がまだ KV に固定されていないため、KV 永続化を「成功条件」として扱う必要がある (9)。
  const isFirstCheckpoint = !existing;
  const tabsKey = tabRegistryKey(input.sessionId);
  let knownTabs: string[] | null = null;
  if (isFirstCheckpoint) {
    const admission = await admitNewTab(kv, tabsKey, input.tabId);
    if (!admission.ok) return admission;
    knownTabs = admission.value;
  }

  // 7. 再送・衝突・単調性・件数の上限
  const nowIso = new Date().toISOString();
  const verdict = judgeAgainstRecord(input, existing);
  if (verdict.kind === 'reject') return { ok: false, rejection: verdict.rejection };
  if (verdict.kind === 'replay') return { ok: true, value: verdict.envelope };

  // 8. 時刻の決定と署名
  const signed = await signNextCheckpoint(tokenSpec, input, existing, nowIso, signer);
  if (!signed.ok) return signed;

  // 9. 記録と台帳の保存
  const saved = await saveRecord(kv, sessionKey, signed.value.record, isFirstCheckpoint);
  if (!saved.ok) return saved;
  await registerTab(kv, tabsKey, knownTabs, input.tabId);

  return { ok: true, value: signed.value.envelope };
}

/**
 * 記録を Durable Object に置く経路 (ADR-1416)。5〜9 は `sessionId` ごとのオブジェクトの中で行う (sessionSigning.ts)。
 *
 * 呼び出しの失敗 (オブジェクトの再起動・配信の更新・保存の失敗) は、例外で届く。署名が保存されたかどうかは分からないが、
 * 同じ要求の再送が前回の envelope か新しい署名のどちらかに落ち着くので、503 にして editor の再送に任せる。
 * Worker の中では再送しない。例外の後の stub は壊れていることがあるので、要求ごとに作り直す。
 */
async function signWithSessionObject(
  objects: CheckpointSessionNamespace,
  kv: KVNamespace,
  request: SessionSignRequest
): Promise<StageResult<IssuedCheckpointEnvelope>> {
  const { sessionId, tabId } = request.input;
  let result: StageResult<SessionSignOutcome>;
  try {
    result = await objects.getByName(sessionId).sign(request);
  } catch (err) {
    // sessionId / tabId は出さない (docs/runbook.md)
    console.error('[checkpoint] signing session object failed:', err);
    return rejectStateUnavailable();
  }
  if (!result.ok) return result;
  if (result.value.backup) await backUpFirstRecord(kv, sessionRecordKey(sessionId, tabId), result.value.backup);
  return { ok: true, value: result.value.envelope };
}

/**
 * タブの最初の署名の記録を、KV の経路と同じキー・期限で KV にも置く。`CHECKPOINT_STORE` を `kv` に戻したときに、
 * 同じ firstSeenAt で署名を続けるため (無いと 409 `SESSION_RECORD_MISSING` で止まる)。
 * 書けなくても署名は返す: 記録は Durable Object に保存済みで、困るのは切り戻したときのそのタブの署名だけ。
 */
async function backUpFirstRecord(kv: KVNamespace, sessionKey: string, record: SessionRecord): Promise<void> {
  try {
    await kv.put(sessionKey, JSON.stringify(record), { expirationTtl: SESSION_TTL_SECONDS });
  } catch (err) {
    console.error('[checkpoint] session record backup to KV failed (signature kept):', err);
  }
}

/** 設定された保存先で 5〜9 を行う */
async function signInStore(
  env: CheckpointEnv,
  request: SessionSignRequest,
  signer: ResolvedSigner
): Promise<StageResult<IssuedCheckpointEnvelope>> {
  switch (resolveCheckpointStore(env)) {
    case 'kv':
      return signWithKv(env.CHECKPOINT_SESSIONS, request, signer);
    case 'durable-object':
      return signWithSessionObject(env.CHECKPOINT_SESSION_OBJECTS!, env.CHECKPOINT_SESSIONS, request);
    case 'misconfigured':
      console.error('[checkpoint] CHECKPOINT_STORE is unknown or its binding is missing; refusing to sign');
      return rejectStateUnavailable();
  }
}

/**
 * POST /api/checkpoint/sign。段階を順に呼び、どこかが断ったらその応答を返して終わる。
 * **順序に意味がある**: 要求だけで決まる検査 (形・token・署名鍵) と頻度の上限を済ませるまで記録の保存先に触れず
 * (KV を読まず、Durable Object も起こさない)、断る要求では保存先に書かない。各段階の理由はそれぞれの関数に書いてある。
 */
export async function handleSignCheckpoint(
  request: Request,
  env: CheckpointEnv,
  responder: CorsResponder,
  /** テスト用: token 検証と署名鍵ガードに使う公開鍵 registry の差し替え (既定は本番 registry)。 */
  keyRegistry: readonly CheckpointPublicKey[] = CHECKPOINT_PUBLIC_KEYS
): Promise<Response> {
  // 1. 本文の読み取りと形の検査
  const read = await readSignRequest(request);
  if (!read.ok) return rejectionResponse(read.rejection, responder);
  const { input } = read.value;

  // 2. token の検証
  const token = await verifyRequestToken(read.value, env.CHECKPOINT_SIGNING_KEY_ID, keyRegistry);
  if (!token.ok) return rejectionResponse(token.rejection, responder);

  // 3. 署名鍵の解決
  const signer = await resolveSigningKey(env, keyRegistry);
  if (!signer.ok) return rejectionResponse(signer.rejection, responder);

  // 4. 要求の頻度の上限
  const rate = await checkRequestRate(env.CHECKPOINT_SIGN_RATE_LIMITER, input.sessionId);
  if (!rate.ok) return rejectionResponse(rate.rejection, responder);

  // 5〜9. 記録の読み取り・判定・署名・保存
  const issued = await signInStore(env, { input, tokenSpec: token.value }, signer.value);
  if (!issued.ok) return rejectionResponse(issued.rejection, responder);
  return jsonResponse({ envelope: issued.value }, 200, responder.cors());
}

export function handlePublicKeys(responder: CorsResponder): Response {
  // 公開鍵 registry はビルド時に git から固定 (削除しないので長期検証可能)。
  const keys = CHECKPOINT_PUBLIC_KEYS.map(({ description, ...rest }) => rest);
  // キャッシュの TTL は HTTP の Cache-Control に一本化する (body に別の TTL を持たない。#370)。
  return jsonResponse({ keys }, 200, responder.cors({ 'Cache-Control': 'public, max-age=3600' }));
}
