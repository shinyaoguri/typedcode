/**
 * 署名 cp を受け取ったことの記録 (`checkpointReceived`) の書き手 (#1147、system-spec §4.12)。
 *
 * ここで縛るのは `TypingProof` が守る規則: 1 つの署名 cp に 1 件・cp の契機にならない・いま末尾に足してよいか・
 * 食い違う envelope の見分け。いつ記録を頼むか (保存を待つ・遅れた受領) は editor の `CheckpointReceiptRecorder` が持つ。
 * 記録が増えても、操作の集計が変わらないことも見る。検証の規則は `typingProofV2Verifier.test.ts`。
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  TypingPatternAnalyzer,
  calculateChartStats,
  summarizeProcess,
  verifyProofBySpec,
  type TypingProofV2Detail,
} from '../index.js';
import { computeFingerprintHashV1, type SignedEnvelopeV1 } from '../specs/typingProofV1/index.js';
import {
  computeCheckpointEnvelopeHashV2,
  computeCheckpointLinkHashV2,
  createSignedCheckpointV2,
  type SignedCheckpointPayloadV2,
} from '../specs/typingProofV2/index.js';
import { DEFAULT_MAX_CHECKPOINT_INTERVAL_MS } from '../typingProof/CheckpointManager.js';
import { StatisticsCalculator } from '../typingProof/StatisticsCalculator.js';
import { TypingProof } from '../typingProof/TypingProof.js';
import type { StoredEvent } from '../types.js';
import { V1_COMPONENTS, createV1TestKeys, v1Context, type V1TestKeys } from './fixtures/typingProofV1Fixtures.js';
import { V2Recorder, V2_SESSION_ID, sessionTokenV2 } from './fixtures/typingProofV2Fixtures.js';

type Envelope = SignedEnvelopeV1<SignedCheckpointPayloadV2>;
const SECOND = 1000;

let keys: V1TestKeys;
beforeAll(async () => {
  keys = await createV1TestKeys();
});

// 時計は進めたときだけ進む。記録は microtask で進むので、止めても記録は完走する
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'], now: Date.parse('2026-12-20T00:00:00.000Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

async function createV2(): Promise<TypingProof> {
  const token = await sessionTokenV2(keys.checkpoint);
  const tp = new TypingProof();
  await tp.initializeV2({
    mode: 'class',
    fingerprintComponents: V1_COMPONENTS,
    anchor: { type: 'session', serverNonce: token.payload.serverNonce, sessionStartToken: token },
  });
  await tp.recordLanguageSet('c');
  return tp;
}

/** 署名の無い最初の cp を、いまの時刻で署名して付ける (サーバと editor の役) */
async function signNext(tp: TypingProof): Promise<Envelope> {
  const signed = tp.checkpoints.flatMap((cp) => (cp.signature as unknown as Envelope | undefined) ?? []);
  const previous = signed.at(-1)?.payload;
  const checkpoint = tp.checkpoints.find((cp) => !cp.signature)!;
  const serverTimestamp = new Date().toISOString();
  const envelope = await createSignedCheckpointV2(
    {
      kind: 'signed-checkpoint',
      specVersion: 2,
      proofSpec: 'typing-proof@2',
      sessionId: V2_SESSION_ID,
      tabId: 'v2-tab',
      checkpointIndex: signed.length,
      eventIndex: checkpoint.eventIndex,
      initialEventChainHash: tp.getInitialEventChainHash()!,
      chainHash: checkpoint.hash,
      contentHash: checkpoint.contentHash,
      previousSignedCheckpointHash: previous ? computeCheckpointLinkHashV2(previous) : null,
      totalEventsSincePrevious: checkpoint.eventIndex - (previous?.eventIndex ?? -1),
      clientTimestamp: serverTimestamp,
      serverTimestamp,
      firstSeenAt: signed[0]?.payload.firstSeenAt ?? serverTimestamp,
    },
    keys.checkpoint
  );
  tp.attachSignedCheckpointV2(checkpoint.eventIndex, envelope);
  return envelope;
}

const receiptsIn = (tp: TypingProof): unknown[] =>
  tp.events.filter((event) => event.type === 'checkpointReceived').map((event) => event.data);

describe('recording a receipt', () => {
  it('appends the hash of the received envelope, which the verifier turns into a lower bound', async () => {
    const tp = await createV2();
    vi.advanceTimersByTime(SECOND);
    const envelope = await signNext(tp);
    await tp.recordCheckpointReceived(envelope);

    expect(receiptsIn(tp)).toEqual([{ checkpointIndex: 0, envelopeHash: computeCheckpointEnvelopeHashV2(envelope) }]);
    const proof = JSON.parse(JSON.stringify(await tp.exportProofV2('')));
    const result = await verifyProofBySpec(proof, v1Context(keys));
    const { lowerBounds } = (result.detail as TypingProofV2Detail).checkpointReceipts!;
    expect([result.integrity, lowerBounds]).toEqual([
      'proven',
      [{ eventIndex: 1, checkpointIndex: 0, serverTimestamp: envelope.payload.serverTimestamp }],
    ]);
  });

  it('keeps one receipt per signed checkpoint, also while the first one is still pending', async () => {
    const tp = await createV2();
    const envelope = await signNext(tp);
    const results = await Promise.all([tp.recordCheckpointReceived(envelope), tp.recordCheckpointReceived(envelope)]);
    expect(results.map((result) => result?.recorded ?? null)).toEqual([true, null]);
    expect(receiptsIn(tp)).toHaveLength(1);
  });

  it('keeps one receipt per signed checkpoint after the state is restored', async () => {
    const tp = await createV2();
    const envelope = await signNext(tp);
    await tp.recordCheckpointReceived(envelope);
    const state = JSON.parse(JSON.stringify(tp.serializeState()));
    const restored = await TypingProof.fromSerializedState(
      state,
      computeFingerprintHashV1(V1_COMPONENTS),
      V1_COMPONENTS
    );
    expect(await restored.recordCheckpointReceived(envelope)).toBeNull();
    expect(receiptsIn(restored)).toHaveLength(1);
  });

  it('is refused by the specs that do not record receipts', async () => {
    const envelope = await signNext(await createV2());
    const legacy = new TypingProof();
    await legacy.initialize('f'.repeat(64), V1_COMPONENTS, {} as Worker);
    const v1 = new TypingProof();
    await v1.initializeV1({
      mode: 'casual',
      fingerprintComponents: V1_COMPONENTS,
      anchor: { type: 'none' },
      externalWorker: {} as Worker,
    });
    for (const tp of [legacy, v1]) {
      expect(tp.recordsCheckpointReceipts).toBe(false);
      await expect(tp.recordCheckpointReceived(envelope)).rejects.toThrow(/does not record checkpoint receipts/);
      expect(tp.events).toEqual([]);
    }
  });
});

describe('a receipt and the checkpoints', () => {
  it('never makes a checkpoint, however late or however many events after the last one it comes', async () => {
    const tp = await createV2();
    const envelope = await signNext(tp);
    for (let i = 0; i < 99; i++) await tp.recordEvent({ type: 'keyDown', data: null });
    vi.advanceTimersByTime(10 * 60 * SECOND);
    await tp.recordCheckpointReceived(envelope);
    expect([tp.events.length, tp.checkpoints.map((cp) => cp.eventIndex)]).toEqual([101, [0]]);
  });

  it('leaves the due checkpoint to the next ordinary event', async () => {
    const tp = await createV2();
    const envelope = await signNext(tp);
    vi.advanceTimersByTime(DEFAULT_MAX_CHECKPOINT_INTERVAL_MS);
    await tp.recordCheckpointReceived(envelope);
    await tp.recordEvent({ type: 'keyDown', data: null });
    expect(tp.checkpoints.map((cp) => cp.eventIndex)).toEqual([0, 2]);
  });
});

describe('whether a receipt may be appended now', () => {
  it('is yes until the checkpoint interval has passed since the last checkpoint', async () => {
    const tp = await createV2();
    vi.advanceTimersByTime(DEFAULT_MAX_CHECKPOINT_INTERVAL_MS);
    expect(tp.canRecordCheckpointReceipt()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tp.canRecordCheckpointReceipt()).toBe(false);
  });

  it('is no until the clock passes the last event, whose time is moved ahead when events share a reading', async () => {
    const tp = await createV2();
    vi.advanceTimersByTime(SECOND);
    await tp.recordEvent({ type: 'keyDown', data: null });
    await tp.recordEvent({ type: 'keyUp', data: null });
    const ahead = tp.events.at(-1)!.timestamp - SECOND;
    expect(ahead).toBeGreaterThan(0);
    vi.advanceTimersByTime(ahead);
    expect(tp.canRecordCheckpointReceipt()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(tp.canRecordCheckpointReceipt()).toBe(true);
  });

  it('is no while an event is waiting to be recorded', async () => {
    const tp = await createV2();
    vi.advanceTimersByTime(SECOND);
    const recording = tp.recordEvent({ type: 'keyDown', data: null });
    expect(tp.canRecordCheckpointReceipt()).toBe(false);
    await recording;
    vi.advanceTimersByTime(1);
    expect(tp.canRecordCheckpointReceipt()).toBe(true);
  });

  it('is no before the first checkpoint', async () => {
    const tp = new TypingProof();
    await tp.initializeV2({ mode: 'casual', fingerprintComponents: V1_COMPONENTS, anchor: { type: 'none' } });
    expect(tp.canRecordCheckpointReceipt()).toBe(false);
  });

  it('is no after the last checkpoint of an export, already when its creation is announced', async () => {
    const tp = await createV2();
    vi.advanceTimersByTime(SECOND);
    await tp.recordEvent({ type: 'keyDown', data: null });
    const marks: boolean[] = [];
    tp.setOnCheckpointCreated((checkpoint) => {
      marks.push(tp.isExportCheckpoint(checkpoint.eventIndex));
    });
    await tp.exportProofV2('');
    expect([marks, tp.canRecordCheckpointReceipt()]).toEqual([[true], false]);
  });

  it('is no after an export whose last event already had a checkpoint', async () => {
    const tp = await createV2();
    vi.advanceTimersByTime(SECOND);
    expect(tp.canRecordCheckpointReceipt()).toBe(true);
    await tp.exportProofV2('');
    expect([tp.isExportCheckpoint(0), tp.canRecordCheckpointReceipt()]).toEqual([true, false]);
  });

  it('is yes again after the next ordinary checkpoint', async () => {
    const tp = await createV2();
    vi.advanceTimersByTime(SECOND);
    await tp.exportProofV2('');
    vi.advanceTimersByTime(DEFAULT_MAX_CHECKPOINT_INTERVAL_MS);
    await tp.recordEvent({ type: 'keyDown', data: null });
    vi.advanceTimersByTime(1);
    expect(tp.canRecordCheckpointReceipt()).toBe(true);
  });
});

describe('an envelope and the receipt in the chain', () => {
  it('contradict each other only when the chain holds another hash for the same checkpoint', async () => {
    const tp = await createV2();
    const envelope = await signNext(tp);
    expect(tp.contradictsCheckpointReceipt(envelope)).toBe(false);
    await tp.recordCheckpointReceived(envelope);
    const reissued = await createSignedCheckpointV2(
      { ...envelope.payload, serverTimestamp: '2026-12-20T00:00:05.000Z' },
      keys.checkpoint
    );
    expect([envelope, reissued].map((candidate) => tp.contradictsCheckpointReceipt(candidate))).toEqual([false, true]);
  });
});

describe('a receipt is not an operation of the person', () => {
  /** 同じ操作の列。`receipts` なら、1 打鍵ごとに受領の記録を挟む */
  function record(receipts: boolean): StoredEvent[] {
    const recorder = new V2Recorder();
    recorder.language('c');
    const key = { key: 'a', code: 'KeyA', location: 0, repeat: false, modifiers: {} };
    for (let i = 0; i < 60; i++) {
      recorder.advance(i % 20 === 19 ? 12 * SECOND : 150);
      recorder.record({ type: 'keyDown', data: { ...key, flightTime: 70 } as never });
      recorder.change(recorder.content.length, 0, 'a', 'insertText');
      if (receipts) recorder.receiveRaw(i, 'f'.repeat(64));
      recorder.advance(80).record({ type: 'keyUp', data: { ...key, dwellTime: 80 } as never });
      if (i % 10 === 9) recorder.change(recorder.content.length - 3, 3, '', 'deleteContentBackward');
    }
    return JSON.parse(JSON.stringify(recorder.events)) as StoredEvent[];
  }

  /** イベントの総数と番号を除いた集計 */
  function measure(events: StoredEvent[]): unknown {
    const { totalEvents: _total, moments, ...summary } = summarizeProcess(events);
    const { totalEvents: _count, ...statistics } = new StatisticsCalculator().getTypingStatistics(events, 0);
    const pattern = new TypingPatternAnalyzer().analyze(events);
    return {
      summary,
      moments: moments.map(({ kind, timestamp, value }) => ({ kind, timestamp, value })),
      statistics,
      chart: calculateChartStats(events),
      pattern: { metrics: pattern.metrics, rawStats: { ...pattern.rawStats, totalEvents: null } },
    };
  }

  it('leaves the edits, the pauses, the keystrokes and the typing speed unchanged', () => {
    const [plain, withReceipts] = [record(false), record(true)];
    expect(withReceipts.length - plain.length).toBe(60);
    expect(measure(withReceipts)).toEqual(measure(plain));
  });
});
