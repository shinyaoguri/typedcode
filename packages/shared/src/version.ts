/**
 * TypedCode バージョン定数
 * プロジェクト全体のバージョンを一元管理
 */

/**
 * Proof フォーマットバージョン
 *
 * 1.1.0: 試験モード (ADR-0006) の root 束縛を追加。casual proof の構造は不変 (加算的) だが、
 * exam proof は root 式が異なる (`proof.exam` の有無で検証器が分岐)。旧検証器は exam proof の
 * root 不一致で fail-closed = 正しい挙動。
 *
 * 1.2.0: セッション開始 ECDSA トークン (ADR-0017) を追加。casual/class の root を
 * `SHA256(fp ‖ localNonce ‖ serverNonce)` でサーバアンカーし、proof に `sessionStartToken` と
 * `rootAnchored` を加算する。トークン非同梱 (旧 proof / オフライン劣化) は `rootAnchored:false` で
 * 受理 = 後方互換。exam root 式は不変。
 *
 * 公式の検証器が受理するのは 1.2.0 だけ (1.0.0・1.1.0 は仕様別の入口の registry に無いので `unsupported`。
 * #995 / ADR-0053)。
 */
export const PROOF_FORMAT_VERSION = '1.2.0';

/** 試験問題パッケージ (`*.tcexam`) フォーマットバージョン (ADR-0006) */
export const EXAM_PACKAGE_FORMAT_VERSION = 1 as const;

/** proof の `exam` ブロックのバージョン (ADR-0006) */
export const EXAM_PROOF_VERSION = 1 as const;

/** チェーン根束縛の方式バージョン (ADR-0006)。root = SHA256(fp ‖ nonce ‖ packageHash ‖ startToken) */
export const EXAM_ROOT_BINDING = 'v1' as const;

/**
 * N問バンドル (ADR-0012 B-2) の root 束縛バージョン。
 * root = SHA256(fp ‖ nonce ‖ packageHash ‖ startToken ‖ problemContentHash)。
 * v1 の末尾に per-problem ハッシュを連結し、各タブを「この封印の・この問題」に束縛する。
 */
export const EXAM_ROOT_BINDING_V2 = 'v2' as const;

/** ストレージフォーマットバージョン (localStorage用、整数) */
export const STORAGE_FORMAT_VERSION = 1 as const;

/** Proof of Sequential Work の必須反復回数 */
export const POSW_ITERATIONS = 10000;

/** Signed checkpoint payload フォーマットバージョン */
export const SIGNED_CHECKPOINT_FORMAT_VERSION = 1 as const;

/** セッション開始トークン (ADR-0017) の payload フォーマットバージョン */
export const SESSION_TOKEN_FORMAT_VERSION = 1 as const;

/** `MAJOR.MINOR.PATCH` (各成分は先頭ゼロなしの 10 進数 9 桁まで)。pre-release / build metadata は受け付けない */
const STRICT_VERSION_RE = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;

export interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
}

/**
 * バージョン文字列を厳密にパースする。`MAJOR.MINOR.PATCH` 以外 (`'abc'` / `'1'` / `'1.2.0-beta'` /
 * 空文字 / 文字列以外) は `null`。proof の自己申告 `version` はこの関数を通してから使う (#223)。
 * 版の識別 (どの版を受理するか) は仕様別の入口の registry (`specs/identify.ts`) が完全一致で行う
 * (ADR-0053。下限や major の比較で受理する古いゲートは #1034 で撤去した)。
 */
export function parseVersionStrict(version: unknown): ParsedVersion | null {
  if (typeof version !== 'string') return null;
  const m = STRICT_VERSION_RE.exec(version);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

// ============================================================================
// ビルド時情報（Viteで注入される）
// ============================================================================

/** ビルド情報の型定義 */
export interface BuildInfo {
  /** アプリバージョン。ビルドに渡した版 (タグ名から `v` を除いたもの)。タグでないビルドは `dev+<コミット>` (#842) */
  appVersion: string;
  /** Gitコミットハッシュ (短縮形) */
  gitCommit: string;
  /** Gitコミット日時 */
  gitCommitDate: string;
  /** ビルド日時 */
  buildDate: string;
  /** このアプリの安定版 (production) の URL。beta の画面の「安定版を開く」のリンクに使う (#1103)。注入されなければ空文字 */
  stableAppUrl: string;
}

/** グローバル定義の型宣言 */
declare const __APP_VERSION__: string;
declare const __GIT_COMMIT__: string;
declare const __GIT_COMMIT_DATE__: string;
declare const __BUILD_DATE__: string;
declare const __STABLE_APP_URL__: string;

/** ビルド情報を取得 */
export function getBuildInfo(): BuildInfo {
  return {
    appVersion: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev',
    gitCommit: typeof __GIT_COMMIT__ !== 'undefined' ? __GIT_COMMIT__ : 'unknown',
    gitCommitDate: typeof __GIT_COMMIT_DATE__ !== 'undefined' ? __GIT_COMMIT_DATE__ : '',
    buildDate: typeof __BUILD_DATE__ !== 'undefined' ? __BUILD_DATE__ : new Date().toISOString(),
    stableAppUrl: typeof __STABLE_APP_URL__ !== 'undefined' ? __STABLE_APP_URL__ : '',
  };
}

/** beta 版の形 `YYYY.M.P-beta.N` (ADR-0055 / ADR-0065)。タグ名の先頭の `v` は有っても無くてもよい */
const BETA_VERSION_RE = /^v?\d{4}\.\d{1,2}\.\d+-beta\.\d+$/;

/**
 * beta 版のビルドか (#1103)。配信のチャンネルは版の文字列だけから決める (そのための環境変数は持たない)。
 * 正式版 (`2027.2.0`)・タグでないビルド (`dev+abc1234`・`dev`)・形の崩れた版は beta にしない。
 */
export function isBetaVersion(appVersion: string): boolean {
  return BETA_VERSION_RE.test(appVersion);
}

/**
 * About に出す版の表記。数字で始まる版 (`2027.2.0-beta.3`) にだけ先頭に `v` を付け、
 * タグでないビルドの版 (`dev+abc1234`・`dev`) はそのまま返す (#842)。
 */
export function formatAppVersion(appVersion: string): string {
  return /^\d/.test(appVersion) ? `v${appVersion}` : appVersion;
}

/** GitHub リポジトリ情報 */
export const GITHUB_REPO = 'shinyaoguri/typedcode';
export const GITHUB_URL = `https://github.com/${GITHUB_REPO}`;
export const AUTHOR_GITHUB = 'shinyaoguri';
