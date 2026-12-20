/**
 * typing-proof@2 のチェーンの中の記録と、外の証拠との突き合わせ (#1141、system-spec §4.12「チェーンの中の記録と外の証拠の突き合わせ」)。
 *
 * チェーンの連結 (hash と `data` の形) をすべて確かめた後で呼ぶ。ここで見るのは、形の正しい記録どうし・記録と署名 cp・
 * 記録と鍵の registry の食い違いだけ。
 *
 * - **食い違いは失敗にする** (`ChainRecordsOutcome.failure`。検証器が `chain` の検査に載せる): 受領の記録の hash と順序、
 *   SEB の記録の署名・鍵の環境・チェーンの先頭の hash
 * - **記録の欠けは失敗にしない** (`detail` に件数とイベントの番号で載せる): `replacePerformed` の無い置換、proof に無い
 *   署名 cp の受領。欠けていることは、不正の証拠ではない
 * - 署名 cp 自身の検査が落ちたら、受領は突き合わせない (信頼できる cp が無い)。失敗は `signedCheckpoints` の検査が伝える
 */

import { findCheckpointPublicKey } from '../checkpointKeys/index.js';
import { checkRegistryKeyValidityAt, registryKeyTrustStatus } from '../checkpointKeys/keyValidity.js';
import type { StoredEventV2 } from '../types/typingProofV2.js';
import { runSteps, type AbortGate } from '../utils/abortGate.js';
import { keyEntry, withKeyEnvironment } from './checkResults.js';
import { KeyRecorder, importOrNull, type SignedCheckpointsOutcome } from './typingProofChecks.js';
import { verifyEnvelope } from './typingProofV1/payloads.js';
import { REPLACE_EDIT_KINDS_V2 } from './typingProofV2/constants.js';
import type { CheckpointReceivedDataV2, EventDataByTypeV2, ReplacePerformedDataV2 } from './typingProofV2/events.js';
import {
  computeCheckpointEnvelopeHashV2,
  validateSebAttestationPayloadV1,
  type SignedCheckpointPayloadV2,
} from './typingProofV2/payloads.js';
import type {
  CheckpointReceiptsDetail,
  ReplacementRecordsDetail,
  SebAttestationsDetail,
  SpecCheckCode,
  SpecTrustedKey,
  SpecVerificationContext,
  TypingProofV2Detail,
} from './types.js';

type SebAttestationEnvelope = EventDataByTypeV2['sebAttestation'];

/** 突き合わせる記録 (チェーンの順) */
interface RecordedEvidence {
  /** 置換の編集のイベントの番号を `edit.group` ごとにまとめたもの */
  replaceEdits: Map<number, number[]>;
  /** `replacePerformed` の `group` */
  replaceRecordGroups: number[];
  receipts: Array<{ eventIndex: number; data: CheckpointReceivedDataV2 }>;
  sebAttestations: Array<{
    eventIndex: number;
    envelope: SebAttestationEnvelope;
    /** `chainHash` が、この proof の root か、この記録より前のイベントの hash か */
    chainHashIsEarlier: boolean;
  }>;
}

export interface ChainRecordsOutcome {
  /** 最初に見つけた食い違い (無ければ undefined)。受領 → SEB の順に見る */
  failure: SpecCheckCode | undefined;
  /** SEB の記録の鍵 */
  keys: SpecTrustedKey[];
  detail: Pick<TypingProofV2Detail, 'replacements' | 'checkpointReceipts' | 'sebAttestations'>;
}

const REPLACE_EDIT_KINDS: ReadonlySet<string> = new Set(REPLACE_EDIT_KINDS_V2);

/** 突き合わせる記録を 1 回の走査で集める。`root` は proof の `initialEventChainHash` (root の検査が照合する) */
function* collectSteps(events: readonly StoredEventV2[], root: string): Generator<number, RecordedEvidence> {
  const found: RecordedEvidence = {
    replaceEdits: new Map(),
    replaceRecordGroups: [],
    receipts: [],
    sebAttestations: [],
  };
  const earlierHashes = new Set([root]);
  for (const [eventIndex, event] of events.entries()) {
    yield 1;
    if (event.edit && REPLACE_EDIT_KINDS.has(event.edit.kind)) {
      const { group } = event.edit;
      const indexes = found.replaceEdits.get(group);
      if (indexes) indexes.push(eventIndex);
      else found.replaceEdits.set(group, [eventIndex]);
    }
    if (event.type === 'replacePerformed') {
      found.replaceRecordGroups.push((event.data as ReplacePerformedDataV2).group);
    } else if (event.type === 'checkpointReceived') {
      found.receipts.push({ eventIndex, data: event.data as CheckpointReceivedDataV2 });
    } else if (event.type === 'sebAttestation') {
      const envelope = event.data as SebAttestationEnvelope;
      const chainHashIsEarlier = earlierHashes.has(envelope.payload.chainHash);
      found.sebAttestations.push({ eventIndex, envelope, chainHashIsEarlier });
    }
    earlierHashes.add(event.hash);
  }
  return found;
}

/** 置換の編集に、同じ番号 (`group`) の `replacePerformed` があるか。無いものは欠けとして並べる (失敗にしない) */
function replacementRecords(found: RecordedEvidence): ReplacementRecordsDetail {
  const recorded = new Set(found.replaceRecordGroups);
  const unrecorded = [...found.replaceEdits]
    .filter(([group]) => !recorded.has(group))
    .map(([group, eventIndexes]) => ({ group, eventIndexes }));
  return {
    editCount: [...found.replaceEdits.values()].reduce((sum, indexes) => sum + indexes.length, 0),
    recordCount: found.replaceRecordGroups.length,
    unrecorded,
  };
}

type ReceiptsOutcome = { failure: SpecCheckCode } | { detail: CheckpointReceiptsDetail };

/**
 * 受領の記録を、同じ `checkpointIndex` の署名 cp と突き合わせる。順序 (受領は cp の指すイベントより後) を hash より先に
 * 見る: 受領は cp のイベントの hash に依存するので、順序が逆の記録は hash も合わず、先に hash を見ると理由が分からない。
 */
function* receiptsSteps(
  found: RecordedEvidence,
  verified: NonNullable<SignedCheckpointsOutcome<SignedCheckpointPayloadV2>['verified']>,
  counted: boolean
): Generator<number, ReceiptsOutcome> {
  const detail: CheckpointReceiptsDetail = {
    count: found.receipts.length,
    lowerBounds: [],
    missingCheckpointEventIndexes: [],
    untrustedEnvironmentEventIndexes: [],
  };
  for (const { eventIndex, data } of found.receipts) {
    yield 1;
    const checkpoint = verified[data.checkpointIndex];
    if (!checkpoint) {
      detail.missingCheckpointEventIndexes.push(eventIndex);
      continue;
    }
    if (eventIndex <= checkpoint.payload.eventIndex) return { failure: 'checkpoint-receipt-order' };
    if (computeCheckpointEnvelopeHashV2(checkpoint.envelope) !== data.envelopeHash) {
      return { failure: 'checkpoint-receipt-mismatch' };
    }
    if (counted) {
      const { checkpointIndex, serverTimestamp } = checkpoint.payload;
      detail.lowerBounds.push({ eventIndex, checkpointIndex, serverTimestamp });
    } else {
      detail.untrustedEnvironmentEventIndexes.push(eventIndex);
    }
  }
  return { detail };
}

interface SebOutcome {
  failure?: SpecCheckCode;
  keys: SpecTrustedKey[];
  detail: SebAttestationsDetail | null;
}

/**
 * SEB の記録を検証する。鍵は署名 cp と同じ registry (`trust.checkpointKeys`) で引き、順序も署名 cp と同じ: 鍵 → 署名 →
 * 鍵の有効期間 (`serverTimestamp`) → payload の `environment` と鍵の環境 → `chainHash` がこの proof の、記録より前のもの。
 * すべて通った後で、信頼しない環境の鍵の記録は数えない (#987。失敗にしない)。
 */
async function checkSebAttestations(
  found: RecordedEvidence,
  context: SpecVerificationContext,
  gate: AbortGate | undefined
): Promise<SebOutcome> {
  const keys = new KeyRecorder();
  const detail: SebAttestationsDetail = {
    count: found.sebAttestations.length,
    verifiedEventIndexes: [],
    untrustedEnvironmentEventIndexes: [],
  };
  const stop = (failure: SpecCheckCode): SebOutcome => ({ failure, keys: keys.list(), detail: null });

  for (const { eventIndex, envelope, chainHashIsEarlier } of found.sebAttestations) {
    if (gate) await gate.step();
    const { payload, keyId } = envelope;
    const entry = findCheckpointPublicKey(keyId, context.trust.checkpointKeys);
    if (!entry) {
      keys.record(keyEntry('seb-attestation', keyId, 'unknown', payload.serverTimestamp));
      return stop('seb-attestation-key-untrusted');
    }
    const publicKey = await importOrNull(entry.publicKeyJwk);
    if (!publicKey || !(await verifyEnvelope(envelope, validateSebAttestationPayloadV1, publicKey)).valid) {
      return stop('seb-attestation-invalid');
    }
    const verdict = checkRegistryKeyValidityAt(entry, Date.parse(payload.serverTimestamp));
    const key = withKeyEnvironment(
      keyEntry('seb-attestation', entry.keyId, registryKeyTrustStatus(verdict), payload.serverTimestamp),
      entry.environment,
      context.trust.checkpointKeyEnvironments
    );
    keys.record(key);
    if (!verdict.ok) return stop('seb-attestation-key-untrusted');
    // 環境を持たない registry のエントリとは比べられない。信頼しない環境として下で数えない
    if (entry.environment !== undefined && payload.environment !== entry.environment) {
      return stop('seb-attestation-environment-mismatch');
    }
    if (!chainHashIsEarlier) return stop('seb-attestation-chain-mismatch');
    const counted = key.untrustedEnvironment === undefined;
    (counted ? detail.verifiedEventIndexes : detail.untrustedEnvironmentEventIndexes).push(eventIndex);
  }
  return { keys: keys.list(), detail };
}

/**
 * チェーンの中の記録を突き合わせる。`events` は連結の検査をすべて通ったもの (`data` の形も確かめ済み)。
 * `signedCheckpoints` は同じ proof の署名 cp の検査の結果。
 */
export async function checkChainRecords(
  events: readonly StoredEventV2[],
  root: string,
  signedCheckpoints: SignedCheckpointsOutcome<SignedCheckpointPayloadV2>,
  context: SpecVerificationContext,
  gate: AbortGate | undefined
): Promise<ChainRecordsOutcome> {
  const found = await runSteps(collectSteps(events, root), gate);
  const { verified } = signedCheckpoints;
  const receipts =
    verified === null
      ? null
      : await runSteps(receiptsSteps(found, verified, signedCheckpoints.check.status === 'pass'), gate);
  const seb = await checkSebAttestations(found, context, gate);
  const receiptsFailure = receipts && 'failure' in receipts ? receipts.failure : undefined;
  return {
    failure: receiptsFailure ?? seb.failure,
    keys: seb.keys,
    detail: {
      replacements: replacementRecords(found),
      checkpointReceipts: receipts && 'detail' in receipts ? receipts.detail : null,
      sebAttestations: seb.detail,
    },
  };
}
