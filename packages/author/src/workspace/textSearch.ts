/**
 * 教材フォルダの中の文字列の検索 (#1512)。DOM にもフォルダにも触れず、ファイルの中身は `read` で受ける。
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
}

export const MAX_MATCHES = 2000;
const LEADING_CHARS = 24;
const PREVIEW_CHARS = 200;

export function findInText(text: string, query: string, options: SearchOptions, limit = MAX_MATCHES): TextMatch[] {
  if (query === '') return [];
  // 小文字にそろえてから探すと、長さの変わる文字で桁がずれるので、正規表現に任せる
  const pattern = new RegExp(query.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'), options.matchCase ? 'gu' : 'giu');
  const matches: TextMatch[] = [];
  for (const [index, line] of text.split(/\r\n|\r|\n/).entries()) {
    for (const found of line.matchAll(pattern)) {
      if (matches.length >= limit) return matches;
      const end = found.index + found[0].length;
      matches.push({
        line: index + 1,
        column: found.index + 1,
        endColumn: end + 1,
        ...preview(line, found.index, end),
      });
    }
  }
  return matches;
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
