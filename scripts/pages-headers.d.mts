// scripts/pages-headers.mjs の型 (アプリの src は allowJs を持たないので、ここから型を読む)。実装の JSDoc と同じ形に保つ

/** CSP の directive (順序は出力の順序) */
export type CspDirectives = ReadonlyArray<readonly [directive: string, sources: readonly string[]]>;

/** `_headers` の 1 つの規則 */
export interface HeaderRule {
  /** パスの形 (`*` は任意の文字列。Pages の splat) */
  path: string;
  /** 先に当たった規則が付けたヘッダのうち、外すもの (Pages の `! 名前`)。この規則の `headers` より先に外す */
  detach: readonly string[];
  headers: Readonly<Record<string, string>>;
}

export function versionFileHeaderRule(): HeaderRule;
export function serializeCsp(directives: CspDirectives): string;
export function renderHeadersFile(rules: readonly HeaderRule[]): string;
export function parseHeadersFile(text: string): HeaderRule[];
export function headerPathMatches(pattern: string, pathname: string): boolean;
export function effectiveHeaders(rules: readonly HeaderRule[], pathname: string): Record<string, string>;
export function parseCsp(value: string): Map<string, string[]>;
