/**
 * post-hoc (事後の一括署名。#320) の照合を、verify-cli と verify (web) の結論で試す typing-proof@2 の proof の組 (#939)。
 *
 * shared の凍結 session proof (読むだけ。作り直さない) を元に、イベント時刻を 20 秒間隔に置き直して hash を
 * 作り直し (改ざんではなく、長いセッションを正直に記録し直した形)、テスト鍵で session token と全イベントの署名 cp を
 * 付け直す。2 つの proof はイベントが同じで、署名 cp のサーバ時刻だけが違う:
 *
 * - `whileRecording`: 記録しながら署名した (サーバ時刻が token の issuedAt からイベント時刻と同じだけ進む)
 * - `afterTheFact`: 記録の後でまとめて署名した (サーバ時刻は issuedAt の 1 分後から 1 秒ずつ)
 *
 * 署名 cp は全イベントに打つので、密度 (ADR-0016) と末尾の署名 (#295) はどちらも満たす。時刻アンカー層を分けるのは
 * post-hoc の照合だけになる。shared の fixture (`recordedProofFixtures.ts`) は verify-cli の `rootDir` の外で
 * import できないので、shared の公開 API (`typingProofV1`・`typingProofV2`) だけで組む。鍵は registry に無く、`verifyProof` の注入口に
 * テストの中だけで渡す。
 */

import {
  typingProofV1,
  typingProofV2,
  type CheckpointPublicKey,
  type ExportedProofV2,
  type ProofFile,
} from '@typedcode/shared';
import { loadFrozenProof } from './frozenV2.js';

const EVENT_INTERVAL_MS = 20_000;
const KEY_ID = 'post-hoc-test-checkpoint';

export interface PostHocV2Fixture {
  /** token と署名 cp を署名したテスト鍵 (`signedCheckpointKeyRegistry` に渡す) */
  key: CheckpointPublicKey;
  whileRecording: ProofFile;
  afterTheFact: ProofFile;
}

type Signer = typingProofV1.EnvelopeSignerV1;

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * 元の証拠に結ばれたイベント。署名し直すと元の署名を指せなくなるので外す: cp の応答の記録 (envelope の hash)・
 * SEB の証拠 (鍵) と、その後の「SEB の情報が無い」記録。
 */
const BOUND_TO_THE_SOURCE = new Set(['checkpointReceived', 'sebAttestation', 'sebAbsent']);

/** イベント時刻を置き直して hash・最終 hash を作り直し、token をテスト鍵で署名し直す (cp は外す) */
async function respread(source: ExportedProofV2, signer: Signer): Promise<ExportedProofV2> {
  const proof = clone(source);
  proof.proof.events = proof.proof.events.filter((event) => !BOUND_TO_THE_SOURCE.has(event.type));
  const events = proof.proof.events;
  for (let i = 1; i < events.length; i++) {
    const event = events[i]!;
    event.sequence = i;
    event.timestamp = events[0]!.timestamp + i * EVENT_INTERVAL_MS;
    event.previousHash = events[i - 1]!.hash;
    event.hash = typingProofV2.computeEventHashV2({ ...event });
  }
  const last = events.at(-1)!.hash;
  proof.proof.finalHash = last;
  proof.typingProofData.finalEventChainHash = last;
  // 記録の長さから決まる値 (メタデータの再カウントが、イベントから計算した値と比べる)
  const { metadata } = proof.typingProofData;
  metadata.totalTypingTime = events.at(-1)!.timestamp;
  metadata.averageTypingSpeed = Math.round((metadata.insertEvents / (metadata.totalTypingTime / 60_000)) * 10) / 10;
  metadata.totalEvents = events.length;
  proof.proof.totalEvents = events.length;
  proof.typingProofHash = typingProofV2.computeFinalHashV2(proof.typingProofData);
  // serverNonce は root に束縛済み。payload はそのままに、鍵だけテスト鍵に替える
  proof.sessionStartToken = await typingProofV2.createSessionTokenV2(proof.sessionStartToken!.payload, signer);
  proof.checkpoints = [];
  return proof;
}

/** 最初のイベント以外の全イベントに署名 cp を付ける。`serverMsOf` が cp ごとのサーバ時刻を決める */
async function signEveryEvent(
  source: ExportedProofV2,
  signer: Signer,
  serverMsOf: (eventMs: number, checkpointIndex: number) => number
): Promise<ProofFile> {
  const proof = clone(source);
  const events = proof.proof.events;
  const token = proof.sessionStartToken!.payload;
  let previous: typingProofV2.SignedCheckpointPayloadV2 | null = null;
  let firstSeenAt: string | null = null;
  for (let eventIndex = 1; eventIndex < events.length; eventIndex++) {
    const event = events[eventIndex]!;
    const checkpointIndex = eventIndex - 1;
    const serverMs = serverMsOf(event.timestamp, checkpointIndex);
    firstSeenAt ??= new Date(serverMs).toISOString();
    const contentHash = typingProofV1.computeContentHashV1(typingProofV1.canonicalizeV1(event.data ?? null));
    const payload: typingProofV2.SignedCheckpointPayloadV2 = {
      kind: 'signed-checkpoint',
      specVersion: 2,
      proofSpec: 'typing-proof@2',
      sessionId: token.sessionId,
      tabId: 'post-hoc-tab',
      checkpointIndex,
      eventIndex,
      initialEventChainHash: proof.typingProofData.initialEventChainHash,
      chainHash: event.hash,
      contentHash,
      previousSignedCheckpointHash: previous ? typingProofV2.computeCheckpointLinkHashV2(previous) : null,
      totalEventsSincePrevious: eventIndex - (previous?.eventIndex ?? -1),
      clientTimestamp: new Date(serverMs - 50).toISOString(),
      serverTimestamp: new Date(serverMs).toISOString(),
      firstSeenAt,
    };
    const signature = await typingProofV2.createSignedCheckpointV2(payload, signer);
    proof.checkpoints!.push({ eventIndex, hash: event.hash, timestamp: event.timestamp, contentHash, signature });
    previous = payload;
  }
  return proof as unknown as ProofFile;
}

export async function buildPostHocV2Fixture(): Promise<PostHocV2Fixture> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const signer: Signer = { keyId: KEY_ID, privateKey: pair.privateKey };
  const key: CheckpointPublicKey = {
    keyId: KEY_ID,
    algorithm: 'ECDSA-P256',
    publicKeyJwk: (await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey,
    status: 'active',
    validFrom: '2026-01-01T00:00:00.000Z',
    environment: 'production',
  };
  const base = await respread(loadFrozenProof('session') as unknown as ExportedProofV2, signer);
  const issuedAtMs = Date.parse(base.sessionStartToken!.payload.issuedAt);
  return {
    key,
    whileRecording: await signEveryEvent(base, signer, (eventMs) => issuedAtMs + eventMs + 1000),
    afterTheFact: await signEveryEvent(base, signer, (_eventMs, i) => issuedAtMs + 60_000 + i * 1000),
  };
}
