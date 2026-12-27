/**
 * 本文の 1 文字ごとに「どのイベントで入り、どのイベントで消えたか」を持つ。
 *
 * 編集の前後の構造を対応づけるのに使う。木の形を比べて推測する代わりに、`if` や関数名の文字そのものが残っているかで
 * 同じ構造かを決められる (本文の外側で起きた編集では、文字の番号は変わらない)。
 */

export interface TextEdit {
  offset: number;
  deletedLength: number;
  insertedText: string;
}

/** `splice` に展開して渡せる長さ (これを超える挿入は、引数の数の上限に掛からないよう連結で作る) */
const SPREAD_LIMIT = 1000;

export class CharacterLog {
  /** いまの本文の、文字 (UTF-16 のコード単位) ごとの番号 */
  #ids: number[] = [];
  /** 番号 → その文字が入ったイベント */
  readonly #insertedAt: number[] = [];
  /** 番号 → その文字が消えたイベント。残っていれば -1 */
  readonly #deletedAt: number[] = [];

  /**
   * 編集を 1 件反映する。`before` は編集の前の本文。
   *
   * 消した範囲と入れた文字列の両端で同じ文字は、変わっていないものとして番号を引き継ぐ。snapshot や「すべて置換」が、
   * 同じ文字ごと範囲を置き換えるため (引き継がないと、100 イベントごとに全部の構造が書き直されたことになる)
   */
  apply(edit: TextEdit, before: string, eventIndex: number): void {
    const { insertedText } = edit;
    let start = edit.offset;
    let end = edit.offset + edit.deletedLength;
    let from = 0;
    let to = insertedText.length;
    while (start < end && from < to && before[start] === insertedText[from]) {
      start++;
      from++;
    }
    while (start < end && from < to && before[end - 1] === insertedText[to - 1]) {
      end--;
      to--;
    }

    for (let i = start; i < end; i++) this.#deletedAt[this.#ids[i]!] = eventIndex;
    const added: number[] = [];
    for (let i = from; i < to; i++) {
      added.push(this.#insertedAt.length);
      this.#insertedAt.push(eventIndex);
      this.#deletedAt.push(-1);
    }
    if (added.length <= SPREAD_LIMIT) this.#ids.splice(start, end - start, ...added);
    else this.#ids = this.#ids.slice(0, start).concat(added, this.#ids.slice(end));
  }

  idAt(offset: number): number {
    return this.#ids[offset]!;
  }

  idsIn(start: number, end: number): number[] {
    return this.#ids.slice(start, end);
  }

  insertedAt(id: number): number {
    return this.#insertedAt[id]!;
  }

  /** その文字が消えたイベント。残っていれば null */
  deletedAt(id: number): number | null {
    const at = this.#deletedAt[id]!;
    return at === -1 ? null : at;
  }
}
