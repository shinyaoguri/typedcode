/**
 * Safe Exam Browser (SEB) の調査ページ (`/seb-probe.html`。dev サーバだけ) の純関数 (#1043)。
 *
 * DOM に触れる部分は `sebProbe.ts` が持ち、ここには判定・ハッシュ・結果の組み立てだけを置く。
 * 使い方と各節の意味は docs/seb-probe.md。
 *
 * SEB のハッシュの定義 (SEB の開発者向け文書の "Browser Exam Key / Config Key"):
 * - 要求ヘッダ `X-SafeExamBrowser-RequestHash` = SHA-256(要求 URL (fragment を除く) + Browser Exam Key)
 * - 要求ヘッダ `X-SafeExamBrowser-ConfigKeyHash` = SHA-256(要求 URL (fragment を除く) + Config Key)
 * - JS API の `SafeExamBrowser.security.browserExamKey` / `configKey` は、表示中のページの URL で同じ計算をした値
 * いずれも小文字 16 進。URL と鍵 (16 進の文字列) を文字列として連結し、UTF-8 にしてからハッシュする。
 */

/** UA の SEB トークンの判定結果 */
export interface SebUserAgentInfo {
  isSeb: boolean;
  /** `SEB/<版>` の版。トークンが無ければ null */
  version: string | null;
}

/** UA に `SEB/<版>` のトークンがあるかを見る (macOS の SEB は WebKit の UA の末尾に付ける) */
export function detectSebUserAgent(ua: string): SebUserAgentInfo {
  const m = /\bSEB\/(\S+)/.exec(ua);
  return m ? { isSeb: true, version: m[1]! } : { isSeb: false, version: null };
}

/** URL から fragment (`#` 以降) を外す。SEB はハッシュの計算に fragment を含めない */
export function stripFragment(url: string): string {
  const i = url.indexOf('#');
  return i === -1 ? url : url.slice(0, i);
}

/** 入力欄の鍵を、照合に使う形 (前後の空白を除いた小文字) にする。SEB の鍵は小文字 16 進 */
export function normalizeKeyInput(raw: string): string {
  return raw.trim().toLowerCase();
}

/** SHA-256(fragment を除いた URL + 鍵) の小文字 16 進 */
export async function sebKeyHash(url: string, key: string): Promise<string> {
  const data = new TextEncoder().encode(stripFragment(url) + key);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** ハッシュの照合結果。鍵か実際の値のどちらかが無ければ `no-value` */
export interface HashComparison {
  status: 'match' | 'mismatch' | 'no-value';
  /** 照合に使った URL (fragment を除く) */
  url: string;
  /** 手元で計算した値。鍵が無ければ null */
  expected: string | null;
  /** SEB が出した値 (ヘッダか JS API)。無ければ null */
  actual: string | null;
}

/**
 * 手元で計算したハッシュと、SEB が出した値を比べる。鍵は `normalizeKeyInput` を通した値を渡す。
 * 実際の値は大文字小文字を区別せずに比べる。
 */
export async function compareSebHash(url: string, key: string, actual: string | null): Promise<HashComparison> {
  const target = stripFragment(url);
  const expected = key === '' ? null : await sebKeyHash(target, key);
  const got = actual === null || actual === '' ? null : actual;
  if (expected === null || got === null) return { status: 'no-value', url: target, expected, actual: got };
  return { status: expected === got.toLowerCase() ? 'match' : 'mismatch', url: target, expected, actual: got };
}

/** `window.SafeExamBrowser` から読み取った値 */
export interface SebJsApiInfo {
  present: boolean;
  version: string | null;
  configKey: string | null;
  browserExamKey: string | null;
  appVersion: string | null;
  hasUpdateKeys: boolean;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** `window.SafeExamBrowser` の値を、形を信用せずに読む (無い・形が違うときは null で埋める) */
export function readSebJsApi(seb: unknown): SebJsApiInfo {
  if (seb === null || (typeof seb !== 'object' && typeof seb !== 'function')) {
    return {
      present: false,
      version: null,
      configKey: null,
      browserExamKey: null,
      appVersion: null,
      hasUpdateKeys: false,
    };
  }
  const obj = seb as { version?: unknown; security?: unknown };
  const security =
    obj.security !== null && typeof obj.security === 'object'
      ? (obj.security as { configKey?: unknown; browserExamKey?: unknown; appVersion?: unknown; updateKeys?: unknown })
      : {};
  return {
    present: true,
    version: stringOrNull(obj.version),
    configKey: stringOrNull(security.configKey),
    browserExamKey: stringOrNull(security.browserExamKey),
    appVersion: stringOrNull(security.appVersion),
    hasUpdateKeys: typeof security.updateKeys === 'function',
  };
}

/** `updateKeys` を呼んだ結果 */
export type UpdateKeysOutcome = 'updated' | 'timeout' | 'unavailable' | 'error';

/**
 * `SafeExamBrowser.security.updateKeys(callback)` を呼び、callback が来るか `timeoutMs` が過ぎるまで待つ。
 * SEB は URL が変わった後 (pushState など) に JS API の値を計算し直すためにこれを用意している。
 * 時計は `schedule` で差し替えられる (テスト用)。
 */
export function callUpdateKeys(
  seb: unknown,
  timeoutMs: number,
  schedule: (fn: () => void, ms: number) => unknown = setTimeout
): Promise<UpdateKeysOutcome> {
  const security = (seb as { security?: { updateKeys?: unknown } } | null | undefined)?.security;
  const updateKeys = security?.updateKeys;
  if (typeof updateKeys !== 'function') return Promise.resolve('unavailable');
  return new Promise((resolve) => {
    let settled = false;
    const settle = (outcome: UpdateKeysOutcome): void => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
    schedule(() => settle('timeout'), timeoutMs);
    try {
      (updateKeys as (cb: () => void) => unknown).call(security, () => settle('updated'));
    } catch {
      settle('error');
    }
  });
}

/** `url` の `nonce` クエリを `nonce` に置き換えた (無ければ足した) URL。fragment は保つ */
export function withNonce(url: string, nonce: string): string {
  const u = new URL(url);
  u.searchParams.set('nonce', nonce);
  return u.toString();
}

/** `url` の `nonce` クエリ。無ければ null */
export function nonceOf(url: string): string | null {
  return new URL(url).searchParams.get('nonce');
}

/**
 * 調査ページの文書に付ける COEP。既定は dev サーバの `server.headers` のまま (`credentialless`) で、
 * `?coep=require-corp` を付けて開いたときだけ `require-corp` になる (WebKit は `credentialless` を実装していない。docs/seb-probe.md)
 */
export type CoepMode = 'credentialless' | 'require-corp';

/** 調査ページのパス (dev サーバの `server.headers` を差し替える対象。vite.config.ts) */
export const SEB_PROBE_PATH = '/seb-probe.html';

/** COEP の切り替えのクエリの名前 */
const COEP_PARAM = 'coep';

/** クエリ文字列 (`?` 付きでも無しでもよい) から COEP の切り替えを読む。`require-corp` 以外 (無い・別の値) は既定 */
export function coepModeOf(search: string): CoepMode {
  return new URLSearchParams(search).get(COEP_PARAM) === 'require-corp' ? 'require-corp' : 'credentialless';
}

/**
 * dev サーバへの要求 (`req.url`。パス + クエリ) が、調査ページを `?coep=require-corp` で開くものなら `'require-corp'`、
 * それ以外 (別のパス・クエリ無し・別の値) は null。vite.config.ts が、この要求の文書の COEP だけを差し替えるのに使う
 */
export function sebProbeCoepOverride(url: string | undefined): 'require-corp' | null {
  if (url === undefined) return null;
  const withoutFragment = stripFragment(url);
  const q = withoutFragment.indexOf('?');
  const path = q === -1 ? withoutFragment : withoutFragment.slice(0, q);
  if (path !== SEB_PROBE_PATH || q === -1) return null;
  return coepModeOf(withoutFragment.slice(q + 1)) === 'require-corp' ? 'require-corp' : null;
}

/**
 * 調査ページを `mode` の COEP で開き直す URL。`credentialless` (既定) なら `coep` のクエリを外す。
 * nonce は前の読み込みの調査の印なので外し、fragment も外す
 */
export function coepModeUrl(url: string, mode: CoepMode): string {
  const u = new URL(url);
  u.searchParams.delete('nonce');
  if (mode === 'require-corp') u.searchParams.set(COEP_PARAM, mode);
  else u.searchParams.delete(COEP_PARAM);
  u.hash = '';
  return u.toString();
}

/** `byteLength` バイトの乱数の 16 進。乱数源は差し替えられる (テスト用) */
export function randomNonceHex(
  byteLength = 8,
  fill: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer> = (bytes) => crypto.getRandomValues(bytes)
): string {
  const bytes = fill(new Uint8Array(byteLength));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 送信する結果の JSON。`sections` は各節の結果をそのまま入れる */
export interface ProbeReport {
  kind: 'typedcode-seb-probe';
  /** 調査の Issue (#1043) */
  issue: 1043;
  generatedAt: string;
  location: string;
  sections: Record<string, unknown>;
}

/** 各節の結果と時刻・URL から、送信する結果の JSON を組み立てる */
export function buildProbeReport(sections: Record<string, unknown>, location: string, now: Date): ProbeReport {
  return { kind: 'typedcode-seb-probe', issue: 1043, generatedAt: now.toISOString(), location, sections };
}

// --- 6. 別 origin の部品 / 7. Turnstile (#1046) ---

/**
 * editor の `index.html` が読む Font Awesome の CSS。`index.html` は静的で定数を読めないので、同じ URL をここに置き、
 * 一致はユニットテストが見る (`index.html` の版を上げたらここも上げる)。integrity は付けない (調べたいのは届くかどうか)
 */
export const FONT_AWESOME_CSS_PATH = '/ajax/libs/font-awesome/6.5.1/css/all.min.css';

/** Font Awesome の solid の font を読ませるときの指定 (`document.fonts.load` / `check`) */
export const FONT_AWESOME_FONT = '900 16px "Font Awesome 6 Free"';

/** PyPI の JSON API で引く小さなパッケージ (届くかだけを見る) */
export const PYPI_PROBE_PACKAGE = 'six';

/** 別 origin の部品の名前。`python` だけは別のボタン (Pyodide の本体 約 10 MB を読む) */
export type PartId = 'fontAwesome' | 'clang' | 'pyodide' | 'pypi' | 'python';

/** 部品の確かめ方が返す値。`ok` は届いて使えたか */
export interface PartCheck {
  ok: boolean;
  /** HTTP の状態 (fetch で取ったときだけ) */
  httpStatus?: number | null;
  /** 補足 (font の数・`typeof loadPyodide`・Python の値など) */
  detail?: string | null;
}

/** 部品 1 つの結果 (画面と送信する JSON に出す) */
export interface PartResult {
  status: 'ok' | 'error';
  httpStatus: number | null;
  detail: string | null;
  /** 投げた例外 (`<name>: <message>`)。投げなければ null */
  error: string | null;
  /** 確かめるのに掛かった時間 (ミリ秒。整数に丸める) */
  ms: number;
}

function errorString(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

/**
 * 部品の確かめ方を走らせ、掛かった時間と結果を `PartResult` にする。投げたら `error` に入れて返す (投げ返さない)。
 * 時計は `now` で差し替えられる (テスト用。既定は `performance.now`)
 */
export async function runTimedPart(
  check: () => Promise<PartCheck>,
  now: () => number = () => performance.now()
): Promise<PartResult> {
  const start = now();
  try {
    const result = await check();
    return {
      status: result.ok ? 'ok' : 'error',
      httpStatus: result.httpStatus ?? null,
      detail: result.detail ?? null,
      error: null,
      ms: Math.round(now() - start),
    };
  } catch (err) {
    return { status: 'error', httpStatus: null, detail: null, error: errorString(err), ms: Math.round(now() - start) };
  }
}

/** 部品の節の状態。まだ何も確かめていなければ `pending`、1 つでも失敗があれば `error` */
export function partsSectionStatus(results: Partial<Record<PartId, PartResult>>): 'pending' | 'ok' | 'error' {
  const all = Object.values(results);
  if (all.length === 0) return 'pending';
  return all.some((r) => r?.status === 'error') ? 'error' : 'ok';
}

/**
 * Turnstile のサイトキーの分類。Cloudflare の公開テストキー (開発者向け文書 "Testing" の dummy sitekeys) は
 * 判定をせずに決まった結果を返すので、テストキーで token が出ても「SEB が Turnstile に通る」ことにはならない
 */
export type TurnstileSiteKeyKind =
  | 'empty'
  | 'test-always-pass'
  | 'test-always-block'
  | 'test-force-interactive'
  | 'real';

/** Cloudflare の公開テストのサイトキーと、その振る舞い (visible / invisible の別は分類に入れない) */
const TURNSTILE_TEST_SITE_KEYS: Readonly<Record<string, TurnstileSiteKeyKind>> = {
  '1x00000000000000000000AA': 'test-always-pass',
  '1x00000000000000000000BB': 'test-always-pass',
  '2x00000000000000000000AB': 'test-always-block',
  '2x00000000000000000000BB': 'test-always-block',
  '3x00000000000000000000FF': 'test-force-interactive',
};

/** サイトキーの分類 (送信する JSON に残す) */
export interface TurnstileSiteKeyInfo {
  /** 前後の空白を除いたサイトキー (公開の値。token とは違い、残してよい) */
  siteKey: string;
  kind: TurnstileSiteKeyKind;
  isTestKey: boolean;
}

/** 入力欄のサイトキーを分類する。テストキーの一覧に無い空でない値は `real` (本物かどうかは Cloudflare が決める) */
export function classifyTurnstileSiteKey(raw: string): TurnstileSiteKeyInfo {
  const siteKey = raw.trim();
  if (siteKey === '') return { siteKey, kind: 'empty', isTestKey: false };
  const kind = TURNSTILE_TEST_SITE_KEYS[siteKey] ?? 'real';
  return { siteKey, kind, isTestKey: kind !== 'real' };
}

/**
 * Turnstile の節の結果。**token の文字列は持たない** (出たかどうかだけ)。token は署名の前提になる秘密なので、
 * 画面にも送信する JSON にも出さない
 */
export interface TurnstileProbeState extends TurnstileSiteKeyInfo {
  /** api.js の読み込み */
  script: 'pending' | 'loaded' | 'error';
  /** api.js が読めなかったときの理由 */
  scriptError: string | null;
  /** `turnstile.render` が widget を返したか */
  rendered: boolean;
  /** `turnstile.render` が投げたときの理由 */
  renderError: string | null;
  tokenIssued: boolean;
  /** `error-callback` に来たエラーのコード (最後のもの) */
  errorCode: string | null;
  /** `expired-callback` が来たか (token の期限切れ) */
  expired: boolean;
  /** `timeout-callback` が来たか (対話のチャレンジの時間切れ) */
  timedOut: boolean;
  /** render を呼んでから token が出るまで (ミリ秒) */
  msToToken: number | null;
}

/** Turnstile の節に起きたこと。token の event は token の文字列を運ばない (呼び出し側で捨てる) */
export type TurnstileProbeEvent =
  | { type: 'script-loaded' }
  | { type: 'script-error'; error: string }
  | { type: 'rendered' }
  | { type: 'render-error'; error: string }
  | { type: 'token'; elapsedMs: number }
  | { type: 'error'; code: string }
  | { type: 'expired' }
  | { type: 'timeout' };

/** サイトキーから、まだ何もしていない Turnstile の節の結果を作る */
export function initialTurnstileProbe(siteKey: string): TurnstileProbeState {
  return {
    ...classifyTurnstileSiteKey(siteKey),
    script: 'pending',
    scriptError: null,
    rendered: false,
    renderError: null,
    tokenIssued: false,
    errorCode: null,
    expired: false,
    timedOut: false,
    msToToken: null,
  };
}

/** Turnstile の節の結果に、起きたことを 1 つ足す (元の値は変えない) */
export function applyTurnstileEvent(state: TurnstileProbeState, event: TurnstileProbeEvent): TurnstileProbeState {
  switch (event.type) {
    case 'script-loaded':
      return { ...state, script: 'loaded', scriptError: null };
    case 'script-error':
      return { ...state, script: 'error', scriptError: event.error };
    case 'rendered':
      return { ...state, rendered: true };
    case 'render-error':
      return { ...state, renderError: event.error };
    case 'token':
      return { ...state, tokenIssued: true, msToToken: Math.round(event.elapsedMs) };
    case 'error':
      return { ...state, errorCode: event.code };
    case 'expired':
      return { ...state, expired: true };
    case 'timeout':
      return { ...state, timedOut: true };
  }
}

/**
 * Turnstile の節の状態。サイトキーが空なら `skipped`、読み込み・描画の失敗・エラーのコード・時間切れは `error`、
 * token が出れば `ok` (出た後の期限切れは `ok` のまま。表に出す)、それ以外は待っている間 (`running`)
 */
export function turnstileSectionStatus(state: TurnstileProbeState): 'running' | 'ok' | 'error' | 'skipped' {
  if (state.kind === 'empty') return 'skipped';
  if (state.script === 'error' || state.renderError !== null || state.errorCode !== null || state.timedOut) {
    return 'error';
  }
  return state.tokenIssued ? 'ok' : 'running';
}
