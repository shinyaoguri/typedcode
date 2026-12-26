/**
 * 署名した cp の正しさの検査 (#1013)。測定の終わりに全 envelope を見る。
 *
 * 署名の照合と連鎖のハッシュは shared の関数 (`verifySignedCheckpointV2` / `computeCheckpointLinkHashV2`) を呼ぶ。
 * 照合の項目は検証器 (`typingProofV2Verifier.ts` の `checkSignedCheckpoints`) と同じもののうち、イベント列が無くても
 * 見られるもの。検証器の関数は proof 全体を要るので、ここからは呼べない。
 */

import {
  computeCheckpointLinkHashV2,
  importVerifyKeyV1,
  verifySignedCheckpointV2,
  type CheckpointPublicKey,
  type SignedCheckpointPayloadV2,
  type SignedEnvelopeV1,
} from '@typedcode/shared/checkpoint';

export type SignedEnvelope = SignedEnvelopeV1<SignedCheckpointPayloadV2>;

/** 1 タブぶんの記録。`envelopes` は cp の順 (eventIndex の昇順) で、未署名の cp は含めない */
export interface SignedRecord {
  sessionId: string;
  tabId: string;
  envelopes: readonly SignedEnvelope[];
}

export type ChainProblemCode =
  /** 署名が合わない・payload の形が違う・鍵が registry に無い */
  | 'signature'
  /** sessionId / tabId が記録と違う */
  | 'session'
  /** checkpointIndex が 0 からの連番でない、eventIndex が増えていない、間のイベント数が合わない */
  | 'sequence'
  /** `previousSignedCheckpointHash` が直前の cp のハッシュでない */
  | 'link'
  /** `firstSeenAt` が最初の cp と違う */
  | 'first-seen-at'
  /** `serverTimestamp` が直前より大きくない */
  | 'server-timestamp';

export interface ChainProblem {
  sessionId: string;
  position: number;
  code: ChainProblemCode;
}

export interface ChainCheckResult {
  records: number;
  envelopes: number;
  problems: ChainProblem[];
}

/** 署名の照合を同時に走らせる記録の数 (全件を一度に始めるとメモリを使いすぎる) */
const RECORDS_PER_BATCH = 500;

export async function checkSignedRecords(
  records: readonly SignedRecord[],
  registry: readonly CheckpointPublicKey[]
): Promise<ChainCheckResult> {
  const keys = new Map<string, CryptoKey>();
  for (const entry of registry) keys.set(entry.keyId, await importVerifyKeyV1(entry.publicKeyJwk));

  const problems: ChainProblem[] = [];
  for (let i = 0; i < records.length; i += RECORDS_PER_BATCH) {
    const found = await Promise.all(records.slice(i, i + RECORDS_PER_BATCH).map((r) => checkRecord(r, keys)));
    problems.push(...found.flat());
  }
  return {
    records: records.length,
    envelopes: records.reduce((sum, r) => sum + r.envelopes.length, 0),
    problems,
  };
}

async function checkRecord(record: SignedRecord, keys: ReadonlyMap<string, CryptoKey>): Promise<ChainProblem[]> {
  const problems: ChainProblem[] = [];
  let previous: SignedCheckpointPayloadV2 | null = null;
  for (const [position, envelope] of record.envelopes.entries()) {
    const report = (code: ChainProblemCode) => problems.push({ sessionId: record.sessionId, position, code });
    const payload = envelope.payload;

    const key = keys.get(envelope.keyId);
    if (!key || !(await verifySignedCheckpointV2(envelope, key)).valid) {
      report('signature');
      // payload の形も信用できないので、この記録の残りは見ない
      return problems;
    }
    if (payload.sessionId !== record.sessionId || payload.tabId !== record.tabId) report('session');
    const previousEventIndex: number = previous?.eventIndex ?? -1;
    if (
      payload.checkpointIndex !== position ||
      payload.eventIndex <= previousEventIndex ||
      payload.totalEventsSincePrevious !== payload.eventIndex - previousEventIndex
    ) {
      report('sequence');
    }
    const expectedLink: string | null = previous === null ? null : computeCheckpointLinkHashV2(previous);
    if (payload.previousSignedCheckpointHash !== expectedLink) report('link');
    if (payload.firstSeenAt !== record.envelopes[0]!.payload.firstSeenAt) report('first-seen-at');
    if (previous !== null && !(Date.parse(payload.serverTimestamp) > Date.parse(previous.serverTimestamp))) {
      report('server-timestamp');
    }
    previous = payload;
  }
  return problems;
}
