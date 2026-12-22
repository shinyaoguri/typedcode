/**
 * 分析の材料の量を、検証を通った署名チェックポイントで区切った区間ごとに出す `summarizeCoverageIntervals` と、再生して見る
 * 場所の候補 `replayCandidates` のテスト (#1019)。
 *
 * 根拠の分け方そのものは `analysisCoverage.test.ts` が見る。ここは、記録から検証・集計までをアプリと同じ順に通して、
 * 位置・全体の集計との一致・「無い」と「分からない」の分け方・検証の結論に触れないことを見る。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  projectSpecResult,
  replayCandidates,
  runAnalysis,
  summarizeCoverageIntervals,
  verifyProofBySpec,
  type CoverageInterval,
  type CoverageIntervalSummary,
  type EditEvidenceCoverage,
  type SpecVerificationContext,
} from '../index.js';
import type { ExportedProof, ExportedProofV2, StoredEvent } from '../types.js';
import { createV1TestKeys, v1Context, type V1TestKeys } from './fixtures/typingProofV1Fixtures.js';
import { V2Recorder, sessionTokenV2 } from './fixtures/typingProofV2Fixtures.js';

const NO_MODIFIERS = { shift: false, ctrl: false, alt: false, meta: false };

/** 打鍵のイベントも残す記録器。`V2Recorder.type` は編集だけを残すので、打鍵の無い挿入になる */
class Session extends V2Recorder {
  keyDown(key: string): this {
    this.record({ type: 'keyDown', data: { key, code: `Key${key.toUpperCase()}`, modifiers: NO_MODIFIERS } as never });
    return this;
  }

  keyUp(key: string): this {
    const data = { key, code: `Key${key.toUpperCase()}`, modifiers: NO_MODIFIERS, dwellTime: 60 };
    this.record({ type: 'keyUp', data: data as never });
    return this;
  }

  press(text: string): this {
    for (const key of text) {
      this.advance(40).keyDown(key).advance(1);
      this.insert(key);
      this.advance(60).keyUp(key);
    }
    return this;
  }

  /** 末尾への編集 1 件。イベントの番号を返す */
  insert(text: string, inputType: 'insertText' | 'insertCompositionText' | 'replaceContent' = 'insertText'): number {
    return this.change(this.content.length, 0, text, inputType);
  }

  idle(events: number, ms: number): this {
    for (let i = 0; i < events; i++) {
      this.advance(ms).record({ type: 'mousePositionChange', data: { x: i, y: 0 } as never });
    }
    return this;
  }
}

let keys: V1TestKeys;
beforeAll(async () => {
  keys = await createV1TestKeys();
});

async function newSession(): Promise<Session> {
  const session = new Session({ token: await sessionTokenV2(keys.checkpoint) });
  session.language('c');
  return session;
}

/** アプリと同じ順に、検証してから区間に分ける */
async function analyze(proof: ExportedProofV2, overrides: Partial<SpecVerificationContext> = {}) {
  const verification = await verifyProofBySpec(proof, v1Context(keys, { mode: 'fast', ...overrides }));
  const events = proof.proof.events as unknown as StoredEvent[];
  const { result } = projectSpecResult({ proof, events, spec: verification });
  const input = { verification, chainValid: result.chainValid, checkpoints: proof.checkpoints ?? [], events };
  const summary = summarizeCoverageIntervals(input);
  const { coverage } = await runAnalysis({ proof: proof as unknown as ExportedProof, verification: result });
  return { input, result, summary, intervals: intervalsOf(summary), total: coverage! };
}

function intervalsOf(summary: CoverageIntervalSummary | null): CoverageInterval[] {
  return summary?.status === 'available' ? summary.intervals : [];
}

const ranges = (intervals: CoverageInterval[]) =>
  intervals.map(({ fromEventIndex, toEventIndex }) => [fromEventIndex, toEventIndex]);

function sumEvidence(intervals: CoverageInterval[]): EditEvidenceCoverage {
  const names = Object.keys(intervals[0]!.editEvidence) as Array<keyof EditEvidenceCoverage>;
  const sum = (name: keyof EditEvidenceCoverage) =>
    intervals.reduce((total, { editEvidence }) => total + editEvidence[name], 0);
  return Object.fromEntries(names.map((name) => [name, sum(name)])) as unknown as EditEvidenceCoverage;
}

/** 打鍵 → 打鍵の無い挿入 → 打鍵。区切りはそれぞれの後 */
async function middleInjection(): Promise<{ proof: ExportedProofV2; injectedAt: number }> {
  const session = (await newSession()).press('abc');
  await session.sign(keys.checkpoint);
  const injectedAt = session.press('d').advance(500).insert('return value;');
  session.advance(30).insert('\n');
  await session.sign(keys.checkpoint);
  session.press('efg');
  await session.sign(keys.checkpoint);
  return { proof: session.exportProof(), injectedAt };
}

describe('intervals split at the signed checkpoints (#1019)', () => {
  it('point at the middle interval, and at its first unmatched insertion, when only that part was injected', async () => {
    const { proof, injectedAt } = await middleInjection();
    const { intervals } = await analyze(proof);

    expect(intervals).toHaveLength(3);
    const candidates = replayCandidates(intervals);
    expect(candidates.map(({ firstUnattributedEventIndex }) => firstUnattributedEventIndex)).toEqual([injectedAt]);
    expect(candidates[0]).toBe(intervals[1]);
    expect(candidates[0]!.editEvidence).toMatchObject({
      keystrokeChars: 1,
      unattributedChars: 14,
      unattributedEdits: 2,
    });
  });

  it('add up to the total of the whole record', async () => {
    const { intervals, total } = await analyze((await middleInjection()).proof);
    expect(sumEvidence(intervals)).toEqual(total.editEvidence);
    expect(intervals.reduce((sum, { keystrokeSamples }) => sum + keystrokeSamples.dwellSamples, 0)).toBe(
      total.keystrokeSamples.dwellSamples
    );
  });

  it('cover every event once, with the server time of the checkpoint at each end', async () => {
    const session = (await newSession()).press('a');
    const first = (await session.sign(keys.checkpoint)).payload;
    session.press('b');
    const second = (await session.sign(keys.checkpoint)).payload;
    session.press('c');
    const { intervals } = await analyze(session.exportProof());

    const [a, b] = [first, second].map(({ checkpointIndex, serverTimestamp }) => ({
      checkpointIndex,
      serverTimestamp,
    }));
    expect(ranges(intervals)).toEqual([
      [0, 3],
      [4, 6],
      [7, 9],
    ]);
    expect(intervals.map(({ startCheckpoint, endCheckpoint }) => [startCheckpoint, endCheckpoint])).toEqual([
      [null, a],
      [a, b],
      [b, null],
    ]);
  });

  it('have no empty interval after a checkpoint that points at the last event', async () => {
    const session = (await newSession()).press('a');
    await session.sign(keys.checkpoint);
    const { intervals } = await analyze(session.exportProof());
    expect(ranges(intervals)).toEqual([[0, 3]]);
    expect(intervals[0]!.endCheckpoint).toMatchObject({ checkpointIndex: 0 });
  });

  it('keep the match between a keystroke and its edit when a checkpoint falls between them', async () => {
    const session = (await newSession()).keyDown('a');
    await session.sign(keys.checkpoint);
    session.advance(1).insert('a');
    session.keyUp('a');
    const { intervals } = await analyze(session.exportProof());
    expect(intervals.map(({ editEvidence }) => [editEvidence.keystrokeChars, editEvidence.unattributedChars])).toEqual([
      [0, 0],
      [1, 0],
    ]);
  });

  it('count a pause before the first event of an interval into its length on the device clock', async () => {
    const session = (await newSession()).press('a');
    await session.sign(keys.checkpoint);
    session.advance(600_000).press('b');
    const { intervals } = await analyze(session.exportProof());
    // 1 打鍵は 40 + 1 + 60 ms
    expect(intervals.map(({ deviceDurationMs }) => deviceDurationMs)).toEqual([101, 600_101]);
  });
});

describe('a record that cannot be split (#1019)', () => {
  const single = (last: number) => [
    { fromEventIndex: 0, toEventIndex: last, startCheckpoint: null, endCheckpoint: null },
  ];

  it('is one interval without a server time when it has no signed checkpoint', async () => {
    const { intervals } = await analyze((await newSession()).press('abc').exportProof());
    expect(intervals).toMatchObject(single(9));
  });

  it('is not split at checkpoints that do not pass the check', async () => {
    const { proof } = await middleInjection();
    proof.checkpoints!.at(-1)!.signature!.payload.serverTimestamp = '2030-01-01T00:00:00.000Z';
    const { intervals, result } = await analyze(proof);
    expect(result.chainValid).toBe(true);
    expect(intervals).toMatchObject(single(proof.proof.events.length - 1));
  });

  it('is not split at valid checkpoints when the hash chain does not pass', async () => {
    const { proof } = await middleInjection();
    const { input } = await analyze(proof);
    const intervals = intervalsOf(summarizeCoverageIntervals({ ...input, chainValid: false }));
    expect(intervals).toMatchObject(single(proof.proof.events.length - 1));
  });

  it('is not split at checkpoints signed by a key of an untrusted environment', async () => {
    const { proof } = await middleInjection();
    const checkpointKeys = [{ ...keys.checkpointEntry, environment: 'staging' as const }];
    const { trust } = v1Context(keys);
    const { intervals } = await analyze(proof, { trust: { ...trust, checkpointKeys } });
    expect(intervals).toMatchObject(single(proof.proof.events.length - 1));
  });

  it('gives no summary, instead of an empty one, when the proof was not checked', async () => {
    const { proof } = await middleInjection();
    expect((await analyze({ ...proof, specVersion: 99 } as unknown as ExportedProofV2)).summary).toBeNull();
    expect((await analyze(proof, { limits: { maxEvents: 1 } })).summary).toBeNull();
  });
});

describe('nothing to see is told apart from not enough to see (#1019)', () => {
  it('reports a short honest answer as lacking samples, without making it a candidate', async () => {
    const { intervals } = await analyze((await newSession()).press('abc').exportProof());
    expect(intervals[0]!.keystrokeSamples).toMatchObject({ status: 'insufficient', dwellSamples: 3 });
    expect(replayCandidates(intervals)).toEqual([]);
  });

  it('reports a long pause as an interval with no inserted character', async () => {
    const session = (await newSession()).press('a');
    await session.sign(keys.checkpoint);
    session.idle(3, 600_000);
    await session.sign(keys.checkpoint);
    const { intervals } = await analyze(session.press('b').exportProof());
    expect(intervals.map(({ editEvidence }) => editEvidence.insertedChars)).toEqual([1, 0, 1]);
    expect(intervals[1]!.keystrokeSamples.status).toBe('not-evaluated');
    expect(replayCandidates(intervals)).toEqual([]);
  });

  it('does not make IME input a candidate', async () => {
    const session = await newSession();
    session.insert('に', 'insertCompositionText');
    session.insert('ほん', 'insertCompositionText');
    const { intervals } = await analyze(session.exportProof());
    expect(intervals[0]!.editEvidence).toMatchObject({ insertedChars: 3, imeChars: 3 });
    expect(replayCandidates(intervals)).toEqual([]);
  });

  it('makes a completion accepted with the mouse a candidate, and leaves the verdict as it was', async () => {
    const session = (await newSession()).press('calcu').advance(800);
    const at = session.insert('lateTotal', 'replaceContent');
    await session.sign(keys.checkpoint);
    const { intervals, result } = await analyze(session.exportProof());
    expect(replayCandidates(intervals).map((candidate) => candidate.firstUnattributedEventIndex)).toEqual([at]);
    expect([result.valid, result.integrityValid, result.policy.violations]).toEqual([true, true, []]);
  });

  it('reports a failure to count as failed, not as an empty list', async () => {
    const { input } = await analyze((await middleInjection()).proof);
    const unreadable = input.events.map((event) => ({ ...event }));
    Object.defineProperty(unreadable[2], 'type', {
      get: () => {
        throw new Error('unreadable event');
      },
    });
    expect(summarizeCoverageIntervals({ ...input, events: unreadable })).toEqual({ status: 'failed' });
  });
});

describe('the candidates to look at in the replay (#1019)', () => {
  it('are ordered by the unmatched characters, and by the record order when they are equal', async () => {
    const session = await newSession();
    for (const text of ['ab', 'abcd', '', 'ab', 'a']) {
      session.press('x').advance(2_000);
      if (text) session.insert(text);
      await session.sign(keys.checkpoint);
    }
    const { intervals } = await analyze(session.exportProof());
    const order = replayCandidates(intervals).map((candidate) => intervals.indexOf(candidate));
    expect(order).toEqual([1, 0, 3, 4]);
  });
});
