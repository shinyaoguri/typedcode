/**
 * TypedCode API - Cloudflare Workers
 * Turnstile 検証 (export 前の attestation)・セッション開始トークン・署名済みチェックポイント
 */

import {
  handleSignCheckpoint,
  handlePublicKeys,
  getSigningKey,
  resolveCheckpointStore,
  type CheckpointEnv,
} from './checkpoint.js';
import {
  LEGACY_TYPING_PROOF_SPEC_ID,
  TYPING_PROOF_SPEC_V2,
  createSessionStartToken,
  issueSessionTokenV2,
  validateSessionStartInput,
  arrayBufferToHex,
} from '@typedcode/shared/checkpoint';
import type {
  IssuableSpecId,
  SessionStartInput,
  SessionStartServerContext,
  SessionStartSigner,
  SessionStartToken,
  SessionTokenPayloadV2,
  SignedEnvelopeV1,
} from '@typedcode/shared/checkpoint';
import { readRequestedProofSpec } from './proofSpec.js';
import { checkSigningHealth } from './health.js';
import { MAX_TURNSTILE_TOKEN_LENGTH, bodyErrorMessage, readJsonBodyLimited } from './body.js';
import { handleSebProbe } from './sebProbe.js';

/** Durable Object の class は、エントリの名前付き export でなければ実行環境から見えない (ADR-1416) */
export { CheckpointSession } from './checkpointSession.js';

interface Env extends CheckpointEnv {
  TURNSTILE_SECRET_KEY: string;
  ENVIRONMENT: string;
  /**
   * CORS 許可オリジン (カンマ区切り)。例: "https://app.example.com,https://verify.example.com"。
   * production / staging では設定必須 (未設定だと fail-closed で、development の localhost 以外の Origin には
   * `Access-Control-Allow-Origin` を付けない)。
   */
  ALLOWED_ORIGINS?: string;
  /**
   * dev サーバの作業ツリーの識別子 (#552)。packages/workers の `dev` スクリプトが
   * `wrangler dev --var DEV_WORKTREE_ID:<id>` で渡し、`/health` が `worktree` として返す。e2e が
   * 別の worktree の workers を再利用していないかの照合に使う。staging / production の設定には無い。
   */
  DEV_WORKTREE_ID?: string;
  /**
   * 配信した版とコミット (#1506)。publish-app.yml が `wrangler deploy --var APP_VERSION:<版> --var GIT_COMMIT:<コミット>` で
   * 渡し、`/health` が `version`・`gitCommit` として返す。渡さない配信と手元の dev には無い。
   */
  APP_VERSION?: string;
  GIT_COMMIT?: string;
}

/** CORS の許可判定に必要な env の最小サブセット */
type CorsEnv = Pick<Env, 'ALLOWED_ORIGINS' | 'ENVIRONMENT'>;

interface TurnstileResponse {
  success: boolean;
  challenge_ts: string;
  hostname: string;
  'error-codes'?: string[];
  action?: string;
  cdata?: string;
  /** Cloudflare の公開テストキーで検証した結果なら `result_with_testing_key: true` が付く (#660) */
  metadata?: { result_with_testing_key?: boolean };
}

/**
 * Turnstile の検証結果の記録 (署名しない。#415)。
 *
 * 以前はここに署名を付けていたが、検証する場所がどこにも無く、セッションにも内容にも束縛されて
 * いなかったのでやめた。形は旧 editor との互換のために残す (旧 editor は `attestation` が無い
 * 成功応答を失敗扱いにする)。人間ゲートの暗号的な証拠はセッション開始トークン (ADR-0017) が担う。
 */
interface HumanAttestation {
  verified: boolean;
  score: number;
  action: string;
  timestamp: string;
  hostname: string;
  signature: 'unsigned';
}

interface VerifyResponse {
  success: boolean;
  score: number;
  message: string;
  attestation?: HumanAttestation; // 検証成功時のみ
}

/** ALLOWED_ORIGINS (カンマ区切り) を正規化した配列にする */
function parseAllowedOrigins(env: CorsEnv): string[] {
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
}

function isLocalhostOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
}

/**
 * Turnstile siteverify が返す `hostname` を許可ドメインと照合する。
 *
 * Cloudflare は同一 sitekey/secret を使う別プロパティで解かれたトークンを弾くため、
 * siteverify の hostname を検証することを推奨している。`ALLOWED_ORIGINS` の host 部分
 * (CORS と同じ source of truth) と比較する。
 * - `ALLOWED_ORIGINS` 未設定の環境では強制をスキップ (origin 制限は CORS が担うので
 *   fail-open にはならない。development の localhost 等)。
 * - 完全一致のほか `*.domain` は **1 段以上のサブドメイン** を要求 (CORS と同方針)。
 */
function isTurnstileHostnameAllowed(hostname: string, env: CorsEnv): boolean {
  const allowed = parseAllowedOrigins(env);
  if (allowed.length === 0) return true;
  if (env.ENVIRONMENT === 'development' && /^(localhost|127\.0\.0\.1)$/.test(hostname)) {
    return true;
  }
  for (const pattern of allowed) {
    const m = /^https?:\/\/(.+)$/.exec(pattern);
    if (!m) continue;
    const host = m[1]!.replace(/:\d+$/, ''); // ポートを除去
    if (host.startsWith('*.')) {
      const base = host.slice(2);
      if (hostname.length > base.length + 1 && hostname.endsWith(`.${base}`)) return true;
    } else if (hostname === host) {
      return true;
    }
  }
  return false;
}

/**
 * siteverify が成功を返した結果を、この環境で受け入れてよいかを判定する (#660)。
 * 受け入れないときは理由を `console.warn` に残す (応答の形は呼び出し側が従来どおり作る)。
 *
 * Cloudflare の公開テストキーの結果 (`metadata.result_with_testing_key === true`) は
 * hostname が常に `example.com` になるので、`ALLOWED_ORIGINS` との照合では通らない。
 * - `ENVIRONMENT === 'staging'`: staging と PR プレビューは公開テストキーを使うので、照合を飛ばして通す
 * - `ENVIRONMENT === 'development'`: 従来どおり照合する (ALLOWED_ORIGINS が無ければ照合自体を飛ばす)
 * - それ以外 (production・未設定・未知の値): 拒否する (fail-closed。本番にテスト secret を入れたら気付ける)
 *
 * テストキーでない結果は、どの環境でも従来どおり hostname を照合する。
 */
function acceptTurnstileResult(result: TurnstileResponse, env: CorsEnv, logTag: string): boolean {
  const isTestingKey = result.metadata?.result_with_testing_key === true;
  if (isTestingKey && env.ENVIRONMENT === 'staging') return true;
  if (isTestingKey && env.ENVIRONMENT !== 'development') {
    console.warn(
      `${logTag} Turnstile testing key result rejected outside staging (ENVIRONMENT=${String(env.ENVIRONMENT)}):`,
      result.hostname
    );
    return false;
  }
  if (!isTurnstileHostnameAllowed(result.hostname, env)) {
    console.warn(`${logTag} Turnstile solved on disallowed hostname:`, result.hostname);
    return false;
  }
  return true;
}

/**
 * Origin を許可パターンと照合する。完全一致のほか、`https://*.example.com`
 * 形式のサブドメイン wildcard に対応する。
 *
 * wildcard は **1 段以上のサブドメインを要求** する (apex は含めない)。先頭の
 * リテラルドット (`.example.com`) を要求することで `https://evilexample.com`
 * のような prefix 偽装を弾く。`*.<project>.pages.dev` のように自プロジェクト配下に
 * 限定して使う前提で、`*.pages.dev` のような広すぎるパターンは設定しないこと。
 */
function originMatchesPattern(origin: string, pattern: string): boolean {
  if (pattern === origin) return true;
  const marker = '://*.';
  const idx = pattern.indexOf(marker);
  if (idx === -1) return false;
  const scheme = pattern.slice(0, idx); // 例: "https"
  const baseDomain = pattern.slice(idx + marker.length); // 例: "typedcode.pages.dev"
  const prefix = `${scheme}://`;
  if (!origin.startsWith(prefix)) return false;
  const host = origin.slice(prefix.length); // origin は scheme://host[:port] でパスは持たない
  return host.length > baseDomain.length + 1 && host.endsWith(`.${baseDomain}`);
}

/**
 * リクエスト Origin を許可リストに照合し、許可するときのみその Origin を返す。
 * 返り値を `Access-Control-Allow-Origin` にそのまま入れる (reflect)。許可しないときは null。
 *
 * 優先順位 (**fail-closed**):
 *  1. `ALLOWED_ORIGINS` に一致 (完全一致 or `*.domain` サブドメイン wildcard) → 許可
 *  2. `ENVIRONMENT === 'development'` のとき localhost / 127.0.0.1 → 許可 (開発体験)
 *  3. それ以外 → 拒否 (ヘッダを付与しない)
 *
 * 旧実装は `ALLOWED_ORIGINS` 未設定時に任意 Origin を reflect する fail-open
 * だったが、staging/production の wrangler config に値を commit したため廃止。
 * 非 development で許可リストが空 / 不一致なら拒否する (新環境では設定必須)。
 *
 * なお CORS はブラウザのクロスオリジン**読み取り**のみを制限するもので、
 * サーバ間アクセス (curl 等) は防げない。署名 API の濫用は per-session 上限
 * (`SESSION_MAX_CHECKPOINTS`) と Cloudflare 側の rate limit で防ぐ。
 */
function resolveCorsOrigin(origin: string | null, env: CorsEnv): string | null {
  if (!origin) return null;
  const allowed = parseAllowedOrigins(env);
  if (allowed.some((pattern) => originMatchesPattern(origin, pattern))) return origin;
  if (env.ENVIRONMENT === 'development' && isLocalhostOrigin(origin)) return origin;
  return null; // fail-closed: 許可リストに無い (or 未設定の) Origin は拒否
}

/**
 * CORSヘッダーを返す。許可されない Origin には `Access-Control-Allow-Origin` を付けない。
 */
function corsHeaders(origin: string | null, env: CorsEnv): HeadersInit {
  const allowOrigin = resolveCorsOrigin(origin, env);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (allowOrigin) {
    headers['Access-Control-Allow-Origin'] = allowOrigin;
  }
  return headers;
}

/**
 * CORS preflight リクエストを処理
 */
function handleCORS(request: Request, env: CorsEnv): Response {
  const origin = request.headers.get('Origin');
  return new Response(null, {
    status: 204,
    headers: corsHeaders(origin, env),
  });
}

/** /api/checkpoint/* で使う CORS レスポンダ */
function checkpointResponder(
  origin: string | null,
  env: CorsEnv
): { cors(extra?: Record<string, string>): HeadersInit } {
  return {
    cors(extra: Record<string, string> = {}) {
      return { ...corsHeaders(origin, env), ...extra };
    },
  };
}

/**
 * Turnstile トークンの入力検査。文字列・非空・長さ上限。通れば null、弾くときは 400 用の文言を返す。
 * 非 string がそのまま URLSearchParams に入って "[object Object]" で Turnstile に問い合わせるのを防ぐ。
 */
function turnstileTokenError(token: unknown, missingMessage: string): string | null {
  if (typeof token !== 'string' || token.length === 0) return missingMessage;
  if (token.length > MAX_TURNSTILE_TOKEN_LENGTH) return 'Token is too long';
  return null;
}

/**
 * Turnstile検証を実行
 */
async function verifyTurnstile(token: string, secretKey: string): Promise<TurnstileResponse> {
  const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      secret: secretKey,
      response: token,
    }),
  });

  // siteverify が非 200 / HTML を返したケースを成功と誤判定しない (汎用 500 への fall-through 防止)。
  if (!response.ok) {
    return {
      success: false,
      challenge_ts: '',
      hostname: '',
      'error-codes': ['siteverify-http-error'],
    };
  }

  return response.json();
}

/**
 * Turnstile の検証結果を、署名しない attestation の形にする (#415)。
 */
function toAttestation(result: TurnstileResponse): HumanAttestation {
  return {
    verified: result.success,
    score: 1.0, // Turnstile has no score, always 1.0 on success
    action: result.action ?? 'unknown',
    timestamp: result.challenge_ts,
    hostname: result.hostname,
    signature: 'unsigned',
  };
}

/**
 * Turnstile検証エンドポイント
 */
async function handleVerifyCaptcha(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get('Origin');
  const json = (body: VerifyResponse, status: number): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...corsHeaders(origin, env) },
    });

  // 本文は Turnstile fetch より前に、上限付きで読む (拒否時は外部呼び出しをしない)。
  const read = await readJsonBodyLimited(request);
  if (!read.ok) {
    return json({ success: false, score: 0, message: bodyErrorMessage(read.kind) }, 400);
  }
  const token = (read.value as { token?: unknown } | null)?.token;
  const tokenError = turnstileTokenError(token, 'Token is required');
  if (tokenError !== null) {
    return json({ success: false, score: 0, message: tokenError }, 400);
  }

  try {
    const result = await verifyTurnstile(token as string, env.TURNSTILE_SECRET_KEY);
    // siteverify 成功でも、解かれた hostname が許可ドメインでなければ拒否する
    // (同一 sitekey を使う別プロパティで解かれたトークンの流用を防ぐ)。
    // action はアプリ定義で多様 (create_tab / export_proof 等) なため allowlist 強制はしない
    // (attestation に記録はするが、proof 検証側でも信頼の主軸ではない)。
    // 公開テストキーの結果の扱い (#660) も acceptTurnstileResult が持つ。
    const isVerified = result.success && acceptTurnstileResult(result, env, '[verify-captcha]');

    // 検証結果の記録 (検証成功時のみ。署名はしない = #415)
    const attestation = isVerified ? toAttestation(result) : undefined;

    const response: VerifyResponse = {
      success: isVerified,
      score: isVerified ? 1.0 : 0,
      message: isVerified
        ? 'Verified'
        : !result.success
          ? `Verification failed: ${result['error-codes']?.join(', ') ?? 'Unknown error'}`
          : 'Verification failed: hostname not allowed',
      attestation,
    };

    return json(response, response.success ? 200 : 403);
  } catch (error) {
    console.error('[verify-captcha] unexpected error:', error);
    return json({ success: false, score: 0, message: 'Internal server error' }, 500);
  }
}

/** 発行する token。応答の形 `{ success, token }` は種類によらず同じ (不変条件 10) で、種類は token の payload が名乗る */
type IssuedSessionToken = SessionStartToken | SignedEnvelopeV1<SessionTokenPayloadV2>;

/**
 * 要求された仕様の token を発行する (#915)。`default` を置かない: 発行できる仕様を足して分岐を忘れると、
 * 別の仕様に寄らずに型検査が落ちる。
 */
function issueTokenBySpec(
  spec: IssuableSpecId,
  input: SessionStartInput,
  serverContext: SessionStartServerContext,
  signer: SessionStartSigner
): Promise<IssuedSessionToken> {
  switch (spec) {
    case LEGACY_TYPING_PROOF_SPEC_ID:
      return createSessionStartToken(input, serverContext, signer);
    case TYPING_PROOF_SPEC_V2:
      return issueSessionTokenV2(input, serverContext, signer);
  }
}

/**
 * セッション開始エンドポイント (ADR-0017)。
 *
 * Turnstile を検証し、成功したら serverNonce を焼いた ECDSA-P256 署名トークンを発行する。
 * クライアントは serverNonce を chain root (`SHA256(fp ‖ localNonce ‖ serverNonce)`) に焼き、
 * proof にトークンを同梱する (検証器が registry でオフライン検証する)。これにより
 * **Turnstile ゲート + root アンカー + 人間ゲート**を 1 リクエストで兼ね、作成時の
 * attestation の経路を置換する。署名鍵は checkpoint と同一系統 (getSigningKey)。
 * token の種類は body の任意項目 `proofSpec` で選ぶ (#915。省略は legacy)。
 */
async function handleSessionStart(request: Request, env: Env): Promise<Response> {
  const origin = request.headers.get('Origin');
  const json = (body: unknown, status: number): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...corsHeaders(origin, env) },
    });

  // 本文は Turnstile fetch・署名より前に、上限付きで読む (拒否時は外部呼び出しをしない)。
  const read = await readJsonBodyLimited(request);
  if (!read.ok) {
    return json({ success: false, message: bodyErrorMessage(read.kind) }, 400);
  }
  const parsed = read.value;

  const turnstileToken = (parsed as { turnstileToken?: unknown } | null)?.turnstileToken;
  const tokenError = turnstileTokenError(turnstileToken, 'turnstileToken is required');
  if (tokenError !== null) {
    return json({ success: false, message: tokenError }, 400);
  }

  // sessionId / fingerprintHash の検証 (shared の入力バリデーション)。
  const validation = validateSessionStartInput(parsed);
  if (!validation.ok) {
    return json({ success: false, message: validation.reason }, 400);
  }
  const input = validation.input;

  // #915: 任意の proofSpec で token の種類を選ぶ。省略は legacy (editor が新仕様へ切り替わり、#938 で legacy の
  // 発行を撤去するまで)。値域の外は Turnstile の fetch より前に 400 で返す。
  const requested = readRequestedProofSpec(parsed);
  if (!requested.ok) {
    return json({ success: false, message: requested.reason }, 400);
  }
  const proofSpec = requested.spec ?? LEGACY_TYPING_PROOF_SPEC_ID;

  // Turnstile 検証 + hostname 照合 (verify-captcha と同方針)。
  // 上流 (Turnstile API) の fetch reject / 非 JSON 応答は未捕捉例外 (1101) にせず 503 で返す (#153)。
  // editor は失敗時に非アンカーへフォールバックするため、一時障害を不透明な 1101 にすると
  // 不必要にアンカーを失う。
  let result: Awaited<ReturnType<typeof verifyTurnstile>>;
  try {
    result = await verifyTurnstile(turnstileToken as string, env.TURNSTILE_SECRET_KEY);
  } catch (err) {
    console.error('[session/start] Turnstile verification unavailable:', err);
    return json({ success: false, message: 'Turnstile verification temporarily unavailable' }, 503);
  }
  if (!result.success || !acceptTurnstileResult(result, env, '[session/start]')) {
    return json({ success: false, message: 'Turnstile verification failed' }, 403);
  }

  // 署名鍵をロード (checkpoint と同一系統)。失敗詳細はサーバログのみ。
  let signer: { keyId: string; key: CryptoKey };
  try {
    signer = await getSigningKey(env);
  } catch (err) {
    console.error('[session/start] signing key resolution failed:', err);
    return json({ success: false, message: 'Signing key is not available' }, 500);
  }

  // serverNonce を生成し、ECDSA-P256 でトークンを署名発行。
  const nonceBytes = new Uint8Array(32);
  crypto.getRandomValues(nonceBytes);
  const serverNonce = arrayBufferToHex(nonceBytes);
  const issuedAt = new Date().toISOString();

  const serverContext = {
    serverNonce,
    issuedAt,
    turnstileVerified: true,
    hostname: result.hostname || null,
    action: result.action ?? null,
  };
  const tokenSigner = { keyId: signer.keyId, privateKey: signer.key };

  let token: IssuedSessionToken;
  try {
    token = await issueTokenBySpec(proofSpec, input, serverContext, tokenSigner);
  } catch (err) {
    console.error('[session/start] token signing failed:', err);
    return json({ success: false, message: 'Failed to issue session token' }, 500);
  }

  return json({ success: true, token }, 200);
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  // CORS preflight
  if (request.method === 'OPTIONS') {
    return handleCORS(request, env);
  }

  // ルーティング
  if (url.pathname === '/api/verify-captcha' && request.method === 'POST') {
    return handleVerifyCaptcha(request, env);
  }

  // セッション開始トークン発行 (ADR-0017)
  if (url.pathname === '/api/session/start' && request.method === 'POST') {
    return handleSessionStart(request, env);
  }

  // Signed checkpoint endpoints
  if (url.pathname === '/api/checkpoint/sign' && request.method === 'POST') {
    const origin = request.headers.get('Origin');
    return handleSignCheckpoint(request, env, checkpointResponder(origin, env));
  }
  if (url.pathname === '/api/checkpoint/public-keys' && request.method === 'GET') {
    const origin = request.headers.get('Origin');
    return handlePublicKeys(checkpointResponder(origin, env));
  }

  // SEB の調査用 echo (#1043)。development 以外では未知の経路と同じ 404 を返す (中で判定する)
  if (url.pathname === '/api/dev/seb-probe' && (request.method === 'GET' || request.method === 'POST')) {
    return handleSebProbe(request, env.ENVIRONMENT, corsHeaders(request.headers.get('Origin'), env));
  }

  // ヘルスチェック
  if (url.pathname === '/health') {
    const signing = await checkSigningHealth(env);
    const health = {
      status: signing.ok ? 'ok' : 'error',
      environment: env.ENVIRONMENT,
      signing,
      checkpointStore: resolveCheckpointStore(env),
      ...(env.APP_VERSION ? { version: env.APP_VERSION } : {}),
      ...(env.GIT_COMMIT ? { gitCommit: env.GIT_COMMIT } : {}),
      ...(env.DEV_WORKTREE_ID ? { worktree: env.DEV_WORKTREE_ID } : {}),
    };
    return new Response(JSON.stringify(health), {
      status: signing.ok ? 200 : 503,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        // 別の origin の状況ページから読む (#1506)。利用者のデータを返さない読み取り専用の応答なので、どの Origin にも許す。
        // `/api/*` の CORS (ALLOWED_ORIGINS) はこれまでどおり
        'Access-Control-Allow-Origin': '*',
      },
    });
  }

  return new Response('Not Found', { status: 404 });
}

/** 全レスポンスに付けるセキュリティヘッダ。この API は JSON しか返さないので最も厳しい CSP でよい。 */
const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

/**
 * 応答にセキュリティヘッダを足す。既にあるヘッダは上書きしない。
 * 自身は絶対に throw しない (複製に失敗したら元の応答をそのまま返す)。
 */
function withSecurityHeaders(res: Response): Response {
  try {
    const out = new Response(res.body, res);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!out.headers.has(name)) out.headers.set(name, value);
    }
    return out;
  } catch {
    return res;
  }
}

async function handle(request: Request, env: Env): Promise<Response> {
  // 最終防衛 (#153): 未捕捉例外を Workers の 1101 (CORS/JSON なし) に落とさない。
  // ブラウザからは 1101 が不透明な CORS エラーに見え、意図したエラー経路に乗らない。
  try {
    return await route(request, env);
  } catch (err) {
    console.error('[worker] unhandled exception:', err);
    // 最終防衛は絶対に throw しない: CORS ヘッダ計算 (env 参照) 自体が失敗しても
    // JSON 500 を返す (ヘッダなしのフォールバック)。
    let headers: Record<string, string> = { 'Content-Type': 'application/json' };
    try {
      const origin = request.headers.get('Origin');
      headers = { ...headers, ...(corsHeaders(origin, env) as Record<string, string>) };
    } catch {
      /* env が壊れていても応答は返す */
    }
    return new Response(JSON.stringify({ success: false, message: 'Internal server error' }), {
      status: 500,
      headers,
    });
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return withSecurityHeaders(await handle(request, env));
  },
};
