/**
 * プロセス要約 (Phase 8 W3 / ADR-0009 の周辺成果物)
 *
 * イベント列から「制作過程の見どころ」を決定的に抽出する。採点者が提出物 1 件を
 * 30 秒で掴むための要約であり、学生セルフビュー (提出前の振り返り) でも再利用する。
 *
 * 設計上の位置づけ:
 * - **中立な記述**であって疑いの指標ではない (疑いは分析層 = AnalysisSignal の責務)。
 *   pause や書き直しは著述の自然な痕跡として「教育的に見るべき場所」を指す。
 * - 純関数・決定的 (同じイベント列 → 同じ要約)。proof には焼かない (後付け再計算可能)。
 * - 実行結果 (成功/失敗) は ADR-0021 の result イベントから導出する。それ以前の proof は
 *   `hasRunResults=false` (結果不明であって 0 回ではない)。
 */

import { createProcessCollectors, type ProcessCollector, ProcessStepReader } from './processSummary/collectors.js';
import type { InputOrigin, ProcessKeyMoment } from './processSummary/types.js';
import type { StoredEvent } from './types/proof.js';

export {
  PROCESS_FOCUS_BURST_MIN_CHARS,
  PROCESS_FOCUS_BURST_WINDOW_MS,
  PROCESS_MAX_EXTERNAL_INPUT_MOMENTS,
  PROCESS_PAUSE_THRESHOLD_MS,
} from './processSummary/types.js';
export type { InputOrigin, ProcessKeyMoment, ProcessMomentKind } from './processSummary/types.js';

export interface ProcessSummary {
  totalEvents: number;
  /** 最初と最後のイベントの timestamp 差 (ms)。イベント 0/1 件なら 0。 */
  durationMs: number;
  contentChangeCount: number;
  insertedChars: number;
  deletedChars: number;
  /** 削除文字数 / 挿入文字数。挿入 0 なら null。試行錯誤の粗い指標 (中立)。 */
  deletionRatio: number | null;
  executionCount: number;
  /**
   * 実行結果 (ADR-0021) が記録されているか。false なら旧ビルドの proof で
   * runSuccessCount / runFailureCount は常に 0 (結果不明であって 0 回ではない)。
   */
  hasRunResults: boolean;
  runSuccessCount: number;
  /** failure (非 0 exit) + error (実行基盤例外) + timeout (時間切れ, #290)。aborted と未知の値は数えない。 */
  runFailureCount: number;
  /** PROCESS_PAUSE_THRESHOLD_MS を超えた編集停止の回数。 */
  pauseCount: number;
  longestPauseMs: number | null;
  focusLossCount: number;
  /** 外部入力の件数。出所を確認できない内部貼り付け (下) も含む */
  externalInputCount: number;
  /** `externalInputCount` のうち、内部貼り付けの記録はあるが、この証明だけでは出所を確認できない挿入の件数 */
  unverifiedInternalPasteCount: number;
  /** 内部貼り付けのうち、貼った文字列がこの証明の中 (貼る直前の本文か、検証済みのコピー) にあった回数 */
  verifiedInternalPasteCount: number;
  inputOrigin: InputOrigin;
  /** 提出前セルフレビューの振り返りノート (ADR-0022)。チェーン由来で改ざん耐性あり。 */
  reflectionNotes: string[];
  moments: ProcessKeyMoment[];
}

/**
 * イベント列からプロセス要約を抽出する (純関数・決定的)。
 *
 * 全イベントを記録順に 1 回だけ流す。何をどう数えるかは集計ごとの部品 (`processSummary/collectors.ts`) が持つ。
 */
export function summarizeProcess(events: readonly StoredEvent[]): ProcessSummary {
  const reader = new ProcessStepReader();
  const collectors = createProcessCollectors();
  const all: readonly ProcessCollector[] = Object.values(collectors);

  for (let i = 0; i < events.length; i++) {
    const step = reader.read(events[i]!, i);
    for (const collector of all) collector.add(step);
  }

  const edits = collectors.edits.result();
  const runs = collectors.runs.result();
  const pauses = collectors.pauses.result();
  const focus = collectors.focus.result();
  const external = collectors.external.result();

  // 同じイベントの見どころは、ここに並べた順に出る (sort は安定)
  const moments = [
    runs.firstRun,
    runs.firstFailedRun,
    runs.firstSuccessAfterFailure,
    pauses.longestPause,
    collectors.deletionRuns.result(),
    edits.largestInsertion,
    focus.largestBurst,
    ...external.moments,
  ].filter((moment): moment is ProcessKeyMoment => moment !== null);
  moments.sort((a, b) => a.fromEventIndex - b.fromEventIndex);

  return {
    totalEvents: events.length,
    durationMs: events.length >= 2 ? events[events.length - 1]!.timestamp - events[0]!.timestamp : 0,
    contentChangeCount: edits.contentChangeCount,
    insertedChars: edits.insertedChars,
    deletedChars: edits.deletedChars,
    deletionRatio: edits.insertedChars > 0 ? edits.deletedChars / edits.insertedChars : null,
    executionCount: runs.executionCount,
    hasRunResults: runs.hasRunResults,
    runSuccessCount: runs.runSuccessCount,
    runFailureCount: runs.runFailureCount,
    pauseCount: pauses.pauseCount,
    longestPauseMs: pauses.longestPause?.value ?? null,
    focusLossCount: focus.focusLossCount,
    externalInputCount: external.externalInputCount,
    unverifiedInternalPasteCount: external.unverifiedInternalPasteCount,
    verifiedInternalPasteCount: external.verifiedInternalPasteCount,
    inputOrigin: external.inputOrigin,
    reflectionNotes: collectors.reflectionNotes.result(),
    moments,
  };
}

/**
 * 表示に使う入力の出どころ (検証 Web と verify-cli が同じ区分を出す)。Pure Typing かどうかは検証の結果が決め、要約は崩した
 * 理由を分けるだけ。要約が無ければ、理由を内部貼り付けに寄せずに `external` とする。
 */
export function inputOriginOf(
  isPureTyping: boolean,
  summary: Pick<ProcessSummary, 'inputOrigin'> | undefined
): InputOrigin {
  if (isPureTyping) return 'pure-typing';
  return summary && summary.inputOrigin !== 'pure-typing' ? summary.inputOrigin : 'external';
}
