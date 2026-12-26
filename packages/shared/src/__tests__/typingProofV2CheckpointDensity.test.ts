/**
 * typing-proof@2 の書き手が作る cp の間隔 (200 イベント・20 秒。ADR-1330) と、検証側の密度の閾値 (ADR-0016) の余裕。
 *
 * 書き手 (`TypingProof` の v2 モード) に、仮想の時計で休まず打つ記録を作らせ、書き手が自分の周期で作った cp に
 * その場で署名する。署名を 1 つ取り損ねただけでは疎 (sparse) にならず、続けて取り損ねれば疎になることを固定する。
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectSpecResult, verifyProofBySpec, type StoredEvent } from '../index.js';
import {
  computeCheckpointLinkHashV2,
  createSignedCheckpointV2,
  type SignedCheckpointPayloadV2,
} from '../specs/typingProofV2/index.js';
import { TypingProof } from '../typingProof/TypingProof.js';
import type { CheckpointData, ExportedProofV2 } from '../types.js';
import {
  TEST_COMPONENTS,
  TEST_ISSUED_AT,
  createTestKeys,
  testContext,
  type TestKeys,
} from './fixtures/recordedProofFixtures.js';
import { V2_SESSION_ID, sessionTokenV2 } from './fixtures/typingProofV2Fixtures.js';

/** 1 秒に 20 イベント (4 打鍵ほど)。200 イベントは 10 秒なので、cp はどれも件数の条件でできる */
const EVENT_INTERVAL_MS = 50;
const EVENTS = 1500;

let keys: TestKeys;
beforeAll(async () => {
  keys = await createTestKeys();
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'], now: Date.parse(TEST_ISSUED_AT) });
});
afterEach(() => {
  vi.useRealTimers();
});

/** `skipped` 番目 (最初の cp が 0) を除いて、cp ができるたびに署名した記録 */
async function recordSigned(skipped: readonly number[]): Promise<ExportedProofV2> {
  const token = await sessionTokenV2(keys.checkpoint);
  const tp = new TypingProof();
  await tp.initializeV2({
    mode: 'class',
    fingerprintComponents: TEST_COMPONENTS,
    anchor: { type: 'session', serverNonce: token.payload.serverNonce, sessionStartToken: token },
  });

  const created: CheckpointData[] = [];
  tp.setOnCheckpointCreated((checkpoint) => {
    created.push(checkpoint);
  });
  const signed: SignedCheckpointPayloadV2[] = [];
  let seen = 0;
  const signCreated = async (): Promise<void> => {
    for (; seen < created.length; seen++) {
      if (skipped.includes(seen)) continue;
      const checkpoint = created[seen]!;
      const previous = signed.at(-1);
      const serverTimestamp = new Date().toISOString();
      const payload: SignedCheckpointPayloadV2 = {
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
        firstSeenAt: signed[0]?.firstSeenAt ?? serverTimestamp,
      };
      tp.attachSignedCheckpointV2(checkpoint.eventIndex, await createSignedCheckpointV2(payload, keys.checkpoint));
      signed.push(payload);
    }
  };

  await tp.recordLanguageSet('c');
  await signCreated();
  for (let i = 1; i < EVENTS; i++) {
    vi.advanceTimersByTime(EVENT_INTERVAL_MS);
    await tp.recordEvent({ type: i % 2 === 1 ? 'keyDown' : 'keyUp', data: null });
    await signCreated();
  }
  // export は最後のイベントに cp を作る。editor と同じく、その署名を付けてから書き出す
  await tp.exportProofV2('');
  await signCreated();
  return JSON.parse(JSON.stringify(await tp.exportProofV2(''))) as ExportedProofV2;
}

/** 署名の付いた cp のイベントの番号と、公式の Web・CLI と同じ経路で求めた密度の判定 */
async function densityOf(proof: ExportedProofV2) {
  const spec = await verifyProofBySpec(proof, testContext(keys));
  const events = proof.proof.events as unknown as StoredEvent[];
  const { result } = projectSpecResult({ proof, events, spec });
  const { valid, density } = result.signedCheckpoints!;
  return {
    signedAt: proof.checkpoints!.filter((cp) => cp.signature).map((cp) => cp.eventIndex),
    valid,
    sparse: density!.sparse,
  };
}

describe('the density of a typing-proof@2 recording typed without a pause', () => {
  it('is not sparse when every checkpoint was signed as it was made', async () => {
    expect(await densityOf(await recordSigned([]))).toEqual({
      signedAt: [0, 200, 400, 600, 800, 1000, 1200, 1400, 1499],
      valid: true,
      sparse: false,
    });
  });

  it('is not sparse when the signature of one checkpoint in the middle is missing', async () => {
    expect(await densityOf(await recordSigned([3]))).toEqual({
      signedAt: [0, 200, 400, 800, 1000, 1200, 1400, 1499],
      valid: true,
      sparse: false,
    });
  });

  it('is sparse when the signatures of two checkpoints in a row are missing', async () => {
    expect(await densityOf(await recordSigned([3, 4]))).toEqual({
      signedAt: [0, 200, 400, 1000, 1200, 1400, 1499],
      valid: true,
      sparse: true,
    });
  });
});
