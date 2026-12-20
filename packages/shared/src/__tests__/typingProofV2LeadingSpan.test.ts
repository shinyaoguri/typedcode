/**
 * 最初の署名より前のイベント時刻の幅 (#1164。メンテナの決定は案 B)。
 *
 * 署名の間の幅は、署名で挟まれていないイベントの時刻がどれだけ進んだかを見る (ADR-0016 の密度)。最初の署名より前は対象外
 * だったので、長い履歴の最後だけに署名しても疎にならなかった。`typing-proof@2` だけ、最初の署名より前も同じ上限 (50 秒) で
 * 見る。`typing-proof@1` と legacy の判定は変えない。
 *
 * 疎 (sparse) は整合性を落とさず、三層保証の時刻の水準を `partial` にする。
 */

import { beforeAll, describe, expect, it } from 'vitest';
import {
  deriveAssurance,
  projectSpecResult,
  verifyProofBySpec,
  type AssuranceResult,
  type StoredEvent,
} from '../index.js';
import { computeDensity } from '../signedCheckpoints.js';
import type { ExportedProofV1, ExportedProofV2 } from '../types.js';
import {
  V1_ISSUED_AT,
  createV1TestKeys,
  insertAt,
  recordV1Proof,
  sessionAnchorV1,
  signCheckpointsV1,
  spreadEventsApartV1,
  v1Context,
  type V1TestKeys,
} from './fixtures/typingProofV1Fixtures.js';
import { V2Recorder, sessionTokenV2 } from './fixtures/typingProofV2Fixtures.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** 60 分ぶんを、30 秒に 1 回の打鍵で書く */
const KEYSTROKES = 'abcdefghij'.repeat(12);
const KEYSTROKE_INTERVAL_MS = (60 * MINUTE) / KEYSTROKES.length;
/** typing-proof@1 はイベントごとに PoSW を計算するので、同じ 60 分を 5 分に 1 回の打鍵で書く (CI で 5 秒を超えた。#1198) */
const V1_KEYSTROKES = KEYSTROKES.slice(0, 12);

let keys: V1TestKeys;

beforeAll(async () => {
  keys = await createV1TestKeys();
});

async function recorderAtStart(): Promise<V2Recorder> {
  const recorder = new V2Recorder({ token: await sessionTokenV2(keys.checkpoint) });
  recorder.language('c');
  return recorder;
}

type Levels = Pick<AssuranceResult, 'integrity' | 'temporal'> & { sparse: boolean | undefined };

/** 公式の Web・CLI と同じ写しで、三層保証の水準を導く (fast。typing-proof@1 の整合性は `partial` が上限) */
async function levelsOf(proof: ExportedProofV1 | ExportedProofV2): Promise<Levels> {
  const spec = await verifyProofBySpec(proof, v1Context(keys, { mode: 'fast' }));
  const events = proof.proof.events as unknown as StoredEvent[];
  const { result } = projectSpecResult({ proof, events, spec });
  const signed = result.signedCheckpoints!;
  const { integrity, temporal } = deriveAssurance({
    evaluated: true,
    metadataValid: result.metadataValid,
    chainValid: result.chainValid,
    rootAnchored: result.rootAnchored ?? false,
    signedCheckpoints: {
      anchored: signed.anchored,
      valid: signed.valid,
      sparse: signed.density?.sparse,
      postHocSuspected: signed.temporal?.postHocSuspected,
      terminal: signed.coverage.terminalAnchored,
    },
    sessionTokenMismatch: result.sessionTokenMismatch ?? false,
    isPureTyping: result.isPureTyping,
    poswSkipped: result.poswSkipped ?? false,
  });
  return { integrity, temporal, sparse: signed.density?.sparse };
}

describe('an hour of history whose only signature is at the end', () => {
  it('is sparse in typing-proof@2, which lowers the time to partial but leaves the integrity proven', async () => {
    const recorder = await recorderAtStart();
    recorder.type(KEYSTROKES, KEYSTROKE_INTERVAL_MS);
    await recorder.sign(keys.checkpoint);
    expect(await levelsOf(recorder.exportProof())).toEqual({ integrity: 'proven', temporal: 'partial', sparse: true });
  });

  it('stays anchored in typing-proof@1, whose rules do not change', async () => {
    const content = V1_KEYSTROKES;
    const recorded = await recordV1Proof(
      'class',
      await sessionAnchorV1(keys),
      async (tp) => {
        await tp.recordLanguageSet('c');
        for (const [i, char] of [...content].entries()) await tp.recordEvent(insertAt(i, char));
      },
      content
    );
    const hour = spreadEventsApartV1(recorded, (60 * MINUTE) / content.length);
    const last = hour.proof.events.at(-1)!;
    const signed = await signCheckpointsV1(hour, keys.checkpoint, {
      eventIndexes: [last.sequence],
      // Worker と同じく、`firstSeenAt` は最初の署名の時刻にする
      firstServerTime: new Date(Date.parse(V1_ISSUED_AT) + last.timestamp + SECOND).toISOString(),
    });
    expect(await levelsOf(signed)).toEqual({ integrity: 'partial', temporal: 'anchored', sparse: false });
  });
});

describe('the same hour of typing-proof@2 signed while it was recorded', () => {
  it('stays anchored when it is signed from the start (honest control)', async () => {
    const recorder = await recorderAtStart();
    await recorder.sign(keys.checkpoint);
    for (const char of KEYSTROKES) {
      recorder.type(char, KEYSTROKE_INTERVAL_MS);
      await recorder.sign(keys.checkpoint);
    }
    expect(await levelsOf(recorder.exportProof())).toEqual({
      integrity: 'proven',
      temporal: 'anchored',
      sparse: false,
    });
  });

  it('stays anchored when the first signature arrives late but points at the first event', async () => {
    const recorder = await recorderAtStart();
    const firstEvent = 0;
    recorder.type('a', 20 * SECOND);
    await recorder.sign(keys.checkpoint, { eventIndex: firstEvent, delayMs: 40 * SECOND });
    recorder.type('b', 25 * SECOND);
    await recorder.sign(keys.checkpoint);
    expect((await levelsOf(recorder.exportProof())).sparse).toBe(false);
  });

  it('is sparse when no signature could be taken for the first minutes, as for an outage in the middle', async () => {
    const recorder = await recorderAtStart();
    recorder.type('abcdefgh', 30 * SECOND);
    await recorder.sign(keys.checkpoint);
    const late = recorder.exportProof();

    const interrupted = await recorderAtStart();
    await interrupted.sign(keys.checkpoint);
    interrupted.type('abcdefgh', 30 * SECOND);
    await interrupted.sign(keys.checkpoint);

    expect([await levelsOf(late), await levelsOf(interrupted.exportProof())]).toEqual([
      { integrity: 'proven', temporal: 'partial', sparse: true },
      { integrity: 'proven', temporal: 'partial', sparse: true },
    ]);
  });
});

describe('computeDensity on the events before the first signature', () => {
  /** 最後のイベントだけに署名した 3 イベント。`spanMs` は、最初のイベントから署名の手前のイベントまでの幅 */
  async function density(spanMs: number, options?: { includeLeadingSpan?: boolean }) {
    const recorder = await recorderAtStart();
    recorder.advance(spanMs).change(0, 0, 'a', 'insertText');
    recorder.change(1, 0, 'b', 'insertText');
    await recorder.sign(keys.checkpoint);
    const { proof, checkpoints } = recorder.exportProof();
    return computeDensity(proof.events as never, checkpoints as never, options)!;
  }

  it('accepts a span of exactly 50 seconds', async () => {
    const { maxUnanchoredEventSpanMs, sparse } = await density(50 * SECOND, { includeLeadingSpan: true });
    expect([maxUnanchoredEventSpanMs, sparse]).toEqual([50 * SECOND, false]);
  });

  it('reports a span just above 50 seconds as sparse', async () => {
    const { maxUnanchoredEventSpanMs, sparse } = await density(50 * SECOND + 1, { includeLeadingSpan: true });
    expect([maxUnanchoredEventSpanMs, sparse]).toEqual([50 * SECOND + 1, true]);
  });

  it('does not measure the span unless it is asked to', async () => {
    const { maxUnanchoredEventSpanMs, sparse } = await density(60 * MINUTE);
    expect([maxUnanchoredEventSpanMs, sparse]).toEqual([0, false]);
  });

  it('is sparse when a time before the first signature is not a finite number', async () => {
    const recorder = await recorderAtStart();
    recorder.type('ab');
    await recorder.sign(keys.checkpoint);
    const { proof, checkpoints } = recorder.exportProof();
    const events = proof.events.map((event, i) => (i === 1 ? { ...event, timestamp: Number.NaN } : event));
    expect(computeDensity(events as never, checkpoints as never, { includeLeadingSpan: true })!.sparse).toBe(true);
  });

  it('starts the recordings at the time the token was issued (control of the fixture)', async () => {
    const recorder = await recorderAtStart();
    const { payload } = await recorder.sign(keys.checkpoint, { delayMs: 0 });
    expect(payload.serverTimestamp).toBe(V1_ISSUED_AT);
  });
});
