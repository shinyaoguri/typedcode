import type { StoredEvent } from '@typedcode/shared';
import { readableEvents as verifierReadableEvents } from '@typedcode/verifier/legacy-view';
import type { ProofFile } from '../types.js';

/**
 * 表示・統計・チャートが読んでよい events を返す (#995)。イベントの配列として読めない形なら空。
 *
 * 対応していない版の proof も結果画面を開く (理由を出すため) ので、events が配列であることや要素が object であることを
 * 仮定できない。形だけを見て、内容の正しさは見ない (判定は shared の検証器が行う)。選び方は検証と同じ
 * `@typedcode/verifier/legacy-view` の `readableEvents` に委ねる (検証の結果と表示が別の events を読まない。#1123)。
 */
export function readableEvents(proof: ProofFile | null | undefined): StoredEvent[] {
  return verifierReadableEvents(proof);
}

/**
 * 表示が読んでよい本文を返す (#1312)。文字列でなければ空 (本文の欄を欠く proof も結果画面を開く)。上と同じく、形だけを見る。
 */
export function readableContent(proof: ProofFile | null | undefined): string {
  const content: unknown = proof?.content;
  return typeof content === 'string' ? content : '';
}
