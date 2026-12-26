/**
 * typing-proof@2 で増えた記録 (編集の原因・検索と置換・撮影の失敗・実行環境の確認) と、答案の文字の由来の要約
 * (#1145・#1146、ADR-0069)。
 *
 * 検証 Web と verify-cli が同じ値を出すための純関数で、**集計するのはここだけ** (表示側で数え直さない)。値を並べるだけで、
 * 判定も評価もしない (`valid`・受理ポリシー・分析のどれにも効かない)。
 *
 * - 文字の由来は記録そのものではなく、編集の原因と内容の再生から数える (`characterOrigins.ts`)
 * - **記録の有無を 4 つに分ける** (ADR-0068 の決定 3): その仕様が記録しない (`not-recorded-by-spec`)・チェーンの検査を
 *   通らなかった (`chain-check-failed`。中身を返さない)・記録が無い (空の配列・null)・決められなかった (値が `unknown`)。
 *   記録しない仕様の proof に 0 件を返さない
 * - **検索語と置換の文字列 (利用者が入れた値) を含む**。`ProcessSummary` に足さず、Tier A・S (ADR-0024) の出力にも渡さない
 *   (`buildAnalysisBundle` は `ProcessSummary` を丸ごと束ねる)
 */

import { countCharacterOrigins, type CharacterOriginCounts } from './characterOrigins.js';
import type { SpecId, SpecVerificationResult } from './specs/types.js';
import {
  EDIT_KINDS_V2,
  SCREENSHOT_FAILURE_REASONS_V2,
  TEXT_SOURCES_V2,
  type EditKindV2,
  type ProbeStatusV2,
  type ProbeTriggerV2,
  type ScreenshotFailureReasonV2,
  type TextSourceV2,
} from './specs/typingProofV2/constants.js';
import type {
  EnvironmentProbeDataV2,
  RecordedTextV2,
  ReplacePerformedDataV2,
  ScreenshotFailedDataV2,
  SearchPerformedDataV2,
} from './specs/typingProofV2/events.js';
import type { StoredEvent } from './types/proof.js';
import { isInternalPasteAuditEvent } from './typingProof/replay.js';
import { summarizeTypingAssist, type RecordedTypingAssist } from './typingAssist.js';
import { hashedEditOf, insertedCharCount } from './typingProof/structuralEdit.js';

/** 編集の件数と、入れた文字数 (`ProcessSummary.insertedChars` と同じ数え方。UTF-16 のコード単位) */
export interface RecordedEditCount {
  edits: number;
  insertedChars: number;
}

/** 検索語・置換の文字列。`truncated` なら `text` は先頭だけで、`length` が元の長さ */
export interface RecordedText {
  text: string;
  length: number;
  truncated: boolean;
}

export interface RecordedSearch {
  action: 'search';
  eventIndex: number;
  query: RecordedText;
  querySource: TextSourceV2;
  regex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
}

export interface RecordedReplacement extends Omit<RecordedSearch, 'action'> {
  action: 'replace';
  replacement: RecordedText;
  replacementSource: TextSourceV2;
  preserveCase: boolean;
  /** 一致の数。数えられなかったなら null */
  matchCount: number | null;
}

/** 実行環境を最後に確かめた記録 */
export interface RecordedEnvironmentProbe {
  eventIndex: number;
  /** 最初のイベントからの経過 (`ProcessSummary.durationMs` と同じ起点) */
  elapsedMs: number;
  trigger: ProbeTriggerV2;
  status: ProbeStatusV2;
}

/** 記録の中身。チェーンの検査を通った proof だけが持つ */
export interface AvailableRecordedOperations {
  status: 'available';
  /** 答案に入れた文字の累計と残った文字を、由来ごとに分けたもの。数えられなければ null (0 文字ではない) */
  characterOrigins: CharacterOriginCounts | null;
  /** 編集の原因ごと (1 件以上のものだけ。`EDIT_KINDS_V2` の順)。合計は `ProcessSummary` の編集の件数・挿入文字数と同じ */
  editCauses: Array<RecordedEditCount & { kind: EditKindV2 }>;
  /** 検索・置換の窓の置換で入れた文字を、置換の文字列の出どころごとに分けたもの (1 件以上のものだけ) */
  replacementSources: Array<RecordedEditCount & { source: TextSourceV2 }>;
  /** 検索と置換 (記録の順) */
  findReplace: Array<RecordedSearch | RecordedReplacement>;
  /**
   * 何を何に置き換えたかの記録が無い置換。検証器の突き合わせ (`ReplacementRecordsDetail.unrecorded`) をそのまま写す。
   * 記録の欠けで、不正の証拠ではない。`eventIndexes` はその置換による編集
   */
  unrecordedReplacements: Array<{ eventIndexes: number[] }>;
  /** 撮影の失敗 (理由は 1 件以上のものだけ) */
  screenshotFailures: { count: number; reasons: Array<{ reason: ScreenshotFailureReasonV2; count: number }> };
  /** 記録が無ければ null */
  lastEnvironmentProbe: RecordedEnvironmentProbe | null;
  /** 入力の補助の宣言のまとめ (#1315)。実行環境を確かめた記録が無ければ null */
  typingAssist: RecordedTypingAssist | null;
}

export type RecordedOperations =
  | { status: 'not-recorded-by-spec' }
  | { status: 'chain-check-failed' }
  | AvailableRecordedOperations;

export interface RecordedOperationsInput {
  /** `verifyProofBySpec` の結果 */
  verification: SpecVerificationResult;
  /** アプリが「ハッシュチェーン」の結果として出す値 (`projectSpecResult` の `result.chainValid`) */
  chainValid: boolean;
  /** 検証した proof のイベント */
  events: readonly StoredEvent[];
  /** 検証した proof の答案 (`proof.content`) */
  content: string;
}

/** 仕様がこれらを記録するか。仕様を足して書き忘れると tsc が落ちる */
const SPEC_RECORDS_OPERATIONS: Readonly<Record<SpecId, boolean>> = {
  'legacy-typing-proof@1.2.0': false,
  'typing-proof@2': true,
};

const recordedText = ({ text, length }: RecordedTextV2): RecordedText => ({
  text,
  length,
  truncated: length > text.length,
});

function recordedSearch(eventIndex: number, data: SearchPerformedDataV2): Omit<RecordedSearch, 'action'> {
  const { query, querySource, regex, matchCase, wholeWord } = data;
  return { eventIndex, query: recordedText(query), querySource, regex, matchCase, wholeWord };
}

function addEdit<K>(counts: Map<K, RecordedEditCount>, key: K, insertedChars: number): void {
  const count = counts.get(key) ?? { edits: 0, insertedChars: 0 };
  count.edits++;
  count.insertedChars += insertedChars;
  counts.set(key, count);
}

/**
 * イベントの列を数える。`events` はチェーンの検査を通ったもの: `edit` と `data` の形は event の hash の入口で確かめてある
 * (system-spec §4.12) ので、ここでは確かめ直さない
 */
function collectRecords(
  events: readonly StoredEvent[]
): Omit<AvailableRecordedOperations, 'status' | 'characterOrigins' | 'unrecordedReplacements'> {
  const byKind = new Map<EditKindV2, RecordedEditCount>();
  const bySource = new Map<TextSourceV2, RecordedEditCount>();
  const findReplace: AvailableRecordedOperations['findReplace'] = [];
  const failures = new Map<ScreenshotFailureReasonV2, number>();
  let lastEnvironmentProbe: RecordedEnvironmentProbe | null = null;

  for (const [eventIndex, event] of events.entries()) {
    const data: unknown = event.data;
    switch (event.type) {
      case 'contentChange': {
        // 内部の貼り付けの監査イベントは文書を変えない (実際の挿入は別の contentChange)。`summarizeProcess` と同じく数えない
        if (isInternalPasteAuditEvent(event)) break;
        const edit = hashedEditOf(event);
        if (!edit) break;
        const insertedChars = insertedCharCount(event);
        addEdit(byKind, edit.kind, insertedChars);
        if (edit.replacementSource !== null) addEdit(bySource, edit.replacementSource, insertedChars);
        break;
      }
      case 'searchPerformed':
        findReplace.push({ action: 'search', ...recordedSearch(eventIndex, data as SearchPerformedDataV2) });
        break;
      case 'replacePerformed': {
        const replace = data as ReplacePerformedDataV2;
        findReplace.push({
          action: 'replace',
          ...recordedSearch(eventIndex, replace),
          replacement: recordedText(replace.replacement),
          replacementSource: replace.replacementSource,
          preserveCase: replace.preserveCase,
          matchCount: replace.matchCount,
        });
        break;
      }
      case 'screenshotFailed': {
        const { reason } = data as ScreenshotFailedDataV2;
        failures.set(reason, (failures.get(reason) ?? 0) + 1);
        break;
      }
      case 'environmentProbe': {
        const { trigger, status } = data as EnvironmentProbeDataV2;
        lastEnvironmentProbe = { eventIndex, elapsedMs: event.timestamp - events[0]!.timestamp, trigger, status };
        break;
      }
      default:
        break;
    }
  }

  return {
    editCauses: EDIT_KINDS_V2.flatMap((kind) => {
      const count = byKind.get(kind);
      return count ? [{ kind, ...count }] : [];
    }),
    replacementSources: TEXT_SOURCES_V2.flatMap((source) => {
      const count = bySource.get(source);
      return count ? [{ source, ...count }] : [];
    }),
    findReplace,
    screenshotFailures: {
      count: [...failures.values()].reduce((sum, count) => sum + count, 0),
      reasons: SCREENSHOT_FAILURE_REASONS_V2.flatMap((reason) => {
        const count = failures.get(reason);
        return count ? [{ reason, count }] : [];
      }),
    },
    lastEnvironmentProbe,
    typingAssist: summarizeTypingAssist(events),
  };
}

/**
 * 検証の結果とイベントの列から要約を作る (純関数)。検査を実施していない proof (対応していない版・構造の不正・上限で
 * 始めなかった検証) は null: 何を記録する仕様かも、中身が正しいかも言えない。
 */
export function summarizeRecordedOperations(input: RecordedOperationsInput): RecordedOperations | null {
  const { verification, chainValid, events, content } = input;
  const { support, detail } = verification;
  if (support.status !== 'supported' || support.spec === undefined || verification.notEvaluated) return null;
  if (!SPEC_RECORDS_OPERATIONS[support.spec]) return { status: 'not-recorded-by-spec' };
  // 突き合わせの内訳 (`replacements`) は、イベントの連結を確かめられなければ null
  const replacements = detail && 'replacements' in detail ? detail.replacements : null;
  if (!chainValid || replacements === null) return { status: 'chain-check-failed' };
  return {
    status: 'available',
    characterOrigins: countCharacterOrigins(events, content),
    ...collectRecords(events),
    unrecordedReplacements: replacements.unrecorded.map(({ eventIndexes }) => ({ eventIndexes })),
  };
}
