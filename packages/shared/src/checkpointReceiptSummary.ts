/**
 * 署名チェックポイントを受け取った記録 (`checkpointReceived`) から読める時刻の範囲の要約 (#1147、ADR-0068 決定 5)。
 *
 * 検証 Web と verify-cli が同じ値を出すための純関数で、**数えるのも、表示する区間を選ぶのもここだけ** (表示側で数え直さない)。
 * 区間は `checkpointIssueIntervals` のもので、言えるのは「A の発行より後、B の発行より前」だけ。その間に何をしていたかは
 * 分からない。判定・三層保証・exit code のどれにも効かず、`ProcessSummary` と Tier A・S (ADR-0024) の出力にも渡さない。
 *
 * 記録の有無を分ける (ADR-0068 の決定 3): その仕様が記録しない (`not-recorded-by-spec`)・検査を通らなかった
 * (`check-failed`。中身を返さない)・記録が無い (`no-record`)。記録しない仕様の proof に 0 件を返さない。
 */

import { checkpointIssueIntervals, type CheckpointIssueInterval } from './specs/checkpointIntervals.js';
import type { SpecId, SpecVerificationResult } from './specs/types.js';

/** 受領の記録の中身。チェーンと署名チェックポイントの検査を通った proof だけが持つ */
export interface AvailableCheckpointReceipts {
  status: 'available';
  /** 受領の記録の数 (下界に数えないものを含む) */
  count: number;
  /** 対応する署名 cp が proof に無く、下界に数えない受領のイベントの番号。記録の欠けで、不正の証拠ではない */
  missingCheckpointEventIndexes: number[];
  /** 署名 cp が信頼しない環境の鍵のもの (#987) なので、下界に数えない受領のイベントの番号 */
  untrustedEnvironmentEventIndexes: number[];
  /** イベント全体を発行の前後で分けた区間 (記録の順。全件)。下界に数えた受領が無ければ空 */
  intervals: CheckpointIssueInterval[];
}

export type CheckpointReceiptSummary =
  | { status: 'not-recorded-by-spec' }
  | { status: 'check-failed' }
  | { status: 'no-record' }
  | AvailableCheckpointReceipts;

export interface CheckpointReceiptSummaryInput {
  /** `verifyProofBySpec` の結果 */
  verification: SpecVerificationResult;
  /** アプリが「ハッシュチェーン」の結果として出す値 (`projectSpecResult` の `result.chainValid`) */
  chainValid: boolean;
  /** 検証した proof の cp。署名は検査を通ったときだけ読む */
  checkpoints: ReadonlyArray<{
    signature?: { payload: { checkpointIndex: number; eventIndex: number; serverTimestamp: string } };
  }>;
  /** 検証した proof のイベントの数 */
  eventCount: number;
}

/** 仕様が受領を記録するか。仕様を足して書き忘れると tsc が落ちる */
const SPEC_RECORDS_RECEIPTS: Readonly<Record<SpecId, boolean>> = {
  'legacy-typing-proof@1.2.0': false,
  'typing-proof@1': false,
  'typing-proof@2': true,
};

/**
 * 検証の結果と署名 cp から要約を作る (純関数)。検査を実施していない proof (対応していない版・構造の不正・上限で始めなかった
 * 検証) は null: 何を記録する仕様かも、中身が正しいかも言えない。
 */
export function summarizeCheckpointReceipts(input: CheckpointReceiptSummaryInput): CheckpointReceiptSummary | null {
  const { verification, chainValid, checkpoints, eventCount } = input;
  const { support, detail } = verification;
  if (support.status !== 'supported' || support.spec === undefined || verification.notEvaluated) return null;
  if (!SPEC_RECORDS_RECEIPTS[support.spec]) return { status: 'not-recorded-by-spec' };
  // 受領の内訳は、イベントの連結か署名 cp の検査を通らなければ null
  const receipts = detail && 'checkpointReceipts' in detail ? detail.checkpointReceipts : null;
  if (!chainValid || receipts === null) return { status: 'check-failed' };
  if (receipts.count === 0) return { status: 'no-record' };
  const { count, lowerBounds, missingCheckpointEventIndexes, untrustedEnvironmentEventIndexes } = receipts;
  return {
    status: 'available',
    count,
    missingCheckpointEventIndexes,
    untrustedEnvironmentEventIndexes,
    // 下界に数えた受領があれば、署名 cp はどれも検査を通り、信頼する環境の鍵のもの (環境は proof の署名 cp 全体で決まる)
    intervals:
      lowerBounds.length > 0
        ? checkpointIssueIntervals({
            lowerBounds,
            signedCheckpoints: checkpoints.flatMap(({ signature }) => (signature ? [signature.payload] : [])),
            eventCount,
          })
        : [],
  };
}

/** 表示に並べる区間の数の上限。全件は `--result-json` にだけ入れる */
export const DISPLAYED_ISSUE_INTERVALS = 5;

/**
 * 2 つの発行の間の長さ (ms)。発行が片側しか無い区間は長さが決まらないので、どの長さよりも短いとみなす。どちらも無い区間は
 * 時刻について何も言わないので、さらに後にする。
 */
function issueSpanMs({ issuedAfter, issuedBefore }: CheckpointIssueInterval): number {
  if (!issuedAfter && !issuedBefore) return -2;
  if (!issuedAfter || !issuedBefore) return -1;
  return Date.parse(issuedBefore.serverTimestamp) - Date.parse(issuedAfter.serverTimestamp);
}

/**
 * 表示に並べる区間: 2 つの発行の間が長いものから `DISPLAYED_ISSUE_INTERVALS` 件を選び、記録の順に並べる。20 秒ごとに
 * 署名を取る記録では区間が数百になり、短いものを全部並べても読めないため。
 */
export function displayedIssueIntervals(intervals: readonly CheckpointIssueInterval[]): CheckpointIssueInterval[] {
  return [...intervals]
    .sort((a, b) => issueSpanMs(b) - issueSpanMs(a))
    .slice(0, DISPLAYED_ISSUE_INTERVALS)
    .sort((a, b) => a.fromEventIndex - b.fromEventIndex);
}
