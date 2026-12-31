/**
 * Safe Exam Browser の設定のうち、解答か提出で困るもの (#1605 / ADR-1605。項目の正本は docs/system-spec.md §4.10)。
 *
 * 書き出しは止めず、知らせるだけ。見るのは、実機で困ると分かったものに限る (#1070)。ファイルに無いキーは、macOS 版の SEB の
 * 既定値で考える: ダウンロードは許可、アップロードは不許可、WebView は環境によって旧式になる。
 */

import { CLANG_ASSETS_ORIGIN, PYODIDE_CDN_URL, PYPI_ORIGINS } from '@typedcode/code-runtime/origins';
import type { SebDict, SebValue } from './plist.js';

export type SebWarning =
  /** 旧式の WebView を使う: C / C++・Python が動かず、SEB の記録も残らない */
  | { readonly kind: 'legacy-webview' }
  /** ページの中身の絞り込み: 旧式の WebView に戻る */
  | { readonly kind: 'content-filter' }
  /** ダウンロードできない: 答案の ZIP を保存できない */
  | { readonly kind: 'downloads' }
  /** アップロードできない: 答案の添付も、問題のファイルの選択もできない */
  | { readonly kind: 'uploads' }
  /** 画面の取得を許す: アセスメントモードを使わなくなる (#1041) */
  | { readonly kind: 'screen-capture' }
  /** 開始 URL が TypedCode の SEB 用でない入口: C / C++・Python が動かない */
  | { readonly kind: 'start-url' }
  /** URL フィルタが、要るホストを許していない (`hosts`) */
  | { readonly kind: 'url-filter'; readonly hosts: readonly string[] };

export type SebWarningKind = SebWarning['kind'];

export interface SebWarningContext {
  /** editor の origin (`VITE_EDITOR_URL`) */
  readonly editorOrigin: string;
  /** 試験の許可言語 */
  readonly languages: readonly string[];
}

/** 人間確認 (Turnstile) の配信元。editor の CSP (`config/deliveryHeaders.ts`) が許すものと同じ */
const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';
/** `browserWindowWebView` のうち、新しい WebView だけを使う値 */
const MODERN_WEBVIEW = 3n;
/** URL フィルタの規則の `action` のうち、許可 */
const ALLOW = 1n;

const PYTHON_ORIGINS = [new URL(PYODIDE_CDN_URL).origin, ...PYPI_ORIGINS];
/** 言語の実行が使う、editor の外の配信元 */
const LANGUAGE_ORIGINS: ReadonlyMap<string, readonly string[]> = new Map([
  ['c', [CLANG_ASSETS_ORIGIN]],
  ['cpp', [CLANG_ASSETS_ORIGIN]],
  ['python', PYTHON_ORIGINS],
]);

export function sebWarnings(settings: SebDict, context: SebWarningContext): SebWarning[] {
  const is = (key: string, expected: boolean): boolean => booleanOf(settings, key) === expected;
  const warnings: SebWarning[] = [];
  if (integerOf(settings, 'browserWindowWebView') !== MODERN_WEBVIEW) warnings.push({ kind: 'legacy-webview' });
  if (is('URLFilterEnableContentFilter', true)) warnings.push({ kind: 'content-filter' });
  if (is('allowDownloads', false) || is('allowDownUploads', false)) warnings.push({ kind: 'downloads' });
  if (!is('allowUploads', true)) warnings.push({ kind: 'uploads' });
  if (is('allowScreenCapture', true) || is('browserMediaCaptureScreen', true)) {
    warnings.push({ kind: 'screen-capture' });
  }
  if (opensPlainEntry(startUrl(settings), context.editorOrigin)) warnings.push({ kind: 'start-url' });
  const hosts = is('URLFilterEnable', true) ? blockedHosts(settings, context) : [];
  if (hosts.length > 0) warnings.push({ kind: 'url-filter', hosts });
  return warnings;
}

/** 開始 URL のホスト (ポートも)。無い・URL として読めないなら null */
export function sebStartHost(settings: SebDict): string | null {
  return startUrl(settings)?.host || null;
}

function startUrl(settings: SebDict): URL | null {
  const value = settings.entries.get('startURL');
  return value?.type === 'string' && URL.canParse(value.value) ? new URL(value.value) : null;
}

function opensPlainEntry(url: URL | null, editorOrigin: string): boolean {
  return url?.origin === new URL(editorOrigin).origin && !/^\/seb(\/|$)/.test(url.pathname);
}

/** 試験に要るホストのうち、URL フィルタの有効な許可の規則のどれにも合わないもの */
function blockedHosts(settings: SebDict, { editorOrigin, languages }: SebWarningContext): string[] {
  const rules = settings.entries.get('URLFilterRules');
  const allowed = (rules?.type === 'array' ? rules.items : []).filter(isActiveAllow);
  const origins = [
    editorOrigin,
    TURNSTILE_ORIGIN,
    ...languages.flatMap((language) => LANGUAGE_ORIGINS.get(language.trim()) ?? []),
  ].map((origin) => new URL(origin));
  const blocked = origins.filter((origin) => !allowed.some((rule) => allows(rule, origin)));
  return [...new Set(blocked.map(({ hostname }) => hostname))];
}

function isActiveAllow(rule: SebValue): rule is SebDict {
  return rule.type === 'dict' && booleanOf(rule, 'active') === true && integerOf(rule, 'action') === ALLOW;
}

/** 規則がホストを許すか。ポートとパスは見ない (同じホストの中のどこを許すかは、教員が決める) */
function allows(rule: SebDict, origin: URL): boolean {
  const expression = rule.entries.get('expression');
  if (expression?.type !== 'string') return false;
  if (booleanOf(rule, 'regex') === true) {
    try {
      return new RegExp(expression.value, 'i').test(`${origin.origin}/`);
    } catch {
      return false;
    }
  }
  const [, scheme = '*', host = ''] =
    /^(?:([^:/?#]+):\/\/)?(?:[^@/?#]*@)?([^:/?#]*)/.exec(expression.value.trim()) ?? [];
  return wildcard(scheme).test(origin.protocol.slice(0, -1)) && hostPattern(host).test(origin.hostname);
}

/** 先頭が `.` ならそのホストだけ、そうでなければサブドメインも合う */
function hostPattern(host: string): RegExp {
  if (host === '') return /(?!)/;
  return host.startsWith('.') ? wildcard(host.slice(1)) : wildcard(host, '(?:.*\\.)?');
}

/** `*` をどの文字列にも合わせる、全体で照らす正規表現 */
function wildcard(pattern: string, prefix = ''): RegExp {
  const source = pattern.split('*').map(escapeRegExp).join('.*');
  return new RegExp(`^${prefix}${source}$`, 'i');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
}

function booleanOf(settings: SebDict, key: string): boolean | undefined {
  const value = settings.entries.get(key);
  return value?.type === 'boolean' ? value.value : undefined;
}

function integerOf(settings: SebDict, key: string): bigint | undefined {
  const value = settings.entries.get(key);
  return value?.type === 'integer' ? value.value : undefined;
}
