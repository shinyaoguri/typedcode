/**
 * 署名 cp の受領から、イベントの区間を発行の前後に分ける純関数 (#1147)。
 *
 * 材料 (下界と署名 cp) は、途絶の例では検証器が通した proof から取る。境界は、イベントごとに定義どおりに求めた
 * 「より後」「より前」と突き合わせて縛る。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import { checkpointIssueIntervals, verifyProofBySpec, type TypingProofV2Detail } from '../index.js';
import type { CheckpointIssueIntervalsInput } from '../index.js';
import type { ExportedProofV2 } from '../types.js';
import { createV1TestKeys, v1Context, type V1TestKeys } from './fixtures/typingProofV1Fixtures.js';
import { V2Recorder, sessionTokenV2 } from './fixtures/typingProofV2Fixtures.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;

let keys: V1TestKeys;
beforeAll(async () => {
  keys = await createV1TestKeys();
});

/** 検証器を通した proof から、区間を求める材料を取り出す */
async function materialOf(proof: ExportedProofV2): Promise<CheckpointIssueIntervalsInput> {
  const result = await verifyProofBySpec(proof, v1Context(keys));
  expect(result.integrity).toBe('proven');
  return {
    lowerBounds: (result.detail as TypingProofV2Detail).checkpointReceipts!.lowerBounds,
    signedCheckpoints: proof.checkpoints!.flatMap((cp) => cp.signature?.payload ?? []),
    eventCount: proof.proof.events.length,
  };
}

describe('a proof whose signing was cut off for 15 minutes', () => {
  it('says only that the offline events came after the issue of A and before the issue of B', async () => {
    const recorder = new V2Recorder({ token: await sessionTokenV2(keys.checkpoint) });
    recorder.language('c');
    const receiptOfA = await recorder.signAndReceive(keys.checkpoint);

    // 15 分の間、10 秒ごとに 1 文字打ち、そのたびに cp ができる。署名は通信が戻ってからまとめて取る
    const offline: number[] = [];
    for (let i = 0; i < 90; i++) {
      recorder.type('a', 10 * SECOND);
      offline.push(recorder.events.length - 1);
    }
    const reconnectedAt = recorder.clockMs;
    let envelope: Awaited<ReturnType<V2Recorder['sign']>> | undefined;
    for (const [i, eventIndex] of offline.entries()) {
      const delayMs = reconnectedAt + (i + 1) * 100 - recorder.events[eventIndex]!.timestamp;
      envelope = await recorder.sign(keys.checkpoint, { eventIndex, delayMs });
    }
    const receiptOfB = recorder.advance(10 * SECOND).receive(envelope!);
    recorder.type('b');
    await recorder.sign(keys.checkpoint);
    const proof = recorder.exportProof();

    const [a, ...rest] = proof.checkpoints!.map((cp) => cp.signature!.payload);
    const [c, b] = [rest.at(-1)!, rest.at(-2)!];
    expect(Date.parse(b.serverTimestamp) - Date.parse(a!.serverTimestamp)).toBeGreaterThan(15 * MINUTE);
    const issue = ({ checkpointIndex, serverTimestamp }: typeof b) => ({ checkpointIndex, serverTimestamp });
    expect(checkpointIssueIntervals(await materialOf(proof))).toEqual([
      { fromEventIndex: 0, toEventIndex: 0, issuedAfter: null, issuedBefore: issue(a!) },
      { fromEventIndex: receiptOfA, toEventIndex: offline.at(-1), issuedAfter: issue(a!), issuedBefore: issue(b) },
      { fromEventIndex: receiptOfB, toEventIndex: receiptOfB + 1, issuedAfter: issue(b), issuedBefore: issue(c) },
    ]);
  });
});

describe('the bounds of each event', () => {
  const at = (checkpointIndex: number) => new Date(Date.UTC(2026, 11, 20, 0, 0, checkpointIndex)).toISOString();
  const bound = (checkpointIndex: number, eventIndex: number) => ({
    checkpointIndex,
    eventIndex,
    serverTimestamp: at(checkpointIndex),
  });

  /** 定義どおりに、イベントごとに求めた「より後」と「より前」の checkpointIndex */
  function boundsByDefinition({ lowerBounds, signedCheckpoints }: CheckpointIssueIntervalsInput, event: number) {
    const received = lowerBounds.map((lower) => lower.checkpointIndex);
    const last = Math.max(...signedCheckpoints.map((cp) => cp.checkpointIndex));
    const after = lowerBounds.filter((lower) => lower.eventIndex <= event).map((lower) => lower.checkpointIndex);
    const before = signedCheckpoints
      .filter((cp) => cp.eventIndex >= event && (received.includes(cp.checkpointIndex) || cp.checkpointIndex === last))
      .map((cp) => cp.checkpointIndex);
    return [after.length > 0 ? Math.max(...after) : null, before.length > 0 ? Math.min(...before) : null];
  }

  const cases: Record<string, CheckpointIssueIntervalsInput> = {
    'every checkpoint is received': {
      signedCheckpoints: [bound(0, 0), bound(1, 10), bound(2, 20)],
      lowerBounds: [bound(0, 2), bound(1, 12), bound(2, 21)],
      eventCount: 25,
    },
    'a receipt comes right after the event of its checkpoint': {
      signedCheckpoints: [bound(0, 3), bound(1, 8)],
      lowerBounds: [bound(0, 4), bound(1, 9)],
      eventCount: 10,
    },
    'a receipt is the event of the next checkpoint': {
      signedCheckpoints: [bound(0, 0), bound(1, 5)],
      lowerBounds: [bound(0, 5)],
      eventCount: 6,
    },
    'an older checkpoint is received after a newer one': {
      signedCheckpoints: [bound(0, 0), bound(1, 5), bound(2, 30)],
      lowerBounds: [bound(1, 8), bound(0, 20)],
      eventCount: 31,
    },
    'nothing is received': {
      signedCheckpoints: [bound(0, 0), bound(1, 5)],
      lowerBounds: [],
      eventCount: 9,
    },
    'nothing is signed': { signedCheckpoints: [], lowerBounds: [], eventCount: 4 },
  };

  it.each(Object.entries(cases))('follow the definition when %s', (_name, input) => {
    const intervals = checkpointIssueIntervals(input);
    const perEvent = intervals.flatMap(({ fromEventIndex, toEventIndex, issuedAfter, issuedBefore }) =>
      Array.from({ length: toEventIndex - fromEventIndex + 1 }, (_, i) => [
        fromEventIndex + i,
        issuedAfter?.checkpointIndex ?? null,
        issuedBefore?.checkpointIndex ?? null,
      ])
    );
    // 番号が 0 から抜けも重なりも無く並ぶことも、この 1 つの比較で見る
    const expected = Array.from({ length: input.eventCount }, (_, event) => [
      event,
      ...boundsByDefinition(input, event),
    ]);
    expect(perEvent).toEqual(expected);
  });

  it('never split an interval whose bounds do not change', () => {
    for (const input of Object.values(cases)) {
      const keysOf = checkpointIssueIntervals(input).map(
        ({ issuedAfter, issuedBefore }) => `${issuedAfter?.checkpointIndex}-${issuedBefore?.checkpointIndex}`
      );
      expect(new Set(keysOf).size).toBe(keysOf.length);
    }
  });

  it('can be found however many signed checkpoints the proof has', () => {
    // cp の数に上限は無い。配列を引数に展開すると、この長さで呼び出しのスタックが溢れる
    const count = 300_000;
    const serverTimestamp = '2026-12-01T00:00:00.000Z';
    const intervals = checkpointIssueIntervals({
      signedCheckpoints: Array.from({ length: count }, (_, i) => ({
        checkpointIndex: i,
        eventIndex: i,
        serverTimestamp,
      })),
      lowerBounds: [{ eventIndex: 1, checkpointIndex: 0, serverTimestamp }],
      eventCount: count,
    });
    expect(intervals.map(({ fromEventIndex, toEventIndex }) => [fromEventIndex, toEventIndex])).toEqual([
      [0, 0],
      [1, count - 1],
    ]);
  });

  it('are empty for a chain without events', () => {
    expect(checkpointIssueIntervals({ signedCheckpoints: [], lowerBounds: [], eventCount: 0 })).toEqual([]);
  });
});
