/**
 * content replay の共有プリミティブ。
 *
 * 厳密な検証 (`verification.ts` の `verifyContentReplay` — 不正イベントで fail)、公開の再生 API
 * (`packages/verifier/src/replay.ts` — 不正イベントの位置と理由を返す。#1398)、advisory な分類
 * (`structuralEdit.ts` の内部ペースト検証 — 不正イベントは黙って無視) のどれもが、1 イベントの規則 `replayStepOf` を
 * 通る。適用規則が複数の実装に分かれると「replay は通るのに分類だけずれる」ドリフトが起きる (#140 と同型の問題)。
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

/** イベントを文書に適用できない理由 */
export type ReplayFaultCode =
  | 'template-data-invalid'
  | 'snapshot-data-invalid'
  | 'edit-data-invalid'
  | 'edit-out-of-bounds';

/** 1 イベントの文書への作用。`none` は文書に触れないイベント、`invalid` は触れるはずなのに適用できないイベント */
export type ReplayStep =
  | { kind: 'edit'; edit: ReplayEdit }
  | { kind: 'none' }
  | { kind: 'invalid'; code: ReplayFaultCode };

/**
 * 1 イベントが、いまの文書 `content` にどう作用するか。**適用の規則はここだけに書く**。どの仕様でも同じ規則で、
 * `insertFromInternalPaste` の監査マーカー (rangeOffset==null) は文書に触れない。適用できないイベントの扱い
 * (止める・飛ばす) は呼び出し側が決める。
 */
export function replayStepOf(content: string, event: StoredEvent): ReplayStep {
  const whole = (text: string): ReplayStep => ({
    kind: 'edit',
    edit: { offset: 0, rangeLength: content.length, text },
  });
  if (event.type === 'templateInjection') {
    return isTemplateInjectionData(event.data)
      ? whole(event.data.content)
      : { kind: 'invalid', code: 'template-data-invalid' };
  }

  if (event.type === 'contentSnapshot') {
    return typeof event.data === 'string' ? whole(event.data) : { kind: 'invalid', code: 'snapshot-data-invalid' };
  }

  if (event.type !== 'contentChange' || isInternalPasteAuditEvent(event)) return { kind: 'none' };
  if (typeof event.data !== 'string') return { kind: 'invalid', code: 'edit-data-invalid' };

  const offset = offsetFromRange(content, event);
  const rangeLength = event.rangeLength ?? 0;
  if (offset === null || rangeLength < 0 || offset < 0 || offset + rangeLength > content.length) {
    return { kind: 'invalid', code: 'edit-out-of-bounds' };
  }
  return { kind: 'edit', edit: { offset, rangeLength, text: event.data } };
}

/**
 * 1 イベントを replay 文書へ **best-effort** で当てるときの置き換え (分類用途)。文書に触れないイベントと、適用できない
 * イベント (範囲外・型不正) は null — 厳密な整合性は `verifyContentReplay` が別途 fail させるので、ここでは落とさない。
 */
export function replayEditOf(content: string, event: StoredEvent): ReplayEdit | null {
  const step = replayStepOf(content, event);
  return step.kind === 'edit' ? step.edit : null;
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
