/**
 * コマンド行の編集 (#1619)。xterm の onData の文字列を受け取り、行の中身とカーソルを動かして、描き直す制御文字列を返す。
 *
 * プログラムの stdin の行規律 (`terminal/stdinLineDiscipline.ts`) とは別に持つ。あちらは端末の決まりどおり
 * 「消す」だけができ、矢印キーは効かない。ここは手元のシェルと同じく、←→ での移動と ↑↓ での履歴を持つ
 */

/** 行の外で扱うキー */
export type EditorAction =
  { kind: 'submit'; line: string } | { kind: 'interrupt' } | { kind: 'clear' } | { kind: 'complete'; before: string };

export interface EditorStep {
  /** ターミナルに書く文字列 */
  output: string;
  /** 行の外で扱うキーが来たら、そこで止まる */
  action: EditorAction | null;
  /** まだ処理していない残りの入力 (`action` で止まったとき。貼り付けた 2 行目など) */
  rest: string;
}

const MAX_HISTORY = 200;

const ESC = '\x1b';

/** ESC に続くキーの列 (CSI と SS3) */
const KEY_SEQUENCE = /^(?:\[([0-9;?]*)([@-~])|O(.)|)/u;

const WIDE =
  /^[\u1100-\u115f\u2e80-\u303e\u3041-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]$/u;
const COMBINING = /^\p{M}$/u;

/** 文字が端末で使う桁数 */
export function charWidth(char: string): 0 | 1 | 2 {
  if (COMBINING.test(char)) return 0;
  return WIDE.test(char) ? 2 : 1;
}

export class LineEditor {
  /** 行の中身 (コードポイント単位) */
  private chars: string[] = [];
  private cursor = 0;
  private readonly history: string[] = [];
  /** ↑↓ で見ている履歴の位置。末尾 (= history.length) は書きかけの行 */
  private historyIndex = 0;
  private draft = '';

  /**
   * @param prompt 行の先頭に出す文字列 (1 桁の文字だけ)
   * @param columns 今のターミナルの桁数
   */
  constructor(
    private readonly prompt: string,
    private readonly columns: () => number
  ) {}

  get line(): string {
    return this.chars.join('');
  }

  /** プロンプトと書きかけの行を、行の先頭から描く */
  draw(): string {
    return `${this.prompt}${this.line}${this.afterText()}`;
  }

  /** カーソルの位置に文字列を入れる (補完) */
  insert(text: string): string {
    return this.edit(() => {
      const added = Array.from(text);
      this.chars.splice(this.cursor, 0, ...added);
      this.cursor += added.length;
    });
  }

  /** 書きかけの行を捨てる (Ctrl+C) */
  discard(): string {
    const output = this.move(this.chars.length);
    this.reset();
    return output;
  }

  feed(data: string): EditorStep {
    let output = '';
    let rest = data;
    const stop = (action: EditorAction): EditorStep => ({ output, action, rest });
    while (rest !== '') {
      if (rest.startsWith(ESC)) {
        const [sequence = '', digits = '', final, ss3 = ''] = KEY_SEQUENCE.exec(rest.slice(1)) ?? [];
        rest = rest.slice(1 + sequence.length);
        output += this.key(`${digits}${final ?? ss3}`);
        continue;
      }
      const char = String.fromCodePoint(rest.codePointAt(0) as number);
      rest = rest.slice(char.length);
      switch (char) {
        case '\r':
        case '\n': {
          if (char === '\r' && rest.startsWith('\n')) rest = rest.slice(1);
          const line = this.line;
          output += `${this.move(this.chars.length)}\n`;
          this.remember(line);
          this.reset();
          return stop({ kind: 'submit', line });
        }
        case '\x03':
          output += `${this.discard()}^C\n`;
          return stop({ kind: 'interrupt' });
        case '\x0c':
          return stop({ kind: 'clear' });
        case '\t':
          return stop({ kind: 'complete', before: this.chars.slice(0, this.cursor).join('') });
        case '\x7f':
        case '\b':
          if (this.cursor > 0) output += this.edit(() => this.chars.splice(--this.cursor, 1));
          break;
        case '\x04':
          if (this.cursor < this.chars.length) output += this.edit(() => this.chars.splice(this.cursor, 1));
          break;
        case '\x01':
          output += this.move(0);
          break;
        case '\x05':
          output += this.move(this.chars.length);
          break;
        case '\x0b':
          output += this.edit(() => this.chars.splice(this.cursor));
          break;
        case '\x15':
          output += this.edit(() => {
            this.chars.splice(0, this.cursor);
            this.cursor = 0;
          });
          break;
        default:
          // 残りの制御文字 (C1 を含む) は捨てる
          if (!/^\p{Cc}$/u.test(char)) output += this.insert(char);
      }
    }
    return { output, action: null, rest: '' };
  }

  private key(sequence: string): string {
    switch (sequence) {
      case 'A':
        return this.recall(this.historyIndex - 1);
      case 'B':
        return this.recall(this.historyIndex + 1);
      case 'C':
        return this.move(Math.min(this.cursor + 1, this.chars.length));
      case 'D':
        return this.move(Math.max(this.cursor - 1, 0));
      case 'H':
      case '1~':
        return this.move(0);
      case 'F':
      case '4~':
        return this.move(this.chars.length);
      case '3~':
        return this.cursor < this.chars.length ? this.edit(() => this.chars.splice(this.cursor, 1)) : '';
      default:
        return '';
    }
  }

  private recall(index: number): string {
    if (index < 0 || index > this.history.length || index === this.historyIndex) return '';
    if (this.historyIndex === this.history.length) this.draft = this.line;
    this.historyIndex = index;
    return this.edit(() => {
      this.chars = Array.from(this.history[index] ?? this.draft);
      this.cursor = this.chars.length;
    });
  }

  /** 履歴に足す。空の行と、直前と同じ行は足さない */
  remember(line: string): void {
    if (line.trim() !== '' && this.history.at(-1) !== line) this.history.push(line);
    if (this.history.length > MAX_HISTORY) this.history.shift();
    this.historyIndex = this.history.length;
  }

  private reset(): void {
    this.chars = [];
    this.cursor = 0;
    this.draft = '';
    this.historyIndex = this.history.length;
  }

  private edit(change: () => void): string {
    const { row } = this.positionOf(this.cursor);
    change();
    return `${row > 0 ? `\x1b[${row}A` : ''}\r\x1b[J${this.draw()}`;
  }

  private move(cursor: number): string {
    const from = this.positionOf(this.cursor);
    this.cursor = cursor;
    return goTo(from, this.positionOf(cursor));
  }

  /** 行の文字を書き終えたところから、カーソルの位置まで動かす */
  private afterText(): string {
    const end = this.positionOf(this.chars.length);
    // 右端ちょうどで終わると、端末のカーソルは右端に残ったままになる。次の行へ送って位置をそろえる
    const wrap = end.row > 0 && end.column === 0 ? '\n' : '';
    return `${wrap}${goTo(end, this.positionOf(this.cursor))}`;
  }

  /** `index` 番目の文字の前の位置 (プロンプトの先頭から数えた行と桁)。折り返しは端末と同じく桁数で決まる */
  private positionOf(index: number): { row: number; column: number } {
    const columns = Math.max(this.columns(), 2);
    let row = 0;
    let column = 0;
    for (const char of [...this.prompt, ...this.chars.slice(0, index)]) {
      const width = charWidth(char);
      if (column + width > columns) {
        row++;
        column = 0;
      }
      column += width;
    }
    return column >= columns ? { row: row + 1, column: 0 } : { row, column };
  }
}

function goTo(from: { row: number; column: number }, to: { row: number; column: number }): string {
  const rows = to.row - from.row;
  const vertical = rows === 0 ? '' : rows < 0 ? `\x1b[${-rows}A` : `\x1b[${rows}B`;
  if (vertical === '' && to.column === from.column) return '';
  return `${vertical}\r${to.column > 0 ? `\x1b[${to.column}C` : ''}`;
}
