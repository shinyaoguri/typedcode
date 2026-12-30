/** テスト用の小さな端末: シェルが書く文字と、使っている制御 (`\r`・`\n`・上下左右・消去) だけを画面に反映する */
import { charWidth } from '../LineEditor.js';

/** 端末に書く文字の 1 つ (`ESC [ 数 英字` か、普通の文字) */
const PRINTED = new RegExp(`${String.fromCharCode(0x1b)}\\[(\\d*)([A-Z])|([\\s\\S])`, 'gu');

export class Screen {
  rows: string[][] = [[]];
  row = 0;
  column = 0;

  constructor(readonly columns = 80) {}

  write(text: string): void {
    for (const [, count, command, char] of text.matchAll(PRINTED)) {
      if (command) this.control(command, Number(count || 1));
      else this.put(char as string);
    }
  }

  private control(command: string, count: number): void {
    if (command === 'A') this.row = Math.max(0, this.row - count);
    else if (command === 'B') this.row += count;
    else if (command === 'C') this.column += count;
    else if (command === 'J') {
      this.rows.length = this.row + 1;
      this.rows[this.row]!.length = Math.min(this.rows[this.row]!.length, this.column);
    }
  }

  private put(char: string): void {
    if (char === '\n') {
      this.nextRow();
      return;
    }
    if (char === '\r') {
      this.column = 0;
      return;
    }
    const width = charWidth(char);
    if (this.column + width > this.columns) this.nextRow();
    const row = this.rows[this.row]!;
    while (row.length < this.column) row.push(' ');
    row[this.column] = char;
    if (width === 2) row[this.column + 1] = '';
    this.column += width;
  }

  private nextRow(): void {
    this.row++;
    this.column = 0;
    this.rows[this.row] ??= [];
  }

  clear(): void {
    this.rows = [[]];
    this.row = 0;
    this.column = 0;
  }

  get lines(): string[] {
    return this.rows.map((row) => row.join('').trimEnd());
  }
}
