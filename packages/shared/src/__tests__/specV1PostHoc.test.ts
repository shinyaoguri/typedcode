/**
 * typing-proof@1 の検証器が post-hoc (事後の一括署名。#320) の照合を返すこと (#939)。
 *
 * - 凍結 proof (`fixtures/frozen-proofs/typing-proof-1/`、読むだけで作り直さない) の署名 cp ごとの時刻から、
 *   `detail.signedCheckpoints.temporal` が legacy と同じ量 (サーバ時刻・イベント時刻の幅、リードの最大) で出る
 * - 長い時間をかけて記録したチェーンの cp を、後から数秒でまとめて署名した proof は legacy と同じく post-hoc 疑いになる。
 *   同じイベントを記録しながら署名した proof (正の対照) は疑いにならない
 * - 基点は検証済みの session token の issuedAt (legacy と同じ)。検証できない token の issuedAt は基点に使わない
 *
 * 期待値の量は検証器の出力から作らず、proof の値から全ペアを総当たりで数える (検証器の O(n) の近道とは別の数え方)。
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
  verifyProofBySpec,
  type CheckpointPublicKey,
  type ExamAuthorityKey,
  type SpecVerificationResult,
  type TypingProofV1Detail,
} from '../index.js';
import type { ExportedProofV1 } from '../types.js';
import {
  createV1TestKeys,
  recordV1Proof,
  sessionAnchorV1,
  signCheckpointsV1,
  signCheckpointsWhileRecordingV1,
  spreadEventsApartV1,
  v1Context,
  type V1TestKeys,
} from './fixtures/typingProofV1Fixtures.js';

// happy-dom の URL は file: を扱えないので、パスは node:path で組み立てる
const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'frozen-proofs', 'typing-proof-1');

function load<T>(name: string): T {
  return JSON.parse(readFileSync(join(DIR, name), 'utf-8')) as T;
}

type Temporal = NonNullable<NonNullable<TypingProofV1Detail['signedCheckpoints']>['temporal']>;

function temporalOf(result: SpecVerificationResult): Temporal | null | undefined {
  return (result.detail as TypingProofV1Detail | undefined)?.signedCheckpoints?.temporal;
}

/**
 * proof の署名 cp (と、token があればその issuedAt と最初のイベント) から、legacy と同じ量を総当たりで数える
 * (system-spec §10 の post-hoc の規則: 任意の 2 点 k < j のリード (e_j − e_k) − (s_j − s_k))。
 */
function expectedTemporal(proof: ExportedProofV1): Omit<Temporal, 'postHocSuspected'> {
  const signed = (proof.checkpoints ?? []).filter((cp) => cp.signature !== undefined);
  const events = proof.proof.events;
  const cps = signed.map((cp) => ({
    e: events[cp.eventIndex]!.timestamp,
    s: Date.parse(cp.signature!.payload.serverTimestamp),
    c: Date.parse(cp.signature!.payload.clientTimestamp),
  }));
  const token = proof.sessionStartToken?.payload.issuedAt;
  const points = token ? [{ e: events[0]!.timestamp, s: Date.parse(token) }, ...cps] : cps;
  let maxEventLeadMs = 0;
  for (let j = 0; j < points.length; j++) {
    for (let k = 0; k < j; k++) {
      maxEventLeadMs = Math.max(maxEventLeadMs, points[j]!.e - points[k]!.e - (points[j]!.s - points[k]!.s));
    }
  }
  const first = cps[0]!;
  const last = cps[cps.length - 1]!;
  const clientSpanMs = last.c - first.c;
  return {
    serverSpanMs: last.s - first.s,
    clientSpanMs,
    ratio: clientSpanMs > 0 ? (last.s - first.s) / clientSpanMs : null,
    eventSpanMs: last.e - first.e,
    maxEventLeadMs,
  };
}

describe('post-hoc check on the frozen typing-proof@1 proofs', () => {
  const context = (examPackage: boolean) => ({
    mode: 'fast' as const,
    trust: {
      checkpointKeyEnvironments: DEFAULT_TRUSTED_CHECKPOINT_KEY_ENVIRONMENTS,
      checkpointKeys: [load<CheckpointPublicKey>('checkpoint-key.json')],
      examAuthorityKeys: [load<ExamAuthorityKey>('exam-authority-key.json')],
    },
    evaluationTime: '2026-12-31T00:00:00.000Z',
    ...(examPackage ? { examPackage: load<unknown>('exam.package.json') } : {}),
  });

  it.each(['session', 'exam'] as const)(
    'compares the event time and the server time of every signed checkpoint of the frozen %s proof and finds no post-hoc signing',
    async (fixture) => {
      const proof = load<ExportedProofV1>(`${fixture}.proof.json`);
      const result = await verifyProofBySpec(proof, context(fixture === 'exam'));
      const temporal = temporalOf(result);
      const expected = expectedTemporal(proof);
      expect(temporal).toEqual({
        ...expected,
        // 検証器は d = e − s (s はエポック ms で 1.8e12 程度) を作ってから差を取るので、浮動小数の丸めが 1e-4 ms 程度
        // 乗る。総当たりの値とはリードだけ近さで見る (0.5µs 未満の差)
        maxEventLeadMs: expect.closeTo(expected.maxEventLeadMs, 3),
        postHocSuspected: false,
      });
    }
  );

  it('reports no post-hoc comparison for the frozen casual proof, which has no signed checkpoints', async () => {
    const result = await verifyProofBySpec(load<unknown>('casual.proof.json'), context(false));
    expect(temporalOf(result)).toBeNull();
  });
});

// ============================================================================
// 記録した proof: 長いセッションを、記録しながら署名したか・後からまとめて署名したか
// ============================================================================

const MINUTE = 60_000;

let keys: V1TestKeys;
/** 最初のイベントの後、1 分ごとに 1 イベントを記録したチェーン (署名 cp なし)。token の issuedAt が記録の開始 */
let longSession: ExportedProofV1;

beforeAll(async () => {
  keys = await createV1TestKeys();
  longSession = spreadEventsApartV1(await recordV1Proof('class', await sessionAnchorV1(keys)), MINUTE);
});

const lastIndex = (proof: ExportedProofV1): number => proof.proof.events.length - 1;

/** 記録しながら署名した (cp のサーバ時刻がイベント時刻と同じだけ進む) */
function signedWhileRecording(proof: ExportedProofV1, eventIndexes: number[]): Promise<ExportedProofV1> {
  return signCheckpointsWhileRecordingV1(proof, keys.checkpoint, eventIndexes);
}

/** 記録の後で、cp をまとめて署名した (サーバ時刻は issuedAt の 1 分後から 1 秒ずつ。署名そのものは正しい) */
function signedAfterTheFact(proof: ExportedProofV1, eventIndexes: number[]): Promise<ExportedProofV1> {
  return signCheckpointsV1(proof, keys.checkpoint, { eventIndexes });
}

describe('post-hoc check on recorded typing-proof@1 proofs', () => {
  it('finds no post-hoc signing when the checkpoints were signed while the long session was recorded', async () => {
    const proof = await signedWhileRecording(longSession, [1, lastIndex(longSession)]);
    const result = await verifyProofBySpec(proof, v1Context(keys));
    expect({ integrity: result.integrity, postHoc: temporalOf(result)?.postHocSuspected }).toEqual({
      integrity: 'proven',
      postHoc: false,
    });
  });

  it('suspects post-hoc signing when the checkpoints of the long session were all signed seconds apart afterwards', async () => {
    const proof = await signedAfterTheFact(longSession, [1, lastIndex(longSession)]);
    const result = await verifyProofBySpec(proof, v1Context(keys));
    // 署名・連鎖そのものは正しい (改ざんではないので整合性は落ちない)。疑いは時刻の照合だけが出す
    expect({ integrity: result.integrity, postHoc: temporalOf(result)?.postHocSuspected }).toEqual({
      integrity: 'proven',
      postHoc: true,
    });
  });

  it('uses the verified session token as the base point, so a single checkpoint signed too early after it is post-hoc', async () => {
    // 署名 cp は最後の 1 個だけ。cp 同士のペアは無く、token の issuedAt との照合だけが事後の署名を捕まえる
    const proof = await signedAfterTheFact(longSession, [lastIndex(longSession)]);
    const result = await verifyProofBySpec(proof, v1Context(keys));
    expect({ session: result.checks.sessionAnchor, postHoc: temporalOf(result)?.postHocSuspected }).toEqual({
      session: { status: 'pass' },
      postHoc: true,
    });
  });

  it('does not use the issuedAt of a session token it could not verify as the base point', async () => {
    const proof = await signedAfterTheFact(longSession, [lastIndex(longSession)]);
    // 署名の後で issuedAt を書き換えた token は検証できない (書き換えられる値を基点にしない。legacy と同じ)。
    // 書き換えた値を基点に使えば cp とのリードが許容差を超える値にしてあり、使っていないことが結論に出る
    proof.sessionStartToken!.payload.issuedAt = '2026-12-01T00:00:30.000Z';
    const result = await verifyProofBySpec(proof, v1Context(keys));
    expect({ session: result.checks.sessionAnchor.status, temporal: temporalOf(result) }).toEqual({
      session: 'fail',
      temporal: expect.objectContaining({ maxEventLeadMs: 0, postHocSuspected: false }),
    });
  });
});
