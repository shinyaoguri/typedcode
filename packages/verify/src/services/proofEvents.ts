import { verifyEventArrayStructure, type StoredEvent } from '@typedcode/shared';
import type { ProofFile } from '../types.js';

/**
 * 表示・統計・チャートが読んでよい events を返す (#995)。イベントの配列として読めない形なら空。
 *
 * 対応していない版の proof も結果画面を開く (理由を出すため) ので、events が配列であることや要素が object であることを
 * 仮定できない。形だけを見て、内容の正しさは見ない (判定は shared の検証器が行う)。
 */
export function readableEvents(proof: ProofFile | null | undefined): StoredEvent[] {
  const events: unknown = proof?.proof?.events;
  return verifyEventArrayStructure(events).valid ? (events as StoredEvent[]) : [];
}
