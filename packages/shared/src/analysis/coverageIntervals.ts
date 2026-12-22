/**
 * 分析の材料の量 (`coverage.ts`。#721) を、検証を通った署名チェックポイントで区切った区間ごとに出す (#1019)。
 *
 * 総量だけでは、長い答案のどこを見ればよいかが分からない。同じ集計を区間に分け、対応の取れない挿入がある区間を
 * 「再生して見る場所の候補」として選べるようにする。**判定でも所見でもない**: 閾値を置かず、整合性・受理・三層保証・
 * `reviewPriority`・exit code のどれにも効かない。対応の取れない挿入には、マウスでの補完の確定・検索での置換・音声入力・
 * 支援技術が入り、不正を意味しない。候補が無いことも、問題が無いことを意味しない。
 *
 * 検証 Web と verify-cli が同じ値を出すための純関数で、**区切るのも、候補を選んで並べるのもここだけ** (表示側で数え直さない)。
 * サーバの時刻を含むので `AnalysisReport` には足さず、Tier A・S (ADR-0024) の出力に入れない (`checkpointReceiptSummary.ts` と同じ)。
 */

import type { SpecVerificationResult } from '../specs/types.js';
import type { StoredEvent } from '../types/proof.js';
import { coverageOf, tallyEvents } from './coverage.js';
import { projectHashedEvents } from './hashedEvents.js';
import type { AnalysisCoverage } from './types.js';

/** 区間の区切りになった署名チェックポイント */
export interface CoverageIntervalCheckpoint {
  checkpointIndex: number;
  /** サーバが署名した時刻 (ISO)。指しているイベントを記録した時刻ではない */
  serverTimestamp: string;
}

/** `fromEventIndex` から `toEventIndex` まで (両端を含む) の、分析の材料の量 */
export interface CoverageInterval extends AnalysisCoverage {
  fromEventIndex: number;
  toEventIndex: number;
  /**
   * この区間の直前のイベントを指す署名 cp。最初の区間は null。署名は後から届くので、**区間のイベントがこの時刻より後に
   * 記録されたとは限らない** (前後を言えるのは受領の記録だけ。`checkpointIntervals.ts`)
   */
  startCheckpoint: CoverageIntervalCheckpoint | null;
  /** この区間の最後のイベントを指す署名 cp。区間のイベントは、この時刻より前に記録された。署名の無い末尾は null */
  endCheckpoint: CoverageIntervalCheckpoint | null;
  /**
   * 端末の時計での長さ (ms)。直前の区間の最後のイベントから数えるので、間の休止も入り、全区間の和が記録の長さになる。
   * イベントの時刻が数でなければ null
   */
  deviceDurationMs: number | null;
  /** 対応の取れない最初の挿入のイベントの番号 (再生で飛ぶ先)。無ければ null */
  firstUnattributedEventIndex: number | null;
}

/**
 * 区間ごとの集計の結果。`failed` は集計そのものができなかったことで、区間が無い・対応の取れない挿入が無いこととは違う。
 */
export type CoverageIntervalSummary = { status: 'available'; intervals: CoverageInterval[] } | { status: 'failed' };

export interface CoverageIntervalsInput {
  /** `verifyProofBySpec` の結果 */
  verification: SpecVerificationResult;
  /** アプリが「ハッシュチェーン」の結果として出す値 (`projectSpecResult` の `result.chainValid`) */
  chainValid: boolean;
  /** 検証した proof の cp。署名は検査を通ったときだけ読む */
  checkpoints: ReadonlyArray<{
    signature?: { payload: { checkpointIndex: number; eventIndex: number; serverTimestamp: string } };
  }>;
  /** 検証した proof のイベント (射影はここで行う) */
  events: readonly StoredEvent[];
}

/**
 * 区間ごとの集計を作る (純関数。例外を投げない)。検査を実施していない proof (対応していない版・構造の不正・上限で始めなかった
 * 検証) は null: イベントの並びを確かめていないので、位置を指せない。
 *
 * 区切りに使うのは検証を通った署名だけ。1 つも無い・検査を通らなかった・チェーンの検査を通らなかった proof は、時刻の無い
 * 1 区間にする (署名がどのイベントを指すかを信じられないため)。
 */
export function summarizeCoverageIntervals(input: CoverageIntervalsInput): CoverageIntervalSummary | null {
  const { support, notEvaluated } = input.verification;
  if (support.status !== 'supported' || support.spec === undefined || notEvaluated) return null;
  try {
    return { status: 'available', intervals: countIntervals(input) };
  } catch {
    return { status: 'failed' };
  }
}

function countIntervals({ verification, chainValid, checkpoints, events }: CoverageIntervalsInput): CoverageInterval[] {
  if (events.length === 0) return [];
  const trusted = chainValid && verification.checks.signedCheckpoints.status === 'pass';
  // 検査を通った署名 cp は、指すイベントの番号の昇順に並んでいる
  const signed = trusted ? checkpoints.flatMap(({ signature }) => (signature ? [signature.payload] : [])) : [];
  const last = events.length - 1;
  const splitAfter = signed.map(({ eventIndex }) => eventIndex);

  const boundary = (position: number): CoverageIntervalCheckpoint | null => {
    const checkpoint = signed[position];
    return checkpoint
      ? { checkpointIndex: checkpoint.checkpointIndex, serverTimestamp: checkpoint.serverTimestamp }
      : null;
  };
  return tallyEvents(projectHashedEvents(events), splitAfter).map((tally, position) => {
    const previous = splitAfter[position - 1];
    const fromEventIndex = previous === undefined ? 0 : previous + 1;
    const toEventIndex = splitAfter[position] ?? last;
    const elapsed = events[toEventIndex]!.timestamp - events[previous ?? 0]!.timestamp;
    return {
      fromEventIndex,
      toEventIndex,
      startCheckpoint: boundary(position - 1),
      endCheckpoint: boundary(position),
      deviceDurationMs: Number.isFinite(elapsed) ? elapsed : null,
      ...coverageOf(tally, toEventIndex - fromEventIndex + 1),
      firstUnattributedEventIndex: tally.firstUnattributedEventIndex,
    };
  });
}

/** 検証 Web に並べる候補の数の上限。全区間は verify-cli の `--analysis-json` にある */
export const DISPLAYED_REPLAY_CANDIDATES = 5;

/** 再生して見る場所の候補になった区間。必ず飛ぶ先を持つ */
export type ReplayCandidate = CoverageInterval & { firstUnattributedEventIndex: number };

/**
 * 再生して見る場所の候補: 対応の取れない挿入が 1 文字以上ある区間を、その文字数の多い順 (同じなら先に起きた順) に並べる。
 * 下限の値は置かない (実データで校正した値が無く、「候補なし」が「問題なし」と読まれるため)。
 */
export function replayCandidates(intervals: readonly CoverageInterval[]): ReplayCandidate[] {
  return intervals
    .filter((interval): interval is ReplayCandidate => interval.firstUnattributedEventIndex !== null)
    .sort(
      (a, b) =>
        b.editEvidence.unattributedChars - a.editEvidence.unattributedChars || a.fromEventIndex - b.fromEventIndex
    );
}
