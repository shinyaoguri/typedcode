/**
 * 署名 cp を受け取った記録から読める時刻の範囲の要約 `summarizeCheckpointReceipts` と、表示する区間の選び方のテスト (#1147)。
 *
 * 区間の境界そのものは `checkpointIntervals.test.ts` が見る。ここは、検証した proof から要約を作る順 (アプリと同じ) で、
 * 記録の有無を 4 つに分けること・下界に数えない受領を落とさず別に数えること・長い記録で絞っても選び方が決まっていることを見る。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DISPLAYED_ISSUE_INTERVALS,
  displayedIssueIntervals,
  projectSpecResult,
  summarizeCheckpointReceipts,
  trustedCheckpointKeyEnvironments,
  verifyProofBySpec,
  type AvailableCheckpointReceipts,
  type CheckpointIssueInterval,
  type CheckpointReceiptSummary,
  type SpecVerificationContext,
} from '../index.js';
import type { ExportedProofV2 } from '../types.js';
import { createV1TestKeys, v1Context, type V1TestKeys } from './fixtures/typingProofV1Fixtures.js';
import { V2Recorder, sessionTokenV2 } from './fixtures/typingProofV2Fixtures.js';

// happy-dom の URL は file: を扱えないので、パスは node:path で組み立てる
const FROZEN = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'frozen-proofs');
const frozen = (name: string): unknown => JSON.parse(readFileSync(join(FROZEN, name), 'utf-8'));

let keys: V1TestKeys;
beforeAll(async () => {
  keys = await createV1TestKeys();
});

/** アプリと同じ順に、検証してから要約する */
async function summarize(
  proof: unknown,
  overrides: Partial<SpecVerificationContext> = {}
): Promise<CheckpointReceiptSummary | null> {
  const verification = await verifyProofBySpec(proof, v1Context(keys, { mode: 'fast', ...overrides }));
  const { chainValid } = projectSpecResult({ proof, events: [], spec: verification }).result;
  const { checkpoints, proof: chain } = proof as ExportedProofV2;
  return summarizeCheckpointReceipts({
    verification,
    chainValid,
    checkpoints: checkpoints ?? [],
    eventCount: chain.events.length,
  });
}

async function sessionRecorder(): Promise<V2Recorder> {
  const recorder = new V2Recorder({ token: await sessionTokenV2(keys.checkpoint) });
  recorder.language('c');
  return recorder;
}

/** 署名 cp 0 と 1 を受け取り、cp 2 は受け取ったことを記録しないまま終わる */
async function session(): Promise<ExportedProofV2> {
  const recorder = await sessionRecorder();
  await recorder.signAndReceive(keys.checkpoint);
  recorder.type('abc');
  await recorder.signAndReceive(keys.checkpoint);
  recorder.type('de');
  await recorder.sign(keys.checkpoint);
  return recorder.exportProof();
}

describe('the receipts of signed checkpoints in a proof (#1147)', () => {
  it('say between which two issues each range of events was recorded, over the whole proof', async () => {
    const proof = await session();
    const [a, b, c] = proof.checkpoints!.map(({ signature }) => ({
      checkpointIndex: signature!.payload.checkpointIndex,
      serverTimestamp: signature!.payload.serverTimestamp,
    }));
    expect(await summarize(proof)).toEqual({
      status: 'available',
      count: 2,
      missingCheckpointEventIndexes: [],
      untrustedEnvironmentEventIndexes: [],
      intervals: [
        { fromEventIndex: 0, toEventIndex: 0, issuedAfter: null, issuedBefore: a },
        { fromEventIndex: 1, toEventIndex: 4, issuedAfter: a, issuedBefore: b },
        { fromEventIndex: 5, toEventIndex: 7, issuedAfter: b, issuedBefore: c },
      ],
    });
  });

  it('keep a receipt whose checkpoint is not in the proof as a gap, next to the ones that count', async () => {
    const recorder = await sessionRecorder();
    const counted = await recorder.signAndReceive(keys.checkpoint);
    const missing = recorder.receiveRaw(7, 'a'.repeat(64));
    await recorder.sign(keys.checkpoint);
    const summary = (await summarize(recorder.exportProof())) as AvailableCheckpointReceipts;
    expect([summary.count, summary.missingCheckpointEventIndexes]).toEqual([2, [missing]]);
    expect(summary.intervals.map((interval) => interval.fromEventIndex)).toEqual([0, counted]);
  });

  it('give no range when the checkpoints are signed by a key of an untrusted environment', async () => {
    const checkpointKeys = [{ ...keys.checkpointEntry, environment: 'staging' as const }];
    const trust = { checkpointKeys, examAuthorityKeys: [] };
    const summaries = [false, true].map(async (allowStaging) => {
      const checkpointKeyEnvironments = trustedCheckpointKeyEnvironments({ allowStaging, allowBeta: false });
      return (await summarize(await session(), {
        trust: { ...trust, checkpointKeyEnvironments },
      })) as AvailableCheckpointReceipts;
    });
    const [untrusted, trusted] = await Promise.all(summaries);
    expect([untrusted!.count, untrusted!.untrustedEnvironmentEventIndexes, untrusted!.intervals]).toEqual([
      2,
      [1, 5],
      [],
    ]);
    expect([trusted!.untrustedEnvironmentEventIndexes, trusted!.intervals.length]).toEqual([[], 3]);
  });
});

describe('a proof without a receipt to show (#1147)', () => {
  it.each(['typing-proof-1/casual.proof.json', 'casual-anchored.proof.json'])(
    'is told apart when its version does not record receipts (%s)',
    async (name) => {
      expect(await summarize(frozen(name))).toEqual({ status: 'not-recorded-by-spec' });
    }
  );

  it('has no record when it is a typing-proof@2 proof that holds none, even with signed checkpoints', async () => {
    const recorder = await sessionRecorder();
    await recorder.sign(keys.checkpoint);
    expect([await summarize(recorder.exportProof()), await summarize(new V2Recorder().exportProof())]).toEqual([
      { status: 'no-record' },
      { status: 'no-record' },
    ]);
  });

  it('keeps its receipts back when its hash chain is broken', async () => {
    const proof = await session();
    proof.proof.events[3]!.data = 'x';
    expect(await summarize(proof)).toEqual({ status: 'check-failed' });
  });

  it('keeps its receipts back when the content does not come from the recorded events', async () => {
    const proof = await session();
    proof.content += 'x';
    expect(await summarize(proof)).toEqual({ status: 'check-failed' });
  });

  it('keeps its receipts back when only the signed checkpoints do not pass the check', async () => {
    const proof = await session();
    proof.checkpoints![2]!.signature!.payload.serverTimestamp = '2030-01-01T00:00:00.000Z';
    const verification = await verifyProofBySpec(proof, v1Context(keys, { mode: 'fast' }));
    expect(verification.checks.chain.status, 'the chain itself passes').toBe('pass');
    expect(await summarize(proof)).toEqual({ status: 'check-failed' });
  });

  it('gives nothing when this verifier did not check it', async () => {
    expect(await summarize({ ...(await session()), specVersion: 99 })).toBeNull();
  });

  it('gives nothing when its verification was not started because of the event limit', async () => {
    const overrides = { limits: { maxEvents: 1 } };
    const verification = await verifyProofBySpec(await session(), v1Context(keys, overrides));
    expect(verification.notEvaluated, 'the limit applies').toBeDefined();
    expect(await summarize(await session(), overrides)).toBeNull();
  });
});

describe('the ranges picked for the display (#1147)', () => {
  /** `seconds` 秒あいた 2 つの発行の間の区間。null は発行が片側 (`after`) しか無い区間、undefined はどちらも無い区間 */
  const interval = (fromEventIndex: number, seconds: number | null | undefined): CheckpointIssueInterval => ({
    fromEventIndex,
    toEventIndex: fromEventIndex + 9,
    issuedAfter: seconds === undefined ? null : { checkpointIndex: 0, serverTimestamp: '2026-12-20T00:00:00.000Z' },
    issuedBefore:
      typeof seconds === 'number'
        ? { checkpointIndex: 1, serverTimestamp: new Date(Date.UTC(2026, 11, 20, 0, 0, seconds)).toISOString() }
        : null,
  });

  it('are those with the longest time between two issues, in the order of the record', () => {
    const seconds = [12, 900, 11, 30, 10, 45, 20, 600];
    const picked = displayedIssueIntervals(seconds.map((value, i) => interval(i * 10, value)));
    expect(picked.map(({ fromEventIndex }) => seconds[fromEventIndex / 10])).toEqual([900, 30, 45, 20, 600]);
    expect(picked).toHaveLength(DISPLAYED_ISSUE_INTERVALS);
  });

  it('take the ranges between two issues first, then those with one issue, and those with none last', () => {
    const pick = (values: Array<number | null | undefined>): number[] =>
      displayedIssueIntervals(values.map((value, i) => interval(i * 10, value))).map((found) => found.fromEventIndex);
    expect(pick([undefined, null, 1, 2, 3, 4, 5])).toEqual([20, 30, 40, 50, 60]);
    expect(pick([undefined, null, 1, 2, 3, 4])).toEqual([10, 20, 30, 40, 50]);
  });

  it('are all of them when there are few', () => {
    const intervals = [interval(0, undefined), interval(10, null), interval(20, 5)];
    expect(displayedIssueIntervals(intervals)).toEqual(intervals);
  });
});
