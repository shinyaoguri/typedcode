/**
 * content replay の共有プリミティブ。
 *
 * 厳密な検証 (`verification.ts` の `verifyContentReplay` — 不正イベントで fail) と、
 * advisory な分類 (`structuralEdit.ts` の内部ペースト検証 — 不正イベントは黙って無視) の
 * 両方が同じ適用規則を使うためにここへ置く。適用規則が 2 実装に分かれると
 * 「replay は通るのに分類だけずれる」ドリフトが起きる (#140 と同型の問題)。
 */

import type { StoredEvent } from '../types.js';

export function isTemplateInjectionData(data: unknown): data is { content: string } {
  return (
    typeof data === 'object' &&
    data !== null &&
    'content' in data &&
    typeof (data as { content: unknown }).content === 'string'
  );
}

/**
 * contentSnapshot が replay 文書と乖離しているか (#175)。
 *
 * editor の正規 snapshot (100 イベント毎、`ProofStatusDisplay.checkSnapshot`) は取得時の
 * エディタ内容そのものなので、忠実な replay とは常に完全一致する (= replay 上 no-op)。
 * 乖離する snapshot は replay 文書を挿入イベント無しで丸ごと差し替えられる唯一の口であり、
 * 手製 proof が AI 解答全体を 1 イベントで持ち込む laundering に使える。
 * 判定は advisory のみ (isPureTyping / 分析シグナル / processSummary)。`valid` には影響させない。
 */
export function isDivergentContentSnapshot(event: StoredEvent, replayContentBeforeApply: string): boolean {
  return event.type === 'contentSnapshot' && typeof event.data === 'string' && event.data !== replayContentBeforeApply;
}

/**
 * 内部ペーストの監査イベントか: `insertFromInternalPaste` で範囲 (`rangeOffset`) を持たない contentChange。
 *
 * editor は内部ペーストを 2 件で残す。この監査イベント (`data` は貼った文字列、`rangeLength` は**貼った文字数**) と、
 * Monaco の変更から作る実際の挿入 (`rangeOffset` 付き) である。監査イベントは文書を変えないので、replay は読み飛ばし、
 * 編集量を数える側 (`processSummary.ts`・`analysis/coverage.ts`) も挿入・削除に数えない (#991)。見分け方はここ 1 か所に置く。
 */
export function isInternalPasteAuditEvent(event: StoredEvent): boolean {
  return event.type === 'contentChange' && event.inputType === 'insertFromInternalPaste' && event.rangeOffset == null;
}

/** Monaco の range (1-origin 行/列) を文書内 offset へ変換する。範囲外なら null。 */
export function offsetFromRange(content: string, event: StoredEvent): number | null {
  if (typeof event.rangeOffset === 'number') {
    return event.rangeOffset;
  }

  const range = event.range;
  if (!range) return null;

  const lines = content.split('\n');
  const lineIndex = range.startLineNumber - 1;
  if (lineIndex < 0 || lineIndex >= lines.length) return null;

  const columnIndex = range.startColumn - 1;
  const line = lines[lineIndex] ?? '';
  if (columnIndex < 0 || columnIndex > line.length) return null;

  let offset = columnIndex;
  for (let i = 0; i < lineIndex; i++) {
    offset += (lines[i]?.length ?? 0) + 1;
  }
  return offset;
}

/** 1 イベントが replay 文書のどこを何に置き換えるか (`offset` から `rangeLength` 文字を `text` に) */
export interface ReplayEdit {
  offset: number;
  rangeLength: number;
  text: string;
}

/**
 * 1 イベントを replay 文書へ **best-effort** で当てるときの置き換え (分類用途)。文書に触れないイベントと、適用できない
 * イベント (範囲外・型不正) は null — 厳密な整合性は `verifyContentReplay` が別途 fail させるので、ここでは落とさない。
 * `insertFromInternalPaste` の監査マーカー (rangeOffset==null) も文書に触れない。
 */
export function replayEditOf(content: string, event: StoredEvent): ReplayEdit | null {
  const whole = (text: string): ReplayEdit => ({ offset: 0, rangeLength: content.length, text });
  if (event.type === 'templateInjection') {
    return isTemplateInjectionData(event.data) ? whole(event.data.content) : null;
  }

  if (event.type === 'contentSnapshot') {
    return typeof event.data === 'string' ? whole(event.data) : null;
  }

  if (event.type !== 'contentChange' || isInternalPasteAuditEvent(event) || typeof event.data !== 'string') return null;

  const offset = offsetFromRange(content, event);
  const rangeLength = event.rangeLength ?? 0;
  if (offset === null || rangeLength < 0 || offset < 0 || offset + rangeLength > content.length) return null;

  return { offset, rangeLength, text: event.data };
}

/** 文字列の `offset` から `rangeLength` 文字を `text` に置き換える */
export function spliceText(content: string, { offset, rangeLength, text }: ReplayEdit): string {
  return content.slice(0, offset) + text + content.slice(offset + rangeLength);
}

/** 1 イベントを replay 文書へ適用する。文書を変えないイベントでは元の content を返す (`replayEditOf`) */
export function applyReplayEventTolerant(content: string, event: StoredEvent): string {
  const edit = replayEditOf(content, event);
  return edit ? spliceText(content, edit) : content;
}
