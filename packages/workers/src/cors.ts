/**
 * 許可する origin の判定。CORS の応答ヘッダ (index.ts) と、SEB の記録の URL の検査 (sebAttestation.ts) が共有する。
 * 設定と環境ごとの値は docs/api.md「CORS と濫用防止の設計」。
 */

/** 許可の判定に必要な env の最小サブセット (値の意味は index.ts の `Env`) */
export interface CorsEnv {
  ALLOWED_ORIGINS?: string;
  ENVIRONMENT: string;
}

/** ALLOWED_ORIGINS (カンマ区切り) を正規化した配列にする */
export function parseAllowedOrigins(env: CorsEnv): string[] {
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
}

function isLocalhostOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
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
 * SEB の記録 (sebAttestation.ts) は、署名を求められた URL の origin を同じ判定に掛ける (#1052)。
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
export function resolveCorsOrigin(origin: string | null, env: CorsEnv): string | null {
  if (!origin) return null;
  const allowed = parseAllowedOrigins(env);
  if (allowed.some((pattern) => originMatchesPattern(origin, pattern))) return origin;
  if (env.ENVIRONMENT === 'development' && isLocalhostOrigin(origin)) return origin;
  return null; // fail-closed: 許可リストに無い (or 未設定の) Origin は拒否
}
