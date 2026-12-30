/**
 * ターミナルのコマンド行 (#1619) を読む純粋関数。C の入門に出てくる書き方だけを受け取る。
 *
 * - 単語の区切り・`'…'`・`"…"`・`\`、`$?`、`*` と `?` (ファイル名の展開)、`#` から後ろのコメント
 * - つなぎは `&&` と `;`、向きの変更は `<`・`>`・`>>`
 * - 受け取らない記号 (`|`・`||`・`&`・`2>`・`<<`・かっこ・バッククォート) は、黙って別の意味にせず、記号の名前を返す
 */

/** 単語 1 つ。引用符の外の `*` と `?` だけがファイル名に展開される */
export interface ShellWord {
  text: string;
  /** 展開に使う形 (引用符の中の `*`・`?` は印を付けない)。展開の記号が無ければ null */
  glob: RegExp | null;
}

export interface ShellRedirect {
  kind: '<' | '>' | '>>';
  target: ShellWord;
}

export interface ShellCommand {
  words: ShellWord[];
  redirects: ShellRedirect[];
  /** 前のコマンドが成功したときだけ動かす (`&&`) */
  onlyAfterSuccess: boolean;
}

export type ParsedLine =
  | { ok: true; commands: ShellCommand[] }
  /** `unsupported` = 受け取らない記号、`syntax` = 並びがおかしい、`unclosed` = 引用符が閉じていない */
  | { ok: false; reason: 'unsupported' | 'syntax' | 'unclosed'; token: string };

const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/g;

type Token = { kind: 'word'; word: ShellWord } | { kind: 'op'; op: '&&' | ';' | '<' | '>' | '>>' };

type Lexed = { ok: true; tokens: Token[] } | Extract<ParsedLine, { ok: false }>;

/** `lastExitCode` は `$?` の値 */
export function parseCommandLine(line: string, lastExitCode: number): ParsedLine {
  const lexed = lex(line, lastExitCode);
  if (!lexed.ok) return lexed;

  const commands: ShellCommand[] = [];
  let current: ShellCommand = { words: [], redirects: [], onlyAfterSuccess: false };
  let afterAnd = false;
  for (let i = 0; i < lexed.tokens.length; i++) {
    const token = lexed.tokens[i] as Token;
    if (token.kind === 'word') {
      current.words.push(token.word);
      afterAnd = false;
      continue;
    }
    if (token.op === '&&' || token.op === ';') {
      if (current.words.length === 0) return { ok: false, reason: 'syntax', token: token.op };
      commands.push(current);
      afterAnd = token.op === '&&';
      current = { words: [], redirects: [], onlyAfterSuccess: afterAnd };
      continue;
    }
    const target = lexed.tokens[++i];
    if (target?.kind !== 'word') return { ok: false, reason: 'syntax', token: target ? target.op : 'newline' };
    current.redirects.push({ kind: token.op, target: target.word });
  }
  if (current.words.length > 0) commands.push(current);
  else if (current.redirects.length > 0 || afterAnd) return { ok: false, reason: 'syntax', token: 'newline' };
  return { ok: true, commands };
}

function lex(line: string, lastExitCode: number): Lexed {
  const tokens: Token[] = [];
  let text = '';
  let pattern = '';
  let hasGlob = false;
  /** 書きかけの単語があるか (`''` のような空の単語も 1 つに数える) */
  let open = false;

  const add = (value: string) => {
    text += value;
    pattern += value.replace(REGEXP_SPECIAL, '\\$&');
    open = true;
  };
  const endWord = () => {
    if (open) tokens.push({ kind: 'word', word: { text, glob: hasGlob ? new RegExp(`^${pattern}$`, 'u') : null } });
    text = '';
    pattern = '';
    hasGlob = false;
    open = false;
  };
  const unsupported = (token: string): Lexed => ({ ok: false, reason: 'unsupported', token });

  let i = 0;
  while (i < line.length) {
    const ch = line[i] as string;
    const next = line[i + 1];
    if (ch === ' ' || ch === '\t') {
      endWord();
      i++;
    } else if (ch === '#' && !open) {
      break;
    } else if (ch === "'") {
      const end = line.indexOf("'", i + 1);
      if (end < 0) return { ok: false, reason: 'unclosed', token: "'" };
      add(line.slice(i + 1, end));
      i = end + 1;
    } else if (ch === '"') {
      open = true;
      i++;
      while (line[i] !== '"') {
        if (i >= line.length) return { ok: false, reason: 'unclosed', token: '"' };
        if (line[i] === '\\' && /["\\$`]/.test(line[i + 1] ?? '')) {
          add(line[i + 1] as string);
          i += 2;
        } else if (line.startsWith('$?', i)) {
          add(String(lastExitCode));
          i += 2;
        } else {
          add(line[i++] as string);
        }
      }
      i++;
    } else if (ch === '\\' && next !== undefined) {
      add(next);
      i += 2;
    } else if (ch === '$' && next === '?') {
      add(String(lastExitCode));
      i += 2;
    } else if (ch === '*' || ch === '?') {
      text += ch;
      // `.` で始まる名前と、フォルダの区切りは展開に入れない (シェルと同じ)
      pattern += `${pattern === '' ? '(?!\\.)' : ''}[^/]${ch === '*' ? '*' : ''}`;
      hasGlob = true;
      open = true;
      i++;
    } else if (ch === '&' && next === '&') {
      endWord();
      tokens.push({ kind: 'op', op: '&&' });
      i += 2;
    } else if (ch === ';') {
      endWord();
      tokens.push({ kind: 'op', op: ';' });
      i++;
    } else if (ch === '<' || ch === '>') {
      if (/^\d$/.test(text)) return unsupported(`${text}${ch}`);
      endWord();
      if (ch === '<' && next === '<') return unsupported('<<');
      if (next === '&') return unsupported(`${ch}&`);
      const double = ch === '>' && next === '>';
      tokens.push({ kind: 'op', op: double ? '>>' : ch });
      i += double ? 2 : 1;
    } else if (ch === '|') {
      return unsupported(next === '|' ? '||' : '|');
    } else if (ch === '&' || ch === '`' || ch === '(' || ch === ')' || (ch === '$' && next === '(')) {
      return unsupported(ch);
    } else {
      const point = String.fromCodePoint(line.codePointAt(i) as number);
      add(point);
      i += point.length;
    }
  }
  endWord();
  return { ok: true, tokens };
}

/** 単語をファイル名に展開する。当てはまる名前が無ければ、打ったまま 1 つを返す (シェルと同じ) */
export function expandWord({ text, glob }: ShellWord, names: readonly string[]): string[] {
  if (!glob) return [text];
  const dotSlash = text.startsWith('./');
  const matched = names.filter((name) => glob.test(dotSlash ? `./${name}` : name)).sort();
  return matched.length > 0 ? matched.map((name) => (dotSlash ? `./${name}` : name)) : [text];
}
