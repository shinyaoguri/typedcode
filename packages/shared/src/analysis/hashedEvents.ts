/**
 * 分析層が読むイベントを、ハッシュ対象のフィールドだけに絞る射影 (#328、shared の不変条件 12)。
 *
 * `runAnalysis` (分析器と `coverage`) と、区間ごとの集計 `summarizeCoverageIntervals` (#1019) が同じこれを通す。
 */

import type { StoredEvent } from '../types/proof.js';
import { hashedEditOf } from '../typingProof/structuralEdit.js';
import { pickHashedEventFields } from '../verification.js';

/**
 * イベントを「ハッシュ対象フィールドだけ」に射影する (#328)。
 *
 * `description` / `insertLength` / `selectedText` などはハッシュに入らず、proof.json を書き換えても
 * チェーン検証が通ってしまう。分析器がそれを読むと、検証済みでも攻撃者が結果を左右できるので、
 * 入口で落として **分析器が署名対象の事実だけを見る** ことを構造で保証する。非ハッシュ対象の
 * フィールドは `null` にし (型は `StoredEvent` のまま)、`hash` はチェーン検証の出力としてそのまま残す。
 * `edit` は、hash の対象に入っている仕様 (typing-proof@2) のイベントのときだけ残す (`hashedEditOf`。#1143)。
 * 元のイベントは変更しない。
 */
export function projectHashedEvents(events: readonly StoredEvent[]): StoredEvent[] {
  return events.map((event) => {
    const edit = hashedEditOf(event);
    return {
      ...pickHashedEventFields(event),
      ...(edit && { edit }),
      posw: event.posw,
      hash: event.hash,
      description: null,
      isMultiLine: null,
      deletedLength: null,
      insertedText: null,
      insertLength: null,
      deleteDirection: null,
      selectedText: null,
    };
  });
}
