/**
 * 貼り付けの監査イベントと、それが入れた挿入の対応づけ。
 *
 * editor は貼り付けを 2 件で残す。貼ったことの記録 (内部は範囲の無い `insertFromInternalPaste`、外部は `externalInput`) と、
 * 続く実際の挿入である。挿入の側は打鍵や補完と同じ `inputType` で残るので、どの貼り付けのものかは順序と文字列で決める。
 *
 * 内部貼り付けの記録は editor の申告で、手製の証明は好きに書ける。ここで分かるのは「そう記録されている」ことまでで、出所の
 * 裏付けは `SessionProvenanceLedger` の判定 (`sessionDerived`) だけが与える。
 */

import type { StoredEvent } from '../types.js';
import { isInternalPasteAuditEvent } from './replay.js';
import { hashedEditOf, insertedCharCount } from './structuralEdit.js';

/** 貼り付け・ドロップの監査イベントから読むもの */
export interface PasteRecord {
  /** 貼った文字列 (改行は LF に揃えてある) */
  text: string;
  internal: boolean;
}

/**
 * 貼り付け・ドロップの監査イベントなら、その記録。外部入力は `externalInput`、内部ペーストは範囲 (`rangeOffset`)
 * の無い contentChange で残り、どちらも文書は変えない (`replay.ts`)。文書に入らないので挿入量にも数えない。
 */
export function pasteRecordOf(event: StoredEvent): PasteRecord | null {
  const internal = isInternalPasteAuditEvent(event);
  if (!internal && event.type !== 'externalInput') return null;
  return { text: normalizeEol(typeof event.data === 'string' ? event.data : ''), internal };
}

/** 監査イベントはクリップボードの改行、実際の挿入は文書の改行で残るので、比べる前に LF に揃える。 */
export function normalizeEol(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/**
 * 内部貼り付けの記録に対応する挿入の出所。`verified` = 貼った文字列が、貼る直前のこの証明の本文か、検証済みのコピーにあった。
 * `unverified` = 内部という記録はあるが、この証明だけでは確かめられない (別のタブの文字列か、偽の申告か)
 */
export type InternalPasteOrigin = 'verified' | 'unverified';

/**
 * 内部貼り付けの記録を、続く挿入に 1 対 1 で対応づける。
 *
 * 対応するのは、記録の次の挿入が同じ文字列のときだけ。違う挿入が先に来たら記録を捨てるので、記録が 1 つあっても、後の
 * 無関係な一括挿入は内部の貼り付けにならない。複数カーソルの 2 件目からは、1 件目が入れた文字列が本文にあり、出所の判定が
 * 要らないので対応づけない。
 */
export class InternalPasteTracker {
  private pending: PasteRecord | null = null;

  /**
   * イベントを 1 つ進める (記録順に全イベントを通すこと)。`sessionDerived` は `SessionProvenanceLedger.checkAndApply` が
   * 当該イベントに返した値。内部貼り付けの記録に対応しないイベントは null。
   */
  advance(event: StoredEvent, sessionDerived: boolean): InternalPasteOrigin | null {
    const record = pasteRecordOf(event);
    if (record) {
      this.pending = record;
      return null;
    }
    if (event.type !== 'contentChange' || insertedCharCount(event) === 0) return null;
    const { pending } = this;
    this.pending = null;
    if (!pending?.internal || hasOtherCause(event)) return null;
    if (normalizeEol(event.data as string) !== pending.text) return null;
    return sessionDerived ? 'verified' : 'unverified';
  }
}

/** 外部からの貼り付け・ドロップか、貼り付けではない原因 (typing-proof@2) として残った挿入か。原因が `unknown` か、無い版では分からないので false */
function hasOtherCause(event: StoredEvent): boolean {
  if (event.inputType === 'insertFromPaste' || event.inputType === 'insertFromDrop') return true;
  const kind = hashedEditOf(event)?.kind ?? 'unknown';
  return kind !== 'paste' && kind !== 'unknown';
}
