/**
 * 教材フォルダの中の文字列の検索と置き換え (#1512 / #1577)。DOM にもフォルダにも触れず、ファイルの中身は `read` で受ける。
 *
 * 条件 (大文字と小文字の区別・単語単位・正規表現) と、置き換え後の文字の `$1` などの読み方は VS Code に合わせる。探すのは
 * 1 行の中だけ。空の一致 (`x*` など) は数えない。
 *
 * 行と桁は Monaco と同じ数え方 (1 始まり、桁は UTF-16 の単位) で返す。
 */

export interface TextMatch {
  readonly line: number;
  readonly column: number;
  readonly endColumn: number;
  /** 一覧に出す、一致した所の前後 */
  readonly preview: string;
  /** `preview` の中の、一致した所 */
  readonly highlight: readonly [start: number, end: number];
}

export interface FileMatches {
  readonly path: string;
  readonly matches: readonly TextMatch[];
}

export interface SearchResult {
  readonly files: readonly FileMatches[];
  readonly count: number;
  /** 多すぎて途中で打ち切った */
  readonly limited: boolean;
}

export interface SearchOptions {
  readonly matchCase: boolean;
  /** 単語の途中で始まる・終わる一致を除く。単語の文字は `\w` (日本語の文字は、どこでも区切りとみなす) */
  readonly wholeWord?: boolean;
  readonly regex?: boolean;
}

export type SearchPattern =
  { readonly ok: true; readonly pattern: RegExp } | { readonly ok: false; readonly message: string };

export const MAX_MATCHES = 2000;
const LEADING_CHARS = 24;
const PREVIEW_CHARS = 200;

const LINE_BREAK = /(\r\n|\r|\n)/;
/** 単語の途中でない位置 */
const WORD_EDGE = '(?!(?<=\\w)\\w)';

export function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

/** 探す条件を正規表現にする。打たれた正規表現が正しくなければ理由を返す */
export function searchPattern(query: string, options: SearchOptions): SearchPattern {
  const source = options.regex ? query : escapeRegExp(query);
  // 小文字にそろえてから探すと、長さの変わる文字で桁がずれるので、正規表現に任せる
  const flags = options.matchCase ? 'gu' : 'giu';
  try {
    const pattern = new RegExp(source, flags);
    if (!options.wholeWord) return { ok: true, pattern };
    return { ok: true, pattern: new RegExp(`${WORD_EDGE}(?:${source})${WORD_EDGE}`, flags) };
  } catch (error) {
    // `Invalid regular expression: /(/gu: Unterminated group` の、理由の所だけ
    const { message } = error as SyntaxError;
    return { ok: false, message: message.slice(message.lastIndexOf(': ') + 1).trim() };
  }
}

function matchesIn(line: string, pattern: RegExp): RegExpExecArray[] {
  return [...line.matchAll(pattern)].filter(([found]) => found !== '');
}

/** 正しくない正規表現では何も見つからない (理由は `searchPattern` で確かめる) */
export function findInText(text: string, query: string, options: SearchOptions, limit = MAX_MATCHES): TextMatch[] {
  const compiled = searchPattern(query, options);
  if (query === '' || !compiled.ok) return [];
  const matches: TextMatch[] = [];
  for (const [index, line] of text.split(/\r\n|\r|\n/).entries()) {
    for (const found of matchesIn(line, compiled.pattern)) {
      if (matches.length >= limit) return matches;
      matches.push(toMatch(index + 1, line, found));
    }
  }
  return matches;
}

function toMatch(lineNumber: number, line: string, found: RegExpExecArray): TextMatch {
  const end = found.index + found[0].length;
  return {
    line: lineNumber,
    column: found.index + 1,
    endColumn: end + 1,
    ...preview(line, found.index, end),
  };
}

export interface TextReplacement {
  readonly text: string;
  readonly count: number;
}

/**
 * 一致した所を置き換える。`only` があればその 1 か所だけで、検索の後に中身が変わって同じ所に無ければ何もしない。
 * 正規表現のときだけ、`replacement` の中の `$1` などを読む
 */
export function replaceInText(
  text: string,
  query: string,
  options: SearchOptions,
  replacement: string,
  only?: TextMatch
): TextReplacement {
  const compiled = searchPattern(query, options);
  if (query === '' || !compiled.ok) return { text, count: 0 };
  const lineBreak = LINE_BREAK.exec(text)?.[0] ?? '\n';
  let count = 0;
  // 奇数番目は改行
  const parts = text.split(LINE_BREAK).map((line, index) => {
    if (index % 2 === 1) return line;
    let replaced = '';
    let from = 0;
    for (const found of matchesIn(line, compiled.pattern)) {
      if (only && !isSameMatch(toMatch(index / 2 + 1, line, found), only)) continue;
      replaced += line.slice(from, found.index);
      replaced += options.regex ? expand(replacement, found, lineBreak) : replacement;
      from = found.index + found[0].length;
      count++;
    }
    return replaced + line.slice(from);
  });
  return { text: parts.join(''), count };
}

function isSameMatch(a: TextMatch, b: TextMatch): boolean {
  return a.line === b.line && a.column === b.column && a.endColumn === b.endColumn && a.preview === b.preview;
}

/** `$1`〜`$99`・`$&` (`$0`)・`$$` と、`\n`・`\t`・`\\` を読む。無い番号の `$` は文字のまま残す */
function expand(replacement: string, found: RegExpExecArray, lineBreak: string): string {
  const escapes: Record<string, string> = { n: lineBreak, t: '\t', '\\': '\\' };
  return replacement.replace(/\\([nt\\])|\$(?:([$&])|(\d{1,2}))/g, (all, escaped, sign, digits: string | undefined) => {
    if (escaped !== undefined) return escapes[escaped]!;
    if (sign !== undefined) return sign === '$' ? '$' : found[0];
    if (Number(digits) < found.length) return found[Number(digits)] ?? '';
    // `$12` は、12 番が無ければ 1 番と文字の 2
    const first = Number(digits![0]);
    return digits!.length === 2 && first < found.length ? `${found[first] ?? ''}${digits![1]}` : all;
  });
}

/** 行の始めの空白は出さず、一致した所が離れていれば手前を略す */
function preview(line: string, start: number, end: number): Pick<TextMatch, 'preview' | 'highlight'> {
  const indent = Math.min(line.length - line.trimStart().length, start);
  const from = start - indent > LEADING_CHARS ? start - LEADING_CHARS : indent;
  const prefix = from > indent ? '…' : '';
  const shown = `${prefix}${line.slice(from, from + PREVIEW_CHARS)}`;
  const offset = prefix.length - from;
  return { preview: shown, highlight: [start + offset, Math.min(end + offset, shown.length)] };
}

/**
 * ファイルを順に探す。`read` が null を返したファイル (テキストでない) と、読めなかったファイルは飛ばす。
 * `isCurrent` が false になったら (新しい検索が始まった)、途中でやめて null を返す
 */
export async function searchFiles(
  paths: readonly string[],
  read: (path: string) => Promise<string | null>,
  query: string,
  options: SearchOptions,
  isCurrent: () => boolean = () => true
): Promise<SearchResult | null> {
  const files: FileMatches[] = [];
  let count = 0;
  for (const path of paths) {
    const text = await read(path).catch(() => null);
    if (!isCurrent()) return null;
    if (text === null) continue;
    const matches = findInText(text, query, options, MAX_MATCHES - count + 1);
    const kept = matches.slice(0, MAX_MATCHES - count);
    if (kept.length > 0) files.push({ path, matches: kept });
    count += kept.length;
    if (matches.length > kept.length) return { files, count, limited: true };
  }
  return { files, count, limited: false };
}
