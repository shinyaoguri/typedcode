/**
 * 署名チェックポイントの受領の記録 (`checkpointReceived`) から、イベントの区間が「どの発行より後で、どの発行より前か」を
 * 求める純関数 (#1147、system-spec §4.12、ADR-0068 決定 5)。
 *
 * - 下界: 受領のイベントは、その署名 cp の発行 (`serverTimestamp`) より後に記録された。それより後のイベントも同じ
 * - 上界: 署名 cp が指すイベントは、その署名 cp の発行より前に記録された。それより前のイベントも同じ
 *
 * 言えるのはこの 2 つだけで、時刻そのものは言わない。長い空白が通信の途絶か無操作かの区別も、ここからは出ない。
 */

import type { CheckpointReceiptsDetail } from './types.js';
import type { SignedCheckpointPayloadV2 } from './typingProofV2/payloads.js';

/** 区間の端に使う発行 */
export type CheckpointIssue = Pick<SignedCheckpointPayloadV2, 'checkpointIndex' | 'serverTimestamp'>;

/** `fromEventIndex` から `toEventIndex` まで (両端を含む) のイベントが記録された、発行の前後 */
export interface CheckpointIssueInterval {
  fromEventIndex: number;
  toEventIndex: number;
  /** この発行より後に記録された。最初の受領より前の区間は null */
  issuedAfter: CheckpointIssue | null;
  /** この発行より前に記録された。最後の署名 cp より後の区間は null */
  issuedBefore: CheckpointIssue | null;
}

export interface CheckpointIssueIntervalsInput {
  /** 検証器が署名 cp と突き合わせた受領 (`TypingProofV2Detail.checkpointReceipts.lowerBounds`) */
  lowerBounds: CheckpointReceiptsDetail['lowerBounds'];
  /** 下界と同じ検査を通った署名 cp の payload (`lowerBounds` があれば、proof の署名 cp はすべて通っている) */
  signedCheckpoints: ReadonlyArray<CheckpointIssue & Pick<SignedCheckpointPayloadV2, 'eventIndex'>>;
  /** チェーンのイベントの総数 */
  eventCount: number;
}

const issueOf = ({ checkpointIndex, serverTimestamp }: CheckpointIssue): CheckpointIssue => ({
  checkpointIndex,
  serverTimestamp,
});

/**
 * チェーンのイベント全体を、発行の前後が同じ区間に分ける (抜けも重なりも無い)。
 *
 * 上界に使うのは、受領のある署名 cp と最後の署名 cp だけ。通信が戻ったときには、オフラインの間の cp がまとめて署名され、
 * 受け取ったことを記録するのは最後の 1 件になる。途中の cp まで上界に使うと、オフラインだった区間が、数秒の間に並んだ
 * 発行の数だけ細切れになる。省いた分だけ上界は遅い側へずれるので、言い過ぎにはならない。
 */
export function checkpointIssueIntervals(input: CheckpointIssueIntervalsInput): CheckpointIssueInterval[] {
  const { lowerBounds, signedCheckpoints, eventCount } = input;
  const received = new Set(lowerBounds.map((bound) => bound.checkpointIndex));
  const last = signedCheckpoints.reduce((max, { checkpointIndex }) => Math.max(max, checkpointIndex), -1);
  const uppers = signedCheckpoints
    .filter(({ checkpointIndex }) => received.has(checkpointIndex) || checkpointIndex === last)
    .sort((a, b) => a.eventIndex - b.eventIndex);
  // 先に記録された受領のほうが新しい発行を指していれば、後の受領は下界を変えない (下界は戻らない)
  const lowers: typeof lowerBounds = [];
  for (const bound of [...lowerBounds].sort((a, b) => a.eventIndex - b.eventIndex)) {
    if (bound.checkpointIndex > (lowers.at(-1)?.checkpointIndex ?? -1)) lowers.push(bound);
  }

  const intervals: CheckpointIssueInterval[] = [];
  let issuedAfter: CheckpointIssue | null = null;
  let nextLower = 0;
  let nextUpper = 0;
  let fromEventIndex = 0;
  while (fromEventIndex < eventCount) {
    while (nextLower < lowers.length && lowers[nextLower]!.eventIndex <= fromEventIndex) {
      issuedAfter = issueOf(lowers[nextLower++]!);
    }
    while (nextUpper < uppers.length && uppers[nextUpper]!.eventIndex < fromEventIndex) nextUpper++;

    const upper = uppers[nextUpper];
    const lower = lowers[nextLower];
    const toEventIndex = Math.min(
      eventCount - 1,
      upper ? upper.eventIndex : Infinity,
      lower ? lower.eventIndex - 1 : Infinity
    );
    intervals.push({ fromEventIndex, toEventIndex, issuedAfter, issuedBefore: upper ? issueOf(upper) : null });
    fromEventIndex = toEventIndex + 1;
  }
  return intervals;
}
