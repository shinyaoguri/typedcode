/**
 * FindFieldSource - 検索欄・置換欄 1 つの文字列の出どころを追う (typing-proof@2。#1143、ADR-0069 決定 3)
 *
 * 欄に入った文字列を、欄を空にするまで (または、入れた文字列だけで欄が全部入れ替わるまで) 積み上げて、今の値の
 * 出どころを 1 つの値にする。DOM も Monaco も知らない: 呼び出し側 (`FindReplaceTracker`) が、起きた操作に当たるメソッドを
 * 呼ぶ。
 *
 * - 外から入れた文字列が少しでも残っていれば `pasted` か `mixed` にする。置換ではどちらも外部からの貼り付けと同じに
 *   扱われる (shared の `isExternalReplacement`) ので、外部が混ざらない打鍵とセッションの中の文字列の組は `mixed` に
 *   せず `internal` にする
 * - 追った操作で説明できない値は `unknown`。ただし、前にこの欄にあった値が戻ってきただけ (履歴・取り消し) なら、
 *   そのときの出どころに戻す。戻さないと、外から貼った文字列を履歴から呼び直すだけで `unknown` にできる
 */

import type { typingProofV2 } from '@typedcode/shared';

export type TextSource = typingProofV2.TextSourceV2;

/** 1 回の操作が入れた文字列の出どころ (`mixed` は積み上げた結果にだけ現れる) */
export type FieldInputOrigin = Exclude<TextSource, 'mixed'>;

/** 出どころを覚えておく値の数。Monaco の履歴は欄ごとに 100 件まで */
const MAX_REMEMBERED_VALUES = 1000;

export class FindFieldSource {
  private value = '';
  private origins: ReadonlySet<FieldInputOrigin> = new Set();
  /** この欄にあった値と、そのときの出どころ (履歴・取り消しで戻った値のため) */
  private readonly remembered = new Map<string, ReadonlySet<FieldInputOrigin>>();

  /** 追っている値。欄の実際の値と違えば、追っていない操作が欄を書き換えている */
  get current(): string {
    return this.value;
  }

  /**
   * 利用者が文字列を入れて、欄が `value` になった。
   * @param inserted - 入れた文字列。分かれば渡す (欄が全部入れ替わったことが分かる)
   */
  insert(value: string, origin: FieldInputOrigin, inserted: string | null): void {
    const replacedAll = inserted !== null && inserted === value;
    this.settle(value, replacedAll ? new Set([origin]) : new Set([...this.origins, origin]));
  }

  /** 利用者が文字列を消して、欄が `value` になった */
  remove(value: string): void {
    this.settle(value, this.origins);
  }

  /** コードの選択 (かカーソルの下の語) が、自動で欄の全体に入った */
  seed(value: string): void {
    this.settle(value, new Set(['internal']));
  }

  /** 説明できる操作が無いまま、欄が `value` になった (履歴・取り消し・プログラムからの書き換え) */
  restore(value: string): void {
    this.settle(value, this.remembered.get(value) ?? new Set([...this.origins, 'unknown']));
  }

  /** 今の値の出どころ。空の文字列は、外から入れたものではないので `typed` */
  get source(): TextSource {
    const { origins } = this;
    if (origins.has('pasted')) return origins.size === 1 ? 'pasted' : 'mixed';
    if (origins.has('unknown')) return 'unknown';
    return origins.has('internal') ? 'internal' : 'typed';
  }

  private settle(value: string, origins: ReadonlySet<FieldInputOrigin>): void {
    this.value = value;
    this.origins = value === '' ? new Set() : origins;
    if (value === '') return;
    this.remembered.delete(value);
    this.remembered.set(value, origins);
    if (this.remembered.size <= MAX_REMEMBERED_VALUES) return;
    const oldest = this.remembered.keys().next().value;
    if (oldest !== undefined) this.remembered.delete(oldest);
  }
}
